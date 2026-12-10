export type Candidate = { accountId: string; nickname: string; rank: number };
export const PUBG_BASE = "https://api.pubg.com/shards/steam";
export const PUBG_RANKED_REGION = "pc-as";
export function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function kstDate(instant: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}

export function previousKstDay(instant = new Date()): string {
  return kstDate(new Date(instant.getTime() - 86_400_000));
}

export function validDay(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && kstDate(new Date(`${value}T00:00:00+09:00`)) === value;
}

export async function readJson(url: string, headers: Record<string, string>, maxBytes: number, timeoutMs = 30_000, onResponse?: (response: Response) => void): Promise<unknown> {
  const response = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
  onResponse?.(response);
  if (!response.ok) throw new Error(`upstream_${response.status}:${new URL(url).pathname.slice(0, 90)}`);
  const length = Number(response.headers.get("content-length"));
  if (length > maxBytes) throw new Error("payload_too_large");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("empty_response");
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) { await reader.cancel(); throw new Error("payload_too_large"); }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function pubgHeaders(key: string) {
  return { Authorization: `Bearer ${key}`, Accept: "application/vnd.api+json" };
}

export function parseLeaderboard(value: unknown, limit: number): Candidate[] {
  const data = record(value);
  const board = record(data?.data);
  const boardAttributes = record(board?.attributes);
  if (board?.type !== "leaderboard" || boardAttributes?.shardId !== "pc-as") throw new Error("leaderboard_invalid");
  const included = Array.isArray(data?.included) ? data.included : [];
  return included.flatMap((raw) => {
    const player = record(raw);
    const attributes = record(player?.attributes);
    const rank = Number(attributes?.rank);
    const name = attributes?.name;
    if (player?.type !== "player" || typeof player.id !== "string" || !/^account\.[A-Za-z0-9_-]+$/.test(player.id)
      || typeof name !== "string" || !Number.isInteger(rank) || rank < 1) return [];
    return [{ accountId: player.id, nickname: name, rank }];
  }).sort((a, b) => a.rank - b.rank).slice(0, limit);
}
