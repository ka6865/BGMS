import { DeleteObjectsCommand, HeadObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import { cleanupOrphanCoreBackupParts } from "../scripts/cleanup_r2_orphan_core_backups";

const snapshot = "2026-10-13T15-07-54-445Z";
const root = "backups/core-" + snapshot;
const part = root + "/profiles/part-0001.json";
const image = root + "/profiles/photo.webp";
const manifest = root + ".json";
const modified = new Date("2026-10-13T15:08:00.123Z");
const now = Date.parse("2026-11-29T00:00:00Z");
const config = { bucket: "fixture", endpoint: "https://example.invalid", now, snapshot };

function fixture({ hasManifest = false, contentType = "application/json", bytes = 5, manifestAppears = false,
  recentlyModified = false, deleteError = false } = {}) {
  let removed = false;
  const send = vi.fn(async (command: ListObjectsV2Command | HeadObjectCommand | DeleteObjectsCommand) => {
    if (command instanceof ListObjectsV2Command) {
      expect(command.input.Prefix).toBe(root);
      if (!command.input.ContinuationToken) return {
        Contents: [{ Key: part, ETag: '"part"', Size: bytes, LastModified: recentlyModified ? new Date(now) : modified }],
        IsTruncated: true, NextContinuationToken: "last",
      };
      return { Contents: [{ Key: image }, ...(hasManifest ? [{ Key: manifest }] : [])] };
    }
    if (command instanceof HeadObjectCommand) {
      if ((command.input.Key === manifest && !manifestAppears) || (command.input.Key === part && removed)) {
        throw Object.assign(new Error("not found"), { $metadata: { httpStatusCode: 404 } });
      }
      return { ETag: '"part"', ContentLength: bytes, ContentType: contentType, LastModified: new Date("2026-10-13T15:08:00Z") };
    }
    expect(command.input.Delete?.Objects).toEqual([{ Key: part }]);
    if (deleteError) return { Errors: [{ Key: part, Code: "AccessDenied" }] };
    removed = true;
    return {};
  });
  return { client: { send } as unknown as Parameters<typeof cleanupOrphanCoreBackupParts>[0]["client"], send };
}

describe("R2 핵심 백업 고아 조각 정리", () => {
  it("dry-run은 전체 페이지와 보존 기간을 확인하고 삭제하지 않는다", async () => {
    const { client, send } = fixture();
    const result = await cleanupOrphanCoreBackupParts({ ...config, client });
    expect(result).toMatchObject({ mode: "dry-run", deletedObjects: 0,
      candidates: [{ snapshot, objects: 1, bytes: 5, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) }] });
    expect(send.mock.calls.every(([command]) => command instanceof ListObjectsV2Command)).toBe(true);
    for (const options of [{ hasManifest: true }, { recentlyModified: true }]) {
      expect(await cleanupOrphanCoreBackupParts({ ...config, client: fixture(options).client }))
        .toMatchObject({ candidates: [], deletedObjects: 0 });
    }
  });

  it("승인한 조각만 확인 후 삭제하고 HEAD로 부재를 확인한다", async () => {
    const { client, send } = fixture();
    const { candidates } = await cleanupOrphanCoreBackupParts({ ...config, client });
    send.mockClear();
    const result = await cleanupOrphanCoreBackupParts({ ...config, client, fingerprint: candidates[0].fingerprint! });
    expect(result).toMatchObject({ mode: "apply", deletedObjects: 1 });
    expect(send.mock.calls.slice(2).map(([command]) => command instanceof HeadObjectCommand ? command.input.Key :
      command instanceof DeleteObjectsCommand ? "delete" : "unexpected")).toEqual([part, manifest, "delete", part]);
  });

  it.each([
    [{ bytes: 7 }, "plan-changed"],
    [{ hasManifest: true }, "plan-changed"],
    [{ manifestAppears: true }, "object-still-exists"],
    [{ contentType: "image/png" }, "part-changed"],
  ])("대상 상태가 바뀌면 정리를 차단한다 (%j)", async (options, reason) => {
    const { candidates } = await cleanupOrphanCoreBackupParts({ ...config, client: fixture().client });
    const { client, send } = fixture(options);
    await expect(cleanupOrphanCoreBackupParts({ ...config, client, fingerprint: candidates[0].fingerprint! })).rejects.toThrow(reason);
    expect(send.mock.calls.some(([command]) => command instanceof DeleteObjectsCommand)).toBe(false);
  });

  it("삭제 API가 조각 단위 오류를 반환하면 실패한다", async () => {
    const { client } = fixture({ deleteError: true });
    const { candidates } = await cleanupOrphanCoreBackupParts({ ...config, client });
    await expect(cleanupOrphanCoreBackupParts({ ...config, client, fingerprint: candidates[0].fingerprint! }))
      .rejects.toThrow("delete-incomplete");
  });
});
