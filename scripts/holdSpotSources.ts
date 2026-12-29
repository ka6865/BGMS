import { ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { downloadFromR2 } from "../lib/pubg-analysis/r2Service";

const PREFIX = "telemetry-source/v1/";
export const KEY = /^telemetry-source\/v1\/(steam|kakao)\/([0-9a-f-]{36})\.json$/;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function listSourceKeys(): Promise<string[]> {
  const s3 = new S3Client({
    region: "auto",
    endpoint: process.env.CLOUDFLARE_R2_ENDPOINT?.trim(),
    credentials: { accessKeyId: process.env.CLOUDFLARE_R2_ACCESS_KEY_ID?.trim() ?? "", secretAccessKey: process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY?.trim() ?? "" },
    forcePathStyle: true,
  });
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const page = await s3.send(new ListObjectsV2Command({ Bucket: process.env.CLOUDFLARE_R2_BUCKET_NAME?.trim(), Prefix: PREFIX, ContinuationToken: token }));
    for (const item of page.Contents ?? []) if (item.Key && KEY.test(item.Key)) keys.push(item.Key);
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return keys;
}

export async function downloadWithRetry(key: string): Promise<string | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await downloadFromR2(key);
    } catch (error) {
      if (attempt >= 4) throw error;
      await sleep(1000 * 2 ** attempt);
    }
  }
}
