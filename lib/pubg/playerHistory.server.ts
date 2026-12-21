import type { SupabaseClient } from "@supabase/supabase-js";
import { getCachedPlayerAccountId, getPrivatePlayersList, matchesPrivatePlayer } from "./privatePlayers";
import { normalizeName } from "@/lib/pubg-analysis/utils";
import { buildTelemetryPlayerKey } from "@/lib/pubg-analysis/telemetryCacheKey";
import { MATCH_DETAIL_RETENTION_DAYS } from "@/lib/pubg-analysis/matchRetention";

// 옛 이름은 그 계정으로 기록된 개별 경기에서만 유효하다. 닉네임 전체에 대한 별칭으로 쓰지 않는다.
export async function playerHistory(db: SupabaseClient, platform: string, nickname: string,
  scope: readonly string[] | "recent" | "comparison", knownAccount?: string,
  storedRows?: readonly { match_id: string; platform: string; account_id?: string; player_id: string }[]) {
  const current = normalizeName(nickname);
  const names = new Map<string, string>();
  let account = knownAccount;
  try {
    account ??= await getCachedPlayerAccountId(platform, current, db) ?? undefined;
    if (account && /^account\.[A-Za-z0-9_-]+$/.test(account)) {
      let records = storedRows;
      if (!records) {
        let query = db.from("pubg_player_matches").select("match_id,player_id,account_id,platform")
          .eq("platform", platform).eq("account_id", account);
        if (scope === "recent") query = query.gte("played_at", new Date(Date.now() - MATCH_DETAIL_RETENTION_DAYS * 86400000).toISOString());
        else if (scope !== "comparison") query = query.in("match_id", [...scope]);
        const { data, error } = await query.order("played_at", {ascending:false}).limit(scope === "comparison" ? 200 : 1000);
        if (error) throw error;
        records = data ?? [];
      }
      const conflicts = new Set<string>();
      for (const row of records ?? []) {
        if (row.platform !== platform || row.account_id !== account || typeof row.match_id !== "string" ||
            !row.match_id || typeof row.player_id !== "string" || !row.player_id.trim()) continue;
        if (typeof scope !== "string" && !scope.includes(row.match_id)) continue;
        const name = normalizeName(row.player_id);
        if (names.has(row.match_id) && names.get(row.match_id) !== name) conflicts.add(row.match_id);
        names.set(row.match_id, name);
      }
      for (const id of conflicts) names.delete(id);
      if ([...names.values()].some(n => n !== current)) {
        const privacy = await getPrivatePlayersList(db);
        for (const [id, name] of names) {
          if (matchesPrivatePlayer(privacy, platform, name, account) || matchesPrivatePlayer(privacy, platform, current, account)) names.delete(id);
        }
      }
    } else account = undefined;
  } catch {
    // 조회 실패 시 기존 이름으로만 조회하고 다른 이름으로 범위를 넓히지 않는다.
    names.clear();
  }
  const at = (matchId: string) => names.get(matchId) ?? current;
  const aliases = [...new Set([current, ...names.values()])];
  const accepts = (matchId: string, stats: unknown) => {
    if (!account) return true;
    const actor = stats as {playerId?: unknown; accountId?: unknown} | null;
    const values = [actor?.playerId, actor?.accountId].filter(Boolean);
    if (!values.length) return at(matchId) === current;
    return values.every(id => id === account || id === buildTelemetryPlayerKey(account!));
  };
  return { current, account, at, aliases, accepts, names };
}

export type PlayerHistory = Awaited<ReturnType<typeof playerHistory>>;
