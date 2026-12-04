import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { runExpiredMatchArchiveCleanup } from "../scripts/cleanup_expired_match_archives";

const { update, limit, r2Read } = vi.hoisted(() => ({
  update: vi.fn(), limit: vi.fn(), r2Read: vi.fn(),
}));
vi.mock("../lib/pubg-analysis/r2Service", () => ({ isR2Configured: () => true, readObjectForVerification: r2Read }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ abortSignal: () => ({ single: () => ({ data: { generation: 8 } }) }) }) }),
      update,
    }),
    rpc: () => ({ select: () => ({ in: () => ({ limit }) }) }),
  }),
}));

const paths: string[] = [];
afterEach(async () => {
  for (const path of paths.splice(0)) await rm(path, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("대상 없는 배치는 백업 파일 없이 커서 CAS만 진행하고, 비어 있지 않은 계획은 거부한다", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bgms-empty-retention-"));
  paths.push(directory);
  const manifest = join(directory, "manifest.json"), backup = join(directory, "backup.enc");
  const args = ["--platform", "all", "--manifest", manifest, "--backup-artifact", backup];
  const env = { NEXT_PUBLIC_SUPABASE_URL: "https://fixture.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "fixture" };
  limit.mockReturnValue({ abortSignal: () => Promise.resolve({ data: [], error: null }) });
  const generation = vi.fn(() => ({ select: () => ({ abortSignal: () => ({ data: [{ id: 1 }] }) }) }));
  update.mockReturnValue({ eq: () => ({ eq: generation }) });
  const output = vi.spyOn(console, "info").mockImplementation(() => {});

  await runExpiredMatchArchiveCleanup(["--prepare-backup", ...args], env);
  const prepared = JSON.parse(output.mock.calls[0][0]);
  expect(prepared).toMatchObject({ eligibleObjects: 0, backupBytes: 0, emptyPlanSha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
  const advance = ["--apply", "--advance-empty", prepared.emptyPlanSha256, ...args];
  await expect(stat(backup)).rejects.toMatchObject({ code: "ENOENT" });
  expect(update).not.toHaveBeenCalled();

  await expect(runExpiredMatchArchiveCleanup(["--apply", ...args], env)).rejects.toThrow("retention-backup-upload-not-verified");
  await expect(runExpiredMatchArchiveCleanup(["--apply", "--backup-upload-verified", ...args],
    { ...env, R2_RECOVERY_ARCHIVE_KEY: "fixture" })).rejects.toThrow("retention-backup-invalid");
  await runExpiredMatchArchiveCleanup(advance, env);
  expect(update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ played_at: null, generation: 9 }));
  expect(generation).toHaveBeenCalledExactlyOnceWith("generation", 8);
  expect(JSON.parse(output.mock.calls.at(-1)![0])).toMatchObject({ deletedObjects: 0, removedBytes: 0, backupBytes: 0 });

  const plan = JSON.parse(await readFile(manifest, "utf8"));
  await writeFile(manifest, JSON.stringify({ ...plan, objects: [{}] }));
  await expect(runExpiredMatchArchiveCleanup(advance, env)).rejects.toThrow("retention-nonempty-manifest");
  await writeFile(manifest, JSON.stringify({ ...plan, cursorGeneration: 9 }));
  await expect(runExpiredMatchArchiveCleanup(advance, env)).rejects.toThrow("retention-empty-plan-changed");
  expect(update).toHaveBeenCalledTimes(1);
  expect(r2Read).not.toHaveBeenCalled();
});
