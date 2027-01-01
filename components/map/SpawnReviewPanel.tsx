"use client";

import type { CategoryInfoMap } from "@/types/map-settings";
import type { SpawnReview } from "@/lib/vehicle-spawns/compute";

export type SpawnSnapshot = { matches: number; minMatches: number; points: any[]; from: string; to: string };
type Group = SpawnReview["group"];

export const REVIEW_GROUPS: Record<Group, { label: string; help: string }> = {
  missing: { label: "빠진 위치", help: "여러 경기에서 차량이 나왔지만 지도에 마커가 없는 곳입니다." },
  moved: { label: "위치 차이", help: "마커와 실제 차량 위치가 5m 넘게 떨어져 있습니다. 지도 그림과 비교한 뒤 옮기세요." },
  unseen: { label: "기록 없음", help: "주변에서 차량을 탄 기록이 없습니다. 아무도 타지 않았을 수 있으니 이 이유만으로 지우지 마세요." },
};

export const reviewDetail = (item: SpawnReview) => [
  item.matches && `${item.matches}경기에서 확인`, item.meters && `${Math.round(item.meters)}m 차이`,
].filter(Boolean).join(" · ") || "탑승 기록 없음";

/** 자동 수집한 위치를 묶음별로 보여 준다. 승인은 지도 위 카드에서 한다. */
export function SpawnReviewPanel({ status, snapshot, items, group, focusKey, categories, locked, sure, onGroup, onFocus, onApplySure, onRetry }: {
  status: "loading" | "error" | "ready";
  snapshot: SpawnSnapshot | null;
  items: SpawnReview[];
  group: Group;
  focusKey: string | null;
  categories: CategoryInfoMap;
  locked: boolean;
  sure: SpawnReview[];
  onGroup: (group: Group) => void;
  onFocus: (item: SpawnReview) => void;
  onApplySure: () => void;
  onRetry: () => void;
}) {
  if (status === "loading") return <p role="status" className="p-5 text-sm text-gray-400">자동 수집 결과를 불러오는 중입니다.</p>;
  if (status === "error") return (
    <div role="alert" className="p-5 text-sm text-gray-300">
      <p>자동 수집 결과를 불러오지 못했습니다.</p>
      <button onClick={onRetry} className="mt-3 min-h-11 rounded-lg bg-white/10 px-4 font-bold text-white hover:bg-white/20">다시 불러오기</button>
    </div>
  );
  if (!snapshot) return <p className="p-5 text-sm leading-relaxed text-gray-400">이 맵은 아직 모인 경기 기록이 없습니다. 매일 오전 수집이 끝나면 이곳에 표시됩니다.</p>;

  const shown = items.filter(i => i.group === group);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-3 p-4 pb-3">
        <p className="text-xs leading-relaxed text-gray-400">
          {snapshot.from} ~ {snapshot.to} · {snapshot.matches.toLocaleString()}경기 중 {snapshot.minMatches}경기 이상에서 나온 위치입니다.
        </p>
        {sure.length > 0 && (
          <div>
            <button onClick={onApplySure} disabled={locked} className="min-h-11 w-full rounded-lg bg-[#F2A900] text-sm font-bold text-black disabled:opacity-40">
              확실한 {sure.length}곳 한 번에 적용
            </button>
            <p className="mt-1.5 text-xs leading-relaxed text-gray-400">
              {Math.max(10, snapshot.minMatches * 2)}경기 이상에서 확인된 곳입니다. 추가 {sure.filter(i => i.group === "missing").length} · 이동 {sure.filter(i => i.group === "moved").length}. 저장 전에는 되돌릴 수 있습니다.
            </p>
          </div>
        )}
        <div className="grid grid-cols-3 gap-1">
          {(Object.keys(REVIEW_GROUPS) as Group[]).map(id => (
            <button key={id} aria-pressed={group === id} onClick={() => onGroup(id)}
              className={`min-h-11 rounded-lg px-1 text-xs font-bold ${group === id ? "bg-white text-black" : "bg-white/5 text-gray-300 hover:bg-white/10"}`}>
              {REVIEW_GROUPS[id].label} {items.filter(i => i.group === id).length}
            </button>
          ))}
        </div>
        <p className="text-xs leading-relaxed text-gray-300">{REVIEW_GROUPS[group].help}</p>
      </div>
      <ul className="custom-scrollbar min-h-0 flex-1 overflow-y-auto border-t border-white/5 px-2 py-2">
        {shown.length === 0 && <li className="p-3 text-sm text-gray-400">확인할 항목이 없습니다.</li>}
        {shown.map(item => (
          <li key={item.key}>
            <button onClick={() => onFocus(item)} aria-pressed={focusKey === item.key}
              className={`flex min-h-11 w-full items-center gap-3 rounded-lg px-2 py-2 text-left ${focusKey === item.key ? "bg-[#F2A900]/15" : "hover:bg-white/5"}`}>
              <span aria-hidden className="h-3 w-3 shrink-0 rounded-full" style={{ background: categories[item.type]?.color ?? "#9ca3af" }} />
              <span className="min-w-0 flex-1 truncate text-sm font-bold text-white">{categories[item.type]?.label ?? item.type}</span>
              <span className="shrink-0 text-xs text-gray-400">{reviewDetail(item)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
