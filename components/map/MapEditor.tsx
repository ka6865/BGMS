"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  MapContainer,
  TileLayer,
  Marker,
  CircleMarker,
  Tooltip,
  useMapEvents,
  useMap,
} from "react-leaflet";
import L, { CRS } from "leaflet";
import "leaflet/dist/leaflet.css";
import { 
  Eye, 
  EyeOff, 
  Save, 
  Trash2, 
  LogOut, 
  FileJson,
  Undo2,
  Search,
  X
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { toast } from "sonner";
import { useMapSettings } from "@/hooks/useMapSettings";
import { InlineIconLabel } from "@/components/common/InlineIconLabel";
import { markerPreview, tileValue } from "@/lib/markerCoordinates";
import { confirmWrites, fetchForeignIds, fetchMapMarkers, nextMarkerId, planMarkerSave, writeMarkerPlan } from "@/lib/mapMarkers";
import { isSureSpawn, reviewSpawns, type SpawnReview } from "@/lib/vehicle-spawns/compute";
import { REVIEW_GROUPS, SpawnReviewPanel, reviewDetail, type SpawnSnapshot } from "@/components/map/SpawnReviewPanel";
import ConfirmModal from "@/components/common/ConfirmModal";

// SVG 경로와 색상을 조합해 커스텀 지도 마커 아이콘 객체 생성
const createPinIcon = (colorCode: string, pathData: string) => {
  return L.divIcon({
    className: "custom-pin-icon",
    html: `
      <div style="position: relative; width: 28px; height: 38px;">
        <svg viewBox="0 0 30 42" style="width: 100%; height: 100%; filter: drop-shadow(0 2px 3px rgba(0,0,0,0.3));">
          <path d="M15 0C6.7 0 0 6.7 0 15c0 8.3 15 27 15 27s15-18.7 15-27C30 6.7 23.3 0 15 0z" fill="${colorCode}"/>
        </svg>
        <div style="position: absolute; top: 0; left: 0; width: 100%; height: 26px; display: flex; align-items: center; justify-content: center;">
          <svg viewBox="0 0 24 24" style="width: 16px; height: 16px; fill: white;">
            <path d="${pathData}"/>
          </svg>
        </div>
      </div>
    `,
    iconSize: [28, 38],
    iconAnchor: [14, 38],
  });
};

const MAP_LIST = [
  { id: "Erangel", label: "에란겔", imageUrl: "/Erangel.jpg" },
  { id: "Miramar", label: "미라마", imageUrl: "/Miramar.jpg" },
  { id: "Taego", label: "태이고", imageUrl: "/Taego.jpg" },
  { id: "Rondo", label: "론도", imageUrl: "/Rondo.jpg" },
  { id: "Vikendi", label: "비켄디", imageUrl: "/Vikendi.jpg" },
  { id: "Deston", label: "데스턴", imageUrl: "/Deston.jpg" },
] as const;

const MapEvents = ({
  onClick,
}: {
  onClick: (e: L.LeafletMouseEvent) => void;
}) => {
  useMapEvents({ click: onClick });
  return null;
};

const MapController = ({
  center,
  zoom,
  focus,
}: {
  center: [number, number];
  zoom: number;
  focus: SpawnReview | null;
}) => {
  const map = useMap();
  useEffect(() => {
    // Leaflet의 tap 핸들러가 모바일에서 click 이벤트를 삼키는 현상을 방지
    if ((map as any).tap) {
      (map as any).tap.disable();
    }
  }, [map]);

  useEffect(() => {
    map.setView(center, zoom, { animate: true });
  }, [center, zoom, map]);

  // 검토 항목을 고르면 그 위치로 옮기고, 닫아도 보던 화면을 유지한다.
  const key = focus?.key, x = focus?.x, y = focus?.y;
  useEffect(() => {
    if (key && x !== undefined && y !== undefined) map.setView([y, x], 0, { animate: true });
  }, [key, x, y, map]);
  return null;
};

const MapEditorComponent = () => {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [isAuthorized, setIsAuthorized] = useState(false);
  const [activeMapId, setActiveMapId] = useState<(typeof MAP_LIST)[number]["id"]>("Erangel");
  const [isSaving, setIsSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<ReturnType<typeof markerPreview> | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

  // 모바일 화면 감지
  useEffect(() => {
    const handleResize = () => {
      setIsMobile(window.innerWidth < 768);
    };
    handleResize();
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  const currentMap = MAP_LIST.find((m) => m.id === activeMapId);

  const imageWidth = 8192;
  const imageHeight = 8192;
  const bounds: [[number, number], [number, number]] = [
    [0, 0],
    [imageHeight, imageWidth],
  ];

  const latParam = searchParams?.get("lat");
  const lngParam = searchParams?.get("lng");

  const initialCenter = useMemo<[number, number]>(() => {
    return latParam && lngParam
      ? [Number(latParam), Number(lngParam)]
      : [imageHeight / 2, imageWidth / 2];
  }, [latParam, lngParam, imageHeight, imageWidth]);

  const initialZoom = useMemo(() => {
    return latParam && lngParam ? 0 : -3;
  }, [latParam, lngParam]);

  const [isLoaded, setIsLoaded] = useState(false);
  const [vehicles, setVehicles] = useState<any[]>([]);
  const [pendingVehicles, setPendingVehicles] = useState<any[]>([]);
  // 저장할 때 내 변경과 다른 편집자의 변경을 구분하는 기준이다.
  const [savedMarkers, setSavedMarkers] = useState<any[]>([]);
  // 직전 저장에서 보낸 행이다. 응답이 끊겨도 다음 저장에서 반영 여부를 확인한다.
  const lastWrites = useRef<any[]>([]);
  // 미리보기·가져오기·저장 중에는 기존 마커를 바꾸지 않는다.
  const locked = !isLoaded || !!preview || isImporting || isSaving;

  // 3단계 알럿 모달화 상태
  const [isClearAllModalOpen, setIsClearAllModalOpen] = useState(false);
  const [isSaveConfirmModalOpen, setIsSaveConfirmModalOpen] = useState(false);
  // 저장하지 않은 변경을 버리기 전에 확인할 동작이다.
  const [discardFor, setDiscardFor] = useState<"undo" | "home" | (typeof MAP_LIST)[number]["id"] | null>(null);

  const [tab, setTab] = useState<"edit" | "review">("edit");
  const [spawns, setSpawns] = useState<{ map: string; snapshot: SpawnSnapshot | null; error?: boolean } | null>(null);
  const [spawnRetry, setSpawnRetry] = useState(0);
  const [reviewGroup, setReviewGroup] = useState<SpawnReview["group"]>("missing");
  const [focusKey, setFocusKey] = useState<string | null>(null);

  const { activeCategories: allowedCategories, categoryInfoMap } = useMapSettings(activeMapId, true);

  const icons = useMemo(() => {
    const res: Record<string, L.DivIcon> = {};
    Object.keys(categoryInfoMap).forEach((key) => {
      res[key] = createPinIcon(
        categoryInfoMap[key].color,
        categoryInfoMap[key].path
      );
    });
    return res;
  }, [categoryInfoMap]);

  const [activeType, setActiveType] = useState<string>("Esports");
  const [filters, setFilters] = useState<Record<string, boolean>>({});
  const [searchTerm, setSearchTerm] = useState("");

  // categoryInfoMap 로드 시 필터 초기화
  useEffect(() => {
    if (Object.keys(categoryInfoMap).length > 0) {
      setFilters(prev => {
        const next = { ...prev };
        Object.keys(categoryInfoMap).forEach(key => {
          if (next[key] === undefined) next[key] = true;
        });
        return next;
      });
    }
  }, [categoryInfoMap]);

  const effectiveActiveType = useMemo(() => {
    if (Object.keys(categoryInfoMap).includes(activeType)) return activeType;
    return Object.keys(categoryInfoMap)[0] || "Esports";
  }, [activeType, categoryInfoMap]);

  useEffect(() => {
    // 지도를 바꾼 뒤 늦게 도착한 이전 지도 응답이 현재 지도 상태를 덮어쓰지 않게 한다.
    let cancelled = false;
    const checkAdmin = async () => {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session) {
        toast.error("관리자 로그인이 필요합니다.");
        router.push("/login");
        return;
      }

      const { data: profile } = await supabase
        .from("profiles")
        .select("role")
        .eq("id", session.user.id)
        .single();

      if (profile?.role !== "admin") {
        toast.warning("관리자 권한이 없습니다.");
        router.push("/");
        return;
      }

      setIsAuthorized(true);

      let currentMapMarkers: any[];
      try {
        currentMapMarkers = (await fetchMapMarkers(supabase, activeMapId)).map((v) => ({ ...v, mapId: v.map_id }));
      } catch (error) {
        if (cancelled) return;
        console.error("Error fetching map markers:", error);
        toast.error("마커 데이터를 불러오는 데 실패했습니다.");
        return;
      }
      if (cancelled) return;

      setSavedMarkers(currentMapMarkers);
      lastWrites.current = [];
      setVehicles(currentMapMarkers);

      const { data: pendingData } = await supabase
        .from("pending_markers")
        .select("*")
        .eq("map_name", activeMapId);
      if (cancelled) return;

      setPendingVehicles(pendingData || []);

      setIsLoaded(true);
    };
    checkAdmin();
    return () => {
      cancelled = true;
    };
  }, [router, activeMapId]);

  useEffect(() => {
    if (isLoaded)
      localStorage.setItem("pubg-vehicles", JSON.stringify(vehicles));
  }, [vehicles, isLoaded]);

  useEffect(() => {
    if (!isAuthorized) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/admin/vehicle-spawns?map=${activeMapId}`);
        if (!res.ok) throw new Error(String(res.status));
        const snapshot = await res.json();
        if (!cancelled) setSpawns({ map: activeMapId, snapshot });
      } catch {
        if (!cancelled) setSpawns({ map: activeMapId, snapshot: null, error: true });
      }
    })();
    return () => { cancelled = true; };
  }, [isAuthorized, activeMapId, spawnRetry]);

  const changes = useMemo(() => {
    const before = new Map(savedMarkers.map((v) => [v.id, v]));
    const kept = vehicles.filter((v) => before.has(v.id));
    const moved = kept.filter((v) => v.x !== before.get(v.id).x || v.y !== before.get(v.id).y).length;
    return { added: vehicles.length - kept.length, moved, removed: before.size - kept.length };
  }, [vehicles, savedMarkers]);
  const changeCount = changes.added + changes.moved + changes.removed;
  const changeText = [changes.added && `추가 ${changes.added}`, changes.moved && `이동 ${changes.moved}`, changes.removed && `삭제 ${changes.removed}`].filter(Boolean).join(" · ");

  const snapshot = spawns?.map === activeMapId ? spawns.snapshot : null;
  // 편집 중인 마커와 바로 비교하므로 추가하거나 옮긴 항목은 목록에서 사라진다.
  const reviews = useMemo(
    () => (isLoaded && snapshot ? reviewSpawns(activeMapId, vehicles, snapshot.points) : []),
    [isLoaded, snapshot, activeMapId, vehicles],
  );
  // 이용자 지도 메뉴에 없는 종류는 추가해도 보이지 않으므로 한 번에 적용하지 않는다.
  const sureReviews = snapshot ? reviews.filter((i) => isSureSpawn(i, snapshot.minMatches) && allowedCategories.includes(i.type)) : [];
  const groupReviews = tab === "review" ? reviews.filter((i) => i.group === reviewGroup) : [];
  const focusIndex = groupReviews.findIndex((i) => i.key === focusKey);
  const focus = groupReviews[focusIndex] ?? null;

  const focusReview = (item: SpawnReview | undefined) => {
    setFocusKey(item?.key ?? null);
    if (!item) return;
    setFilters((prev) => ({ ...prev, [item.type]: true }));
    setIsSidebarOpen(false);
  };
  const stepReview = (step: number) => focusReview(groupReviews[(focusIndex + step + groupReviews.length) % groupReviews.length]);

  const approveReview = () => {
    if (locked || !focus) return;
    if (focus.group === "missing" && !addMarkers([focus])) return;
    if (focus.group === "moved") updateVehiclePos(focus.markerId!, focus.y, focus.x);
    // 다음 항목으로 바로 넘어가 연달아 확인할 수 있게 한다.
    focusReview(groupReviews[focusIndex + 1] ?? groupReviews[focusIndex - 1]);
  };

  const applySure = () => {
    if (locked) return;
    const target = new Map(sureReviews.filter((i) => i.group === "moved").map((i) => [i.markerId, i]));
    const moved = vehicles.map((v) => { const to = target.get(v.id); return to ? { ...v, x: to.x, y: to.y } : v; });
    if (!addMarkers(sureReviews.filter((i) => i.group === "missing"), moved)) return;
    setFocusKey(null);
    toast.success(`${sureReviews.length}곳을 적용했습니다. 지도를 확인한 뒤 저장하세요.`);
  };

  const openMap = (id: (typeof MAP_LIST)[number]["id"]) => {
    setPreview(null);
    setFocusKey(null);
    setIsLoaded(false);
    setActiveMapId(id);
  };

  const executeDiscard = () => {
    const next = discardFor;
    setDiscardFor(null);
    if (isSaving || !next) return;
    setVehicles(savedMarkers);
    if (next === "home") router.push("/");
    else if (next !== "undo") openMap(next);
  };

  const visibleVehicles = useMemo(() => {
    return vehicles.filter(
      (v) =>
        (v.mapId === activeMapId || (!v.mapId && activeMapId === "Erangel")) &&
        filters[v.type]
    );
  }, [vehicles, activeMapId, filters]);

  const removeVehicle = (id: number) => {
    if (locked) return;
    setVehicles((prev) => prev.filter((v) => v.id !== id));
  };

  const clearAllVehicles = () => {
    if (locked) return;
    setIsClearAllModalOpen(true);
  };

  const executeClearAllVehicles = () => {
    setIsClearAllModalOpen(false);
    if (locked) return;
    setVehicles((prev) =>
      prev.filter(
        (v) =>
          !(
            v.mapId === activeMapId ||
            (!v.mapId && activeMapId === "Erangel")
          )
      )
    );
    toast.success("현재 맵의 모든 마커가 삭제되었습니다.");
  };

  const updateVehiclePos = (id: number, newY: number, newX: number) => {
    if (locked) return;
    setVehicles((prev) =>
      prev.map((v) => (v.id === id ? { ...v, y: newY, x: newX } : v))
    );
  };

  const toggleFilter = (type: string) =>
    setFilters((prev) => ({ ...prev, [type]: !prev[type] }));

  const getCount = (type: string) =>
    vehicles.filter(
      (v) =>
        (v.mapId === activeMapId || (!v.mapId && activeMapId === "Erangel")) &&
        v.type === type
    ).length;

  const totalCount = vehicles.filter(
    (v) => v.mapId === activeMapId || (!v.mapId && activeMapId === "Erangel")
  ).length;

  const handleSaveToDB = () => {
    if (locked) return;
    if (vehicles.some(v => !tileValue(v.x) || !tileValue(v.y))) {
      toast.error("지도 범위 밖의 마커를 수정한 뒤 저장하세요.");
      return;
    }
    setIsSaveConfirmModalOpen(true);
  };

  const executeSaveToDB = async () => {
    setIsSaveConfirmModalOpen(false);
    if (locked) return;
    setIsSaving(true);

    try {
      const taken = await fetchForeignIds(supabase, activeMapId);
      const remote = (await fetchMapMarkers(supabase, activeMapId)).map((v) => ({ ...v, mapId: v.map_id }));
      const base = confirmWrites(savedMarkers, lastWrites.current, remote);
      const plan = planMarkerSave(activeMapId, base, vehicles, remote, taken);
      if (plan.conflicts) {
        throw new Error(`다른 편집자가 바꾼 마커 ${plan.conflicts}개와 겹쳐 저장하지 않았습니다. 맵을 다시 불러온 뒤 수정하세요.`);
      }
      setVehicles(plan.rows);
      lastWrites.current = [...plan.insert, ...plan.update.map((u) => u.to)];
      const saved = new Map(remote.map((v) => [v.id, v]));
      try {
        await writeMarkerPlan(supabase, activeMapId, plan, saved);
      } finally {
        // 일부만 저장된 뒤에도 다음 저장은 실제로 저장된 상태를 기준으로 비교한다.
        setSavedMarkers([...saved.values()]);
      }
      toast.success(
        `'${currentMap?.label}' 맵의 마커 ${plan.rows.length}개가 저장되었습니다!`
      );
    } catch (error: any) {
      console.error("서버 저장 에러:", error);
      toast.error("저장 실패: " + (error.message || "알 수 없는 오류 발생."));
    } finally {
      setIsSaving(false);
    }
  };

  const handleMapClick = (e: L.LeafletMouseEvent) => {
    if (locked || tab === "review" || !tileValue(e.latlng.lng) || !tileValue(e.latlng.lat)) return;
    const newVehicle = {
      id: Date.now(),
      name: categoryInfoMap[effectiveActiveType]?.label || "마커",
      x: e.latlng.lng,
      y: e.latlng.lat,
      mapId: activeMapId,
      type: effectiveActiveType,
    };
    setVehicles((prev) => [...prev, newVehicle]);
    
    // 마커 추가 시 가시성 필터가 꺼져있으면 켜줌
    if (!filters[effectiveActiveType]) {
      setFilters(prev => ({ ...prev, [effectiveActiveType]: true }));
    }
  };

  const handleImportJSON = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setIsImporting(true);
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error("5MB 이하의 파일을 선택하세요.");
      setPreview(markerPreview(JSON.parse(await file.text()), activeMapId, Object.keys(categoryInfoMap)));
      if (isMobile) setIsSidebarOpen(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "파일을 읽지 못했습니다.");
    } finally {
      setIsImporting(false);
    }
  };

  const addMarkers = (markers: { type: string; x: number; y: number; name?: string }[], current = vehicles) => {
    // 편집 중 지운 행의 ID도 저장 전까지는 DB에 남아 있으므로 새 마커에 쓰지 않는다.
    const used = new Set([...vehicles, ...savedMarkers].map(v => Number(v.id)));
    try {
      const additions = markers.map(({ type, x, y, name }) => ({
        id: nextMarkerId(activeMapId, type, used), type, x, y, mapId: activeMapId, name: name || categoryInfoMap[type]?.label || type,
      }));
      setVehicles([...current, ...additions]);
      setFilters(prev => ({ ...prev, ...Object.fromEntries(additions.map(v => [v.type, true])) }));
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "마커를 추가하지 못했습니다.");
      return false;
    }
  };

  const applyPreview = () => {
    if (!preview || preview.map !== activeMapId || !isLoaded) return;
    if (addMarkers(preview.markers)) setPreview(null);
  };

  if (!isAuthorized)
    return (
      <div className="w-full h-screen bg-[#0b0f19] flex items-center justify-center text-white font-bold">
        권한 확인 중...
      </div>
    );

  return (
    <div className="relative flex h-[calc(100dvh-56px)] w-full overflow-hidden bg-[#0b0f19]">
      {/* 모바일 화면용 사이드바 배경 Overlay */}
      {isMobile && isSidebarOpen && (
        <div 
          onClick={() => setIsSidebarOpen(false)}
          className="fixed inset-0 bg-black/60 z-[5500] backdrop-blur-sm transition-opacity duration-300"
        />
      )}

      {/*  사이드바 개편 */}
      <aside className={`
        ${isMobile 
          ? `fixed left-0 top-0 bottom-0 z-[6000] w-[300px] transition-transform duration-300 shadow-2xl ${isSidebarOpen ? 'translate-x-0' : 'translate-x-[-100%]'}` 
          : 'w-[340px]'
        } 
        flex flex-col bg-[#111827]/95 backdrop-blur-xl border-r border-white/5 shadow-2xl h-full
      `}>
        {/* 사이드바 헤더 */}
        <div className="border-b border-white/5 p-4">
          <div className="mb-3 flex items-center justify-between">
            <h1 className="text-lg font-black text-white">지도 마커 편집</h1>
            <div className="flex items-center gap-1">
              <button
                onClick={() => (changeCount ? setDiscardFor("home") : router.push("/"))}
                disabled={isSaving}
                className="flex h-11 w-11 items-center justify-center rounded-lg text-gray-400 hover:bg-white/5 hover:text-white"
                title="나가기"
                aria-label="나가기"
              >
                <LogOut size={20} />
              </button>
              {isMobile && (
                <button
                  onClick={() => setIsSidebarOpen(false)}
                  className="flex h-11 w-11 items-center justify-center rounded-lg text-gray-400 hover:bg-white/5 hover:text-white"
                  title="닫기"
                  aria-label="닫기"
                >
                  <X size={20} />
                </button>
              )}
            </div>
          </div>

          <div role="group" aria-label="맵 선택" className="grid grid-cols-3 gap-1.5">
            {MAP_LIST.map((m) => (
              <button
                key={m.id}
                aria-pressed={activeMapId === m.id}
                disabled={isImporting || isSaving}
                onClick={() => {
                  if (activeMapId === m.id) return;
                  if (changeCount) setDiscardFor(m.id);
                  else openMap(m.id);
                }}
                className={`min-h-10 rounded-lg text-sm font-bold transition-colors ${
                  activeMapId === m.id ? "bg-[#F2A900] text-black" : "bg-white/5 text-gray-300 hover:bg-white/10"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div role="group" aria-label="작업 선택" className="mt-3 grid grid-cols-2 border-b border-white/10">
            {([["edit", "직접 편집"], ["review", "자동 수집 검토"]] as const).map(([id, label]) => (
              <button
                key={id}
                aria-pressed={tab === id}
                onClick={() => { setTab(id); setFocusKey(null); }}
                className={`min-h-11 border-b-2 text-sm font-bold ${tab === id ? "border-[#F2A900] text-white" : "border-transparent text-gray-400 hover:text-white"}`}
              >
                {label}
                {id === "review" && reviews.some((i) => i.group !== "unseen") && (
                  <span className="ml-1.5 rounded-full bg-[#F2A900] px-1.5 py-0.5 text-[11px] text-black">{reviews.filter((i) => i.group !== "unseen").length}</span>
                )}
              </button>
            ))}
          </div>
        </div>

        {tab === "review" && (
          <SpawnReviewPanel
            status={spawns?.map !== activeMapId || (!isLoaded && !spawns.error) ? "loading" : spawns.error ? "error" : "ready"}
            snapshot={snapshot}
            items={reviews}
            group={reviewGroup}
            focusKey={focusKey}
            categories={categoryInfoMap}
            locked={locked}
            onGroup={(group) => { setReviewGroup(group); setFocusKey(null); }}
            onFocus={focusReview}
            sure={sureReviews}
            onApplySure={applySure}
            onRetry={() => { setSpawns(null); setSpawnRetry((n) => n + 1); }}
          />
        )}

        {/* 카테고리 리스트 섹션 */}
        <div className={`custom-scrollbar flex-1 space-y-1 overflow-y-auto p-4 ${tab === "edit" ? "" : "hidden"}`}>
          <p className="text-xs leading-relaxed text-gray-400">종류를 고르고 지도를 누르면 마커가 추가됩니다. 마커는 끌어서 옮기고, 오른쪽 클릭이나 길게 눌러 지웁니다.</p>
          <div className="relative py-2">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" size={14} />
            <input
              type="text"
              placeholder="마커 종류 검색"
              aria-label="마커 종류 검색"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="min-h-11 w-full rounded-lg border border-white/10 bg-white/5 pl-9 pr-10 text-base text-white placeholder-gray-500 outline-none focus:border-[#F2A900]/60 md:text-sm"
            />
            {searchTerm && (
              <button
                onClick={() => setSearchTerm("")}
                aria-label="검색어 지우기"
                className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center text-gray-400 hover:text-white"
              >
                <X size={14} />
              </button>
            )}
          </div>
          <div className="flex items-center justify-between px-1">
            <h2 className="text-xs font-bold text-gray-300">마커 종류</h2>
            <div className="flex text-xs font-bold text-gray-400">
              <button
                onClick={() => setFilters(Object.fromEntries(Object.keys(categoryInfoMap).map(id => [id, true])))}
                className="min-h-10 px-2 hover:text-white"
              >
                모두 보기
              </button>
              <button onClick={() => setFilters({})} className="min-h-10 px-2 hover:text-white">
                모두 숨기기
              </button>
            </div>
          </div>
          
          {Object.keys(categoryInfoMap)
            .filter(id => {
              const info = categoryInfoMap[id];
              return info.label.toLowerCase().includes(searchTerm.toLowerCase()) || id.toLowerCase().includes(searchTerm.toLowerCase());
            })
            .sort((a, b) => {
              const aRec = allowedCategories.includes(a);
              const bRec = allowedCategories.includes(b);
              if (aRec && !bRec) return -1;
              if (!aRec && bRec) return 1;
              return categoryInfoMap[a].label.localeCompare(categoryInfoMap[b].label);
            })
            .map((id) => {
            const info = categoryInfoMap[id];
            const isActive = effectiveActiveType === id;
            const isFiltered = filters[id];
            const isMapRecommended = allowedCategories.includes(id);
            const count = getCount(id);

            return (
              <div
                key={id}
                className={`group flex items-center gap-2 p-1.5 rounded-xl transition-all border ${
                  isActive 
                    ? "bg-[#F2A900]/10 border-[#F2A900]/30 shadow-[inset_0_1px_1px_rgba(255,255,255,0.05)]" 
                    : "bg-transparent border-transparent hover:bg-white/5"
                }`}
              >
                {/* 가시성 토글 */}
                <button
                  onClick={() => toggleFilter(id)}
                  aria-label={`${info.label} ${isFiltered ? "숨기기" : "표시하기"}`}
                  className={`flex h-11 w-11 items-center justify-center rounded-lg transition-colors ${
                    isFiltered ? "text-[#F2A900] bg-[#F2A900]/10" : "text-gray-600 bg-white/5 hover:text-gray-400"
                  }`}
                  title={isFiltered ? "지도에서 숨기기" : "지도에 표시하기"}
                >
                  {isFiltered ? <Eye size={18} /> : <EyeOff size={18} />}
                </button>

                {/* 카테고리 선택 영역 */}
                <button
                  aria-pressed={isActive}
                  onClick={() => {
                    setActiveType(id);
                    if (!isFiltered) toggleFilter(id); // 선택 시 자동으로 켬
                  }}
                  className="flex flex-1 items-center gap-3 py-1 text-left"
                >
                  <span
                    aria-hidden
                    className="flex h-10 w-10 items-center justify-center rounded-lg text-xl"
                    style={{ 
                      backgroundColor: isFiltered ? `${info.color}20` : "#1f2937", 
                      color: isFiltered ? info.color : "#4b5563" 
                    }}
                  >
                    {info.iconType}
                  </span>
                  <span className="flex flex-col">
                    <span className={`text-sm font-bold ${isActive ? "text-white" : "text-gray-300"}`}>{info.label}</span>
                    <span className="text-xs text-gray-400">{count}개{isMapRecommended ? "" : " · 이 맵 메뉴에 없음"}</span>
                  </span>
                </button>

                {isActive && <span className="pr-2 text-xs font-bold text-[#F2A900]">선택됨</span>}
              </div>
            );
          })}
        </div>

        {/* 사이드바 하단 액션 */}
        <div className="space-y-2 border-t border-white/10 bg-black/20 p-4">
          {tab === "edit" && (
            <div className="flex gap-2">
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={locked}
                className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-white/5 text-xs font-bold text-gray-300 hover:bg-white/10 disabled:opacity-40"
              >
                <FileJson size={14} /> {isImporting ? "불러오는 중" : "파일에서 불러오기"}
              </button>
              <button
                onClick={clearAllVehicles}
                disabled={locked}
                className="flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-bold text-gray-400 hover:bg-red-500/10 hover:text-red-400 disabled:opacity-40"
                title="현재 맵 마커 전체 삭제"
              >
                <Trash2 size={14} /> 전체 삭제
              </button>
            </div>
          )}

          <div className="flex min-h-11 items-center justify-between text-xs">
            <span role="status" className={changeCount ? "font-bold text-[#F2A900]" : "text-gray-400"}>
              {!isLoaded ? "마커를 불러오는 중" : changeCount ? `저장 전 변경: ${changeText}` : `마커 ${totalCount}개 · 바뀐 내용 없음`}
            </span>
            {changeCount > 0 && (
              <button
                onClick={() => setDiscardFor("undo")}
                disabled={locked}
                className="flex min-h-11 items-center gap-1 px-2 font-bold text-gray-300 hover:text-white disabled:opacity-40"
              >
                <Undo2 size={14} /> 되돌리기
              </button>
            )}
          </div>

          <button
            onClick={handleSaveToDB}
            disabled={locked}
            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 text-sm font-black text-black hover:bg-emerald-400 disabled:bg-gray-800 disabled:text-gray-500"
          >
            <Save size={18} /> {isSaving ? "저장하는 중" : "지도에 저장하기"}
          </button>
        </div>
      </aside>

      {/* 메인 맵 영역 */}
      <main className="flex-1 relative w-full h-full">
        <input
          type="file"
          ref={fileInputRef}
          onChange={handleImportJSON}
          accept=".json"
          className="hidden"
        />

        {preview && <div className="absolute top-16 left-1/2 z-[1100] w-[92%] max-w-md -translate-x-1/2 rounded-xl bg-zinc-900 p-3 text-sm text-white shadow-xl">
          <strong>{currentMap?.label} · 미리보기 {preview.markers.length}개</strong>
          <p>{preview.legacy ? "이 파일에는 맵 정보가 없으니 다른 맵의 파일이 아닌지 확인하세요. " : ""}파란 점이 맞는 자리에 있는지 확인하세요. 좌표는 지도 왼쪽 아래가 (0, 0)이고 한 변이 8192입니다.</p>
          <div className="mt-2 flex gap-2">
            <button className="rounded bg-amber-400 p-3 text-black" onClick={applyPreview}>좌표 확인 후 편집에 추가</button>
            <button className="p-3" onClick={() => setPreview(null)}>취소</button>
          </div>
        </div>}
        {/* 모바일 전용 에디터 메뉴 플로팅 버튼 */}
        {isMobile && (
          <button
            onClick={() => setIsSidebarOpen(true)}
            className="absolute left-14 top-3 z-[4000] flex items-center gap-2 px-4 py-2.5 bg-[#F2A900] text-black font-black text-xs rounded-xl shadow-lg active:scale-[0.95] transition-all"
          >
            메뉴{changeCount > 0 && ` · 저장 전 ${changeCount}`}
          </button>
        )}

        {focus && (
          <section aria-label="자동 수집 항목" className="absolute bottom-4 left-1/2 z-[1100] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 rounded-xl bg-zinc-900 p-4 text-white shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xs text-gray-400">{REVIEW_GROUPS[focus.group].label} {focusIndex + 1} / {groupReviews.length}</p>
                <h2 className="text-base font-bold">{categoryInfoMap[focus.type]?.label ?? focus.type}</h2>
                <p className="text-sm text-gray-300">{reviewDetail(focus)}</p>
              </div>
              <button onClick={() => setFocusKey(null)} aria-label="항목 닫기" className="-mr-2 -mt-2 flex h-11 w-11 shrink-0 items-center justify-center text-gray-400 hover:text-white"><X size={18} /></button>
            </div>
            {focus.group === "missing" && !allowedCategories.includes(focus.type) && (
              <p className="mt-1 text-xs text-[#F2A900]">이 맵 메뉴에 없는 종류라 추가해도 이용자 지도에는 나오지 않을 수 있습니다.</p>
            )}
            {focus.nearUnseenM !== undefined && (
              <p className="mt-1 text-xs text-[#F2A900]">{Math.round(focus.nearUnseenM)}m 옆에 탑승 기록이 없는 기존 마커가 있습니다. 같은 차량이면 추가하지 말고 그 마커를 이 위치로 끌어 옮기세요.</p>
            )}
            <div className="mt-3 flex gap-2 text-sm font-bold">
              <button onClick={() => stepReview(-1)} className="min-h-11 rounded-lg bg-white/10 px-4 hover:bg-white/20">이전</button>
              <button onClick={() => stepReview(1)} className="min-h-11 rounded-lg bg-white/10 px-4 hover:bg-white/20">다음</button>
              {focus.group !== "unseen" && (
                <button onClick={approveReview} disabled={locked} className="min-h-11 flex-1 rounded-lg bg-[#F2A900] text-black disabled:opacity-40">
                  {focus.group === "missing" ? "여기에 추가" : "이 위치로 옮기기"}
                </button>
              )}
            </div>
          </section>
        )}

        <MapContainer
          center={initialCenter}
          zoom={initialZoom}
          minZoom={-4}
          maxZoom={5}
          crs={CRS.Simple}
          maxBounds={bounds}
          maxBoundsViscosity={1.0}
          style={{ height: "100%", width: "100%", background: "#0b0f19" }}
        >
          <MapController center={initialCenter} zoom={initialZoom} focus={focus} />

          <TileLayer
             key={activeMapId}
             url={`/tiles/${activeMapId}/{z}/{x}/{y}.jpg`}
             minZoom={-4}
             maxZoom={5}
             maxNativeZoom={0}
             zoomOffset={5}
             bounds={bounds}
             noWrap={true}
          />
          <MapEvents onClick={handleMapClick} />
          {preview?.markers.map((v,i) => <CircleMarker key={i} center={[v.y, v.x]} radius={8} pathOptions={{color:"#22d3ee",fillOpacity:0.7}}>
            <Tooltip>{v.type} · {v.x}, {v.y}</Tooltip>
          </CircleMarker>)}
          {groupReviews.map((item) => (
            <CircleMarker
              key={item.key}
              center={[item.y, item.x]}
              radius={item === focus ? 12 : 6}
              pathOptions={{ color: item === focus ? "#ffffff" : "#22d3ee", fillColor: "#22d3ee", fillOpacity: 0.6, weight: item === focus ? 4 : 2 }}
              eventHandlers={{ click: () => focusReview(item) }}
            >
              <Tooltip>{REVIEW_GROUPS[item.group].label} · {reviewDetail(item)}</Tooltip>
            </CircleMarker>
          ))}
          {visibleVehicles.map((vehicle) => (
            <Marker
              key={vehicle.id}
              position={[vehicle.y, vehicle.x]}
              draggable={!locked}
              icon={icons[vehicle.type] || icons["Esports"]}
              eventHandlers={{
                dragend: (e) => {
                  const marker = e.target;
                  const pos = marker.getLatLng();
                  updateVehiclePos(vehicle.id, pos.lat, pos.lng);
                },
                contextmenu: (e) => {
                  e.originalEvent.preventDefault();
                  e.originalEvent.stopPropagation();
                  removeVehicle(vehicle.id);
                },
                click: (e) => {
                  e.originalEvent.stopPropagation();
                },
              }}
            >
              <Tooltip direction="top" offset={[0, -30]} opacity={1}>
                <div className="bg-[#1a1a1a] text-white p-1 rounded font-bold text-[10px]">
                  {categoryInfoMap[vehicle.type]?.label || vehicle.type}
                </div>
              </Tooltip>
            </Marker>
          ))}

          {pendingVehicles.filter((v) => v.map_name === activeMapId).map((v) => {
            const weight = v.weight || 1;
            const radius = 15 + weight * 4;
            const color = weight >= 5 ? "#ef4444" : "#f59e0b";
            return (
              <CircleMarker
                key={`pending-${v.id}`}
                center={[v.y, v.x]}
                radius={radius}
                color={color}
                fillColor={color}
                fillOpacity={0.4}
                weight={2}
                interactive={false}
              >
                <Tooltip direction="top" opacity={0.9} permanent>
                  <InlineIconLabel icon="eye" iconSize={12}>제보: {v.marker_type}</InlineIconLabel>
                </Tooltip>
              </CircleMarker>
            );
          })}
        </MapContainer>
      </main>

      <style jsx global>{`
        .custom-scrollbar::-webkit-scrollbar {
          width: 4px;
        }
        .custom-scrollbar::-webkit-scrollbar-track {
          background: transparent;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb {
          background: rgba(255, 255, 255, 0.1);
          border-radius: 10px;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover {
          background: rgba(255, 255, 255, 0.2);
        }
        .leaflet-container {
          cursor: crosshair !important;
        }
        .leaflet-tooltip {
          background: #1a1a1a !important;
          border: 1px solid rgba(255,255,255,0.1) !important;
          color: white !important;
          padding: 2px 8px !important;
          border-radius: 4px !important;
          font-weight: bold !important;
          box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06) !important;
        }
        .leaflet-tooltip-top:before {
          border-top-color: #1a1a1a !important;
        }
      `}</style>
      {/* 맵 마커 전체 삭제 확인 모달 */}
      <ConfirmModal
        isOpen={isClearAllModalOpen}
        title="전체 마커 삭제"
        description={`현재 '${currentMap?.label}' 맵의 마커 ${vehicles.filter(v => v.mapId === activeMapId || (!v.mapId && activeMapId === "Erangel")).length}개를 모두 삭제하시겠습니까? (다른 맵의 마커는 유지됩니다)`}
        confirmText="전체 삭제"
        cancelText="취소"
        type="danger"
        onConfirm={executeClearAllVehicles}
        onCancel={() => setIsClearAllModalOpen(false)}
      />

      {/* 맵 변경사항 저장 확인 모달 */}
      <ConfirmModal
        isOpen={isSaveConfirmModalOpen}
        title="변경사항 저장"
        description={changeCount
          ? `'${currentMap?.label}' 맵의 변경(${changeText})을 저장합니다. 이용자 지도에 바로 반영됩니다.`
          : `'${currentMap?.label}' 맵은 바뀐 내용이 없습니다. 다른 편집자의 변경만 다시 불러옵니다.`}
        confirmText="저장"
        cancelText="취소"
        type="warning"
        onConfirm={executeSaveToDB}
        onCancel={() => setIsSaveConfirmModalOpen(false)}
      />

      <ConfirmModal
        isOpen={discardFor !== null}
        title="저장하지 않은 변경이 있습니다"
        description={`'${currentMap?.label}' 맵의 변경(${changeText})을 버리고 ${discardFor === "undo" ? "마지막 저장 상태로 되돌립니다" : "이동합니다"}.`}
        confirmText="변경 버리기"
        cancelText="계속 편집"
        type="warning"
        onConfirm={executeDiscard}
        onCancel={() => setDiscardFor(null)}
      />

    </div>
  );
};

export default MapEditorComponent;
