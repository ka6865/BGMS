import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const yaml = createRequire(import.meta.url)("js-yaml") as { load(text: string): any };
const workflow = yaml.load(readFileSync(join(process.cwd(), ".github/workflows/pubg-archive-retention.yml"), "utf8"));
const actionSource = readFileSync(join(process.cwd(), ".github/actions/pubg-retention-batch/action.yml"), "utf8");
const action = yaml.load(actionSource);

describe("PUBG archive retention workflow contract", () => {
  it("serializes main-only cleanup with finite batch and time budgets", () => {
    expect(workflow.on.schedule).toEqual([{ cron: "8,23,38,53 * * * *" }]);
    expect(workflow.on.workflow_dispatch.inputs.mode.default).toBe("dry-run");
    expect(workflow.on.workflow_dispatch.inputs.limit).toMatchObject({ options: ["1", "3", "5", "20", "50"], default: "1" });
    expect(workflow.on.workflow_dispatch.inputs.batches).toMatchObject({ options: ["1", "2", "5", "10"], default: "1" });
    expect(workflow.jobs.retain["timeout-minutes"]).toContain("inspect-recovery' && 15 || 90");
    expect(workflow.jobs.retain.if).toContain("github.ref == 'refs/heads/main'");
    expect(workflow.jobs.retain.env.OP_LIMIT).toContain("'50'");
    expect(workflow.jobs.retain.env.OP_BATCHES).toContain("'10'");
    expect(workflow.jobs.retain.env.OP_SCAN_LIMIT).toBe("1000");
    expect(workflow.jobs.retain.env.OP_CUTOFF).toContain('inputs.cutoff');
    // A skipped schedule must not replace a pending child dispatched by backlog cleanup.
    expect(workflow.concurrency).toBeUndefined();
    expect(workflow.jobs.retain.concurrency).toMatchObject({ group: "pubg-detail-archive-retention", "cancel-in-progress": false });
    expect(workflow.jobs.retain.if).toContain("vars.PUBG_ARCHIVE_BACKLOG_ENABLED != 'true'");
    expect(workflow.permissions).toEqual({ contents: "read", actions: "read" });
    expect(workflow.jobs.retain.env).not.toHaveProperty("SUPABASE_SERVICE_ROLE_KEY");
    expect(workflow.jobs.retain.steps[0]).toMatchObject({ id: "started" });
    const init = workflow.jobs.retain.steps.find((s: any) => s.name === "Initialize continuous batch budget");
    expect(init.env.OP_RUN_STARTED_AT).toContain("steps.started.outputs.timestamp");
    const batches = workflow.jobs.retain.steps.filter((s: any) => s.uses === "./.github/actions/pubg-retention-batch");
    expect(batches).toHaveLength(10);
    for (const [index, step] of batches.entries()) {
      expect(step.with.batch).toBe(String(index + 1));
      expect(step["timeout-minutes"]).toBe(20);
      expect(step.env.SUPABASE_SERVICE_ROLE_KEY).toContain("secrets.SUPABASE_SERVICE_ROLE_KEY");
      expect(step["continue-on-error"]).toBeUndefined();
      if (index > 0) expect(step.if).toContain("steps.batch" + index + ".outputs.continue == 'true'");
    }
  });

  it("requires each batch's own upload and download comparison before apply", () => {
    const steps = action.runs.steps;
    expect(action.runs.using).toBe("composite");
    const upload = steps.find((s: any) => s.id === "backup");
    expect(upload.uses).toBe("actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9");
    expect(upload.with).toMatchObject({ "retention-days": 7, "if-no-files-found": "error" });
    expect(upload.with.name).toContain("inputs.batch");
    expect(upload.with.path).toContain("steps.gate.outputs.directory");
    expect(actionSource).toContain("batch-$OP_BATCH_INDEX");
    expect(actionSource).toContain("--prepare-backup --preserve-performance");
    expect(actionSource.match(/--cutoff "\$OP_CUTOFF"/g)).toHaveLength(2);
    expect(actionSource).toContain('cmp "$OP_BATCH_DIRECTORY/backup.enc" "$OP_BATCH_DIRECTORY/readback/backup.enc"');
    expect(upload.if).toContain("steps.prepare.outputs.has_objects == 'true'");
    expect(actionSource).toContain('args+=(--backup-upload-verified)');
    expect(actionSource).toContain('args+=(--advance-empty "$OP_EMPTY_PLAN_SHA256")');
    const verify = steps.findIndex((s: any) => s.name === "Verify uploaded backup bytes before deletion");
    const apply = steps.findIndex((s: any) => s.name === "Apply exact plan and verify object absence");
    expect(verify).toBeGreaterThan(steps.findIndex((s: any) => s.id === "backup"));
    expect(apply).toBeGreaterThan(verify);
    expect(steps[apply].if).toContain("steps.prepare.outputs.has_objects == 'false' || steps.readback.outcome == 'success'");
    expect(steps[apply].env.OP_BACKUP_VERIFIED).toContain("steps.readback.outcome == 'success'");
    for (const step of steps.slice(1)) {
      expect(step.if).toContain("steps.gate.outputs.enabled == 'true'");
      expect(step.if).not.toMatch(/always\(|failure\(/);
      expect(step["continue-on-error"]).toBeUndefined();
    }
  });

  it('일괄 실행과 예약 실행 모두 전후 전체 용량을 측정하며 백업 실패 때 성공으로 표시하지 않는다', () => {
    const before = workflow.jobs.retain.steps.findIndex((s: any) => s.name === 'Measure R2 before retention');
    const first = workflow.jobs.retain.steps.findIndex((s: any) => s.id === 'batch1');
    const after = workflow.jobs.retain.steps.findIndex((s: any) => s.name === 'Measure R2 after retention');
    expect(before).toBeLessThan(first);
    expect(after).toBeGreaterThan(first);
    for (const index of [before, after]) {
      const step = workflow.jobs.retain.steps[index];
      expect(step.run).toContain('if ! timeout 60s npx tsx scripts/cleanup_expired_match_archives.ts --measure-usage');
      expect(step.run).toContain('"unavailable":true');
      expect(step.run).toContain('::warning::R2 usage unavailable');
      expect(step.env.CLOUDFLARE_R2_BUCKET_NAME).toContain('secrets.CLOUDFLARE_R2_BUCKET_NAME');
      expect(step['continue-on-error']).toBeUndefined();
    }
  });

  it("propagates command and backup-comparison failures through every composite shell", () => {
    const shellSteps = action.runs.steps.filter((s: any) => s.run);
    expect(shellSteps.length).toBeGreaterThan(0);
    for (const step of shellSteps) {
      expect(step.shell).toBe("bash --noprofile --norc -eo pipefail {0}");
    }
    // 모든 step이 같은 shell 선언을 쓰므로 그 shell의 실패 전파는 한 번만 확인한다
    for (const failure of ["(exit 23) | tee /dev/null", "cmp /dev/null /missing-backup"]) {
      const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c",
        failure + "\nprintf 'UNSAFE_APPLY'"], { encoding: "utf8" });
      expect(result.status).not.toBe(0);
      expect(result.stdout).not.toContain("UNSAFE_APPLY");
    }
  });
});
