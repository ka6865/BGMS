import { getCrateSaleStatus, isCrateSaleEnded, toKstInputValue, type CrateSaleStatus } from "@/lib/crates/saleStatus";

export interface CrateListItem {
  id: string;
  name: string;
  active: boolean;
  end_date: string | null;
}

const GROUPS: { status: CrateSaleStatus; label: string; className: string }[] = [
  { status: "ending", label: "7일 안에 종료", className: "text-red-300" },
  { status: "onSale", label: "판매 중", className: "text-emerald-300" },
  { status: "noEndDate", label: "판매 중 · 종료일 없음", className: "text-amber-300" },
  { status: "ended", label: "종료 · 숨김", className: "text-gray-300" },
];

export default function CrateSaleList({ crates, selectedId, pendingId, onSelect, onToggle }: {
  crates: CrateListItem[];
  selectedId?: string;
  pendingId: string | null;
  onSelect: (crate: CrateListItem) => void;
  onToggle: (crate: CrateListItem) => void;
}) {
  return GROUPS.map(({ status, label, className }) => {
    const group = crates.filter(crate => getCrateSaleStatus(crate) === status);
    if (group.length === 0) return null;
    return (
      <section key={status} aria-label={label}>
        <h3 className={`px-4 py-2 bg-[#1a1a1a] border-b border-[#222] text-xs font-bold ${className}`}>{label} {group.length}</h3>
        <ul>
          {group.map(crate => {
            const expired = isCrateSaleEnded(crate.end_date);
            return (
              <li key={crate.id} className={`flex items-stretch border-b border-[#222] ${selectedId === crate.id ? "bg-[#1a1a1a] border-l-4 border-l-[#F2A900]" : ""}`}>
                <button
                  type="button"
                  aria-current={selectedId === crate.id ? "true" : undefined}
                  onClick={() => onSelect(crate)}
                  className="min-w-0 flex-1 min-h-14 px-4 py-2 text-left hover:bg-[#1a1a1a] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#F2A900]"
                >
                  <span className="block text-sm font-bold break-keep">{crate.name}</span>
                  {crate.end_date && <span className="block mt-0.5 text-xs text-gray-400">{toKstInputValue(crate.end_date).replace("T", " ")} {expired ? "종료" : "종료 예정"}</span>}
                </button>
                {/* 종료일이 지난 상자는 날짜를 바꾸기 전에는 켜도 숨겨지므로 버튼을 보이지 않는다. */}
                {!expired && (
                  <button
                    type="button"
                    disabled={pendingId !== null}
                    aria-label={`${crate.name} ${crate.active ? "내리기" : "다시 올리기"}`}
                    onClick={() => onToggle(crate)}
                    className="shrink-0 min-h-11 px-3 text-xs font-bold text-gray-200 hover:bg-[#252525] disabled:opacity-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#F2A900]"
                  >
                    {pendingId === crate.id ? "처리 중" : crate.active ? "내리기" : "올리기"}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    );
  });
}
