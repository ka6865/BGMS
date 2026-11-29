import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DeleteObjectsCommand, HeadObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import dotenv from "dotenv";

const PREFIX = "backups/core-";
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;
const PART = /^([0-9TZ-]+)\/[a-z][a-z0-9_]*\/part-\d{4,}\.json$/;
const MIN_AGE_MS = 7 * 86_400_000;
const MAX_DELETE_OBJECTS = 100;
type Part = { key: string; etag: string; bytes: number; updatedAt: number };

function snapshotTime(stamp: string): number {
  if (!STAMP.test(stamp)) return NaN;
  const iso = stamp.replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, "T$1:$2:$3.$4Z");
  const time = Date.parse(iso);
  return Number.isFinite(time) && new Date(time).toISOString() === iso ? time : NaN;
}

export async function cleanupOrphanCoreBackupParts(input: {
  client: Pick<S3Client, "send">;
  endpoint: string;
  bucket: string;
  snapshot?: string;
  fingerprint?: string;
  now?: number;
}) {
  const { client, bucket: Bucket, endpoint, snapshot, fingerprint, now = Date.now() } = input;
  if ((snapshot !== undefined && !Number.isFinite(snapshotTime(snapshot)))
    || (fingerprint !== undefined && (!snapshot || !/^[a-f0-9]{64}$/.test(fingerprint)))) {
    throw new Error("core-backup-cleanup-arguments-invalid");
  }
  const prefix = PREFIX + (snapshot ?? "");
  const manifests = new Set<string>();
  const groups = new Map<string, Part[]>();
  let token: string | undefined;
  for (let page = 0; ; page++) {
    if (page >= 100) throw new Error("core-backup-cleanup-list-limit");
    const result = await client.send(new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken: token }),
      { abortSignal: AbortSignal.timeout(15_000) });
    for (const item of result.Contents ?? []) {
      if (!item.Key?.startsWith(prefix)) throw new Error("core-backup-cleanup-list-prefix-invalid");
      const suffix = item.Key.slice(PREFIX.length);
      if (suffix.endsWith(".json") && Number.isFinite(snapshotTime(suffix.slice(0, -5)))) {
        manifests.add(suffix.slice(0, -5));
        continue;
      }
      const match = PART.exec(suffix);
      if (!match || !Number.isFinite(snapshotTime(match[1]))) continue;
      const updatedAt = item.LastModified?.getTime();
      if (!item.ETag || !Number.isSafeInteger(item.Size) || item.Size! <= 0 || !Number.isFinite(updatedAt)) {
        throw new Error("core-backup-cleanup-object-metadata-invalid");
      }
      const parts = groups.get(match[1]) ?? [];
      parts.push({ key: item.Key, etag: item.ETag, bytes: item.Size!, updatedAt: updatedAt! });
      groups.set(match[1], parts);
    }
    if (!result.IsTruncated) break;
    if (!result.NextContinuationToken || result.NextContinuationToken === token) throw new Error("core-backup-cleanup-pagination-invalid");
    token = result.NextContinuationToken;
  }

  const candidates = [...groups].filter(([stamp, parts]) =>
    !manifests.has(stamp) && snapshotTime(stamp) <= now - MIN_AGE_MS
    && parts.every(part => part.updatedAt <= now - MIN_AGE_MS));
  const plans = candidates.map(([stamp, parts]) => {
    parts.sort((a, b) => a.key.localeCompare(b.key, "en"));
    const digest = createHash("sha256").update(JSON.stringify([endpoint, Bucket, stamp, parts])).digest("hex");
    return { snapshot: stamp, objects: parts.length, bytes: parts.reduce((sum, part) => sum + part.bytes, 0),
      fingerprint: parts.length <= MAX_DELETE_OBJECTS ? digest : null };
  });
  if (!fingerprint) return { mode: "dry-run", bucket: Bucket, candidates: plans, deletedObjects: 0 };

  const plan = plans.find(plan => plan.snapshot === snapshot && plan.fingerprint === fingerprint);
  if (!plan) throw new Error("core-backup-cleanup-plan-changed");
  const parts = groups.get(plan.snapshot)!;
  for (const part of parts) {
    const current = await client.send(new HeadObjectCommand({ Bucket, Key: part.key }),
      { abortSignal: AbortSignal.timeout(15_000) });
    // HEAD의 HTTP Last-Modified는 초 단위다.
    const partSecond = Math.floor(part.updatedAt / 1000);
    const currentSecond = Math.floor((current.LastModified?.getTime() ?? NaN) / 1000);
    if (current.ETag !== part.etag || current.ContentLength !== part.bytes
      || currentSecond !== partSecond || current.ContentType !== "application/json") {
      throw new Error("core-backup-cleanup-part-changed");
    }
  }

  const assertAbsent = async (Key: string) => {
    try {
      await client.send(new HeadObjectCommand({ Bucket, Key }), { abortSignal: AbortSignal.timeout(15_000) });
    } catch (error) {
      if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return;
      throw error;
    }
    throw new Error("core-backup-cleanup-object-still-exists");
  };
  // 목록 이후 종료된 백업까지 보호하도록 DELETE 직전에 manifest 부재를 확인한다.
  await assertAbsent(PREFIX + plan.snapshot + ".json");
  const result = await client.send(new DeleteObjectsCommand({ Bucket, Delete: {
    Objects: parts.map(part => ({ Key: part.key })), Quiet: true,
  } }), { abortSignal: AbortSignal.timeout(15_000) });
  if (result.Errors?.length) throw new Error("core-backup-cleanup-delete-incomplete");
  for (const part of parts) await assertAbsent(part.key);
  return { mode: "apply", bucket: Bucket, candidates: [plan], deletedObjects: parts.length };
}

async function main() {
  dotenv.config({ path: process.env.BGMS_ENV_FILE || ".env.local", quiet: true });
  const [snapshot, fingerprint, ...extra] = process.argv.slice(2);
  if (extra.length) throw new Error("core-backup-cleanup-arguments-invalid");
  const endpoint = process.env.CLOUDFLARE_R2_ENDPOINT?.trim();
  const accessKeyId = process.env.CLOUDFLARE_R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY?.trim();
  const bucket = process.env.CLOUDFLARE_R2_BUCKET_NAME?.trim();
  if (!endpoint || !accessKeyId || !secretAccessKey || !bucket) throw new Error("core-backup-cleanup-r2-unconfigured");
  const client = new S3Client({ endpoint, region: "auto", forcePathStyle: true, maxAttempts: 2,
    credentials: { accessKeyId, secretAccessKey } });
  try {
    console.info(JSON.stringify(await cleanupOrphanCoreBackupParts({ client, endpoint, bucket, snapshot, fingerprint })));
  } finally {
    client.destroy();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error: unknown) => {
    const reason = error instanceof Error && /^core-backup-cleanup-[a-z-]+$/.test(error.message)
      ? error.message : "core-backup-cleanup-request-failed";
    console.error(reason);
    process.exitCode = 1;
  });
}
