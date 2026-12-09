export type TelemetryDownloadLimits = {
  maxTelemetryCompressedBytes: number;
  maxTelemetryDecompressedBytes: number;
};

/** 압축·해제 크기 한도를 지키며 PUBG 텔레메트리 배열을 읽는다. */
export async function readTelemetryEvents(
  response: Response,
  config: TelemetryDownloadLimits,
): Promise<unknown[]> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength)
    && declaredLength > config.maxTelemetryCompressedBytes) {
    throw new Error("telemetry-compressed-limit");
  }

  const chunks: Uint8Array[] = [];
  let compressedBytes = 0;
  const reader = response.body?.getReader();
  if (reader) {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        compressedBytes += value.byteLength;
        if (compressedBytes > config.maxTelemetryCompressedBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error("telemetry-compressed-limit");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  const bytes = Buffer.concat(chunks, compressedBytes);
  const output = bytes[0] === 0x1f && bytes[1] === 0x8b
    ? (await import("node:zlib")).gunzipSync(bytes, {
        maxOutputLength: config.maxTelemetryDecompressedBytes,
      })
    : bytes;
  if (output.byteLength > config.maxTelemetryDecompressedBytes) {
    throw new Error("telemetry-decompressed-limit");
  }
  const parsed: unknown = JSON.parse(output.toString("utf8"));
  if (!Array.isArray(parsed)) throw new Error("telemetry-invalid-root");
  return parsed;
}
