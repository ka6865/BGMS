import { KOREAN_NAMES_BY_ID, KOREAN_NAMES_BY_TEXT, MAP_REGIONS, REGION_TRANSLATIONS } from "@/lib/gta6/ko";
import stuntJumps from "@/lib/gta6/data/stunt-jumps.json";

export { MAP_REGIONS };

export const CATEGORIES = {
  all: { label: "전체 장소", color: "#efb64b" },
  stunt: { label: "스턴트 점프", color: "#f9a76c" },
  hotel: { label: "호텔", color: "#de9fba" },
  residential: { label: "주거", color: "#bdabdf" },
  retail: { label: "상점", color: "#efb64b" },
  restaurant: { label: "음식점", color: "#ed997e" },
  transportation: { label: "교통", color: "#9cbfe1" },
  natural: { label: "자연", color: "#92c6a5" },
  leisure: { label: "여가", color: "#b6cd8e" },
  landmark: { label: "명소", color: "#e7cf94" },
  government: { label: "공공 기관", color: "#b7c9dc" },
  public: { label: "공공 시설", color: "#b7c9dc" },
  industrial: { label: "산업", color: "#b7bbc7" },
  agriculture: { label: "농업", color: "#b6cd8e" },
  construction: { label: "건설", color: "#ed997e" },
  utilities: { label: "기반 시설", color: "#b7bbc7" },
  office: { label: "업무", color: "#9cbfe1" },
  mixed: { label: "복합 시설", color: "#bdabdf" },
  other: { label: "기타", color: "#b7bbc7" },
  unknown: { label: "미분류 건물", color: "#8b8b94" },
} as const;

export type Category = keyof typeof CATEGORIES;
export const PLACE_TYPES = { safehouse: "은신처", fence: "장물 매입처" } as const;
export type PlaceType = keyof typeof PLACE_TYPES;
export type Landmark = {
  id: string;
  name: string;
  originalName: string;
  address: string;
  displayAddress: string;
  coordinates: [number, number];
  realAddress: string;
  category: Category;
  placeType?: PlaceType;
  unconfirmed: boolean;
  search: string;
};
export type Progress = { version: 1; favorites: string[]; visited: string[] };
export const STORAGE_KEY = "bgms:gta6:progress:v1";
export const TILE_BOUNDS: [[number, number], [number, number]] = [[-25600, 5376], [-5376, 26624]];
export const MAP_BOUNDS: [[number, number], [number, number]] = [TILE_BOUNDS[0], [-5376, 19884]];
const gtadbId = /^L[1-9]\d*$/;
const stuntId = /^stunt-jump-\d{3}$/;
export const isLandmarkId = (id: string) => gtadbId.test(id) || stuntId.test(id);
export const STUNT_SOURCE = "https://github.com/fbritoferreira/gta6/tree/a1eda8d82b21e452be02196f0f26a7b120d72d6d";
export const STUNT_JUMPS: Landmark[] = stuntJumps.map(({ id, name, x, y }) => ({
  id, name, originalName: name, address: "", displayAddress: "", realAddress: "",
  // 원본은 가로 1024 단위·Y 아래 방향, BGMS world는 가로 32768 단위·Y 위 방향이다.
  coordinates: [32 * x - 16384, 16384 - 32 * y],
  category: "stunt",
  unconfirmed: false,
  search: `${id} ${name} 스턴트 점프`.toLocaleLowerCase("ko-KR"),
}));

// 원본에 분류 태그가 없는 장소는 원본의 '#종류' 메모와 이름(게임·현실)에 분명한 단어가 있을 때만 분류한다.
// 오분류가 미분류보다 나쁘므로 '타워·센터·클럽'처럼 뜻이 넓은 단어는 쓰지 않는다.
const HASH_CATEGORIES: Record<string, Category> = {
  hospital: "public", marina: "transportation", hair: "retail", tattoos: "retail", clothes: "retail", supermarket: "retail",
  liquor: "retail", guns: "retail", jewelry: "retail", diamonds: "retail", modshop: "retail", gas: "retail", vendor: "retail",
  fence: "retail", "pay'n'spray": "retail", garage: "retail", food: "restaurant", fastfood: "restaurant", bar: "restaurant",
  bus: "transportation", metro: "transportation", metromover: "transportation", train: "transportation", airport: "transportation",
  police: "government", gym: "leisure", tennis: "leisure", volleyball: "leisure", racetrack: "leisure",
  landmark: "landmark", sculpture: "landmark", curiosity: "landmark", blimp: "landmark",
};
const NAME_RULES: [Category, RegExp][] = [
  ["hotel", /\b(hotel|motel|inn|hostel)\b/i],
  ["restaurant", /\b(restaurant|cafe|café|diner|grill|pizza|pizzeria|burger|tavern|bistro|taco|bbq|bar-b-q|steakhouse|bakery|coffee|foods?)\b/i],
  ["retail", /\b(store|shop|supermarket|mall|pharmacy|liquor|pawn|boutique|salon|barber|tattoo|gas station|dealership|laundromat)\b/i],
  ["transportation", /\b(airport|hangar|terminal|bus station|metro|metromover|marina|ferry|toll plaza)\b/i],
  ["government", /\b(police|sheriff|courthouse|city hall|fire station|fire department|fire chief|prison|jail|bunker)\b/i],
  ["public", /\b(hospital|medical center|clinic|school|college|university|library|church|chapel|cemetery|museum|post office)\b/i],
  ["leisure", /\b(golf|gym|stadium|arena|tennis|racetrack|speedway|theater|theatre|cinema|casino|bowling)\b/i],
  ["landmark", /\b(mural|monument|statue|sculpture|lighthouse|memorial|blimp)\b/i],
  ["industrial", /\b(warehouse|factory|refinery|scrapyard|concrete plant|dry dock)\b/i],
  ["office", /\b(bank|lombank|office)\b/i],
  ["residential", /\b(condominium|condo|apartments?|trailer park)\b/i],
];

export function inferCategory(tags: string[], originalName: string, realAddress: string): Category {
  const tagged = tags.find((tag): tag is Category => tag !== "all" && tag !== "unknown" && tag !== "stunt" && Object.hasOwn(CATEGORIES, tag));
  if (tagged) return tagged;
  for (const tag of tags) {
    const hash = tag.match(/#([^.#]+)$/)?.[1];
    if (hash && Object.hasOwn(HASH_CATEGORIES, hash)) return HASH_CATEGORIES[hash];
  }
  // 현실 주소가 번지로 시작하면 건물 이름이 없는 것이므로 거리 이름을 분류 근거로 쓰지 않는다.
  const realName = /^\d/.test(realAddress) ? "" : realAddress.split(",")[0];
  for (const text of [originalName.startsWith("?") ? "" : originalName, realName]) {
    const rule = text && NAME_RULES.find(([, pattern]) => pattern.test(text));
    if (rule) return rule[0];
  }
  return originalName && !originalName.startsWith("?") ? "other" : "unknown";
}

export function parseLandmarks(input: unknown): Landmark[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("장소 데이터 형식 오류");
  return Object.entries(input).flatMap(([id, row]) => {
    if (!gtadbId.test(id) || !Array.isArray(row) || typeof row[0] !== "string" ||
      !Array.isArray(row[1]) || typeof row[3] !== "string" || !Array.isArray(row[6]) ||
      !row[6].every((tag: unknown) => typeof tag === "string")) throw new Error(`장소 데이터 오류: ${id}`);
    if (row[1].length === 0) return [];
    if (row[1].length !== 2 || !row[1].every((n: unknown) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 16384)) {
      throw new Error(`장소 좌표 오류: ${id}`);
    }
    const tags: string[] = row[6];
    const placeType = tags.includes("#safehouse") ? "safehouse" : tags.includes("#fence") ? "fence" : undefined;
    const originalName = row[0].split(",")[0].trim();
    const category = inferCategory(tags, originalName, row[3]);
    const translatedName = KOREAN_NAMES_BY_ID[id] ?? (Object.hasOwn(KOREAN_NAMES_BY_TEXT, originalName) ? KOREAN_NAMES_BY_TEXT[originalName] : undefined);
    const name = translatedName ??
      (originalName && !originalName.startsWith("?") ? originalName : `이름 미확인 · ${CATEGORIES[category].label}`);
    const addressParts = row[0].split(",").map(part => Object.hasOwn(REGION_TRANSLATIONS, part.trim()) ? REGION_TRANSLATIONS[part.trim()] : part.trim());
    if (translatedName) addressParts[0] = translatedName;
    const displayAddress = addressParts.join(", ");
    return [{ id, name, originalName, address: row[0], displayAddress, coordinates: row[1] as [number, number], realAddress: row[3], category, placeType,
      unconfirmed: tags.includes("unconfirmed"),
      search: [id, name, originalName, row[0], displayAddress, CATEGORIES[category].label, placeType && PLACE_TYPES[placeType]].join(" ").toLocaleLowerCase("ko-KR") }];
  });
}

export function filterLandmarks(places: Landmark[], query: string, category: Category): Landmark[] {
  const words = query.trim().toLocaleLowerCase("ko-KR").split(/\s+/).filter(Boolean);
  return places.filter(place => (category === "all" || place.category === category) && words.every(word => place.search.includes(word)));
}

export function mapToWorld(lat: number, lng: number): [number, number] {
  return [lng - 16384, lat + 16384];
}

// 원본 z=5의 픽셀 좌표를 CRS.Simple의 북쪽 양수 좌표와 맞춘다.
export function worldToMap([x, y]: [number, number]): [number, number] {
  return [y - 16384, x + 16384];
}

// 경계에 걸친 타일도 잘라내야 축소·이동 중 원본 설명판이 다시 나타나지 않는다.
export function tileCropRight(column: number, zoom: number): number {
  return Math.max(0, Math.min(256, (column + 1) * 256 - MAP_BOUNDS[1][1] * 2 ** zoom));
}

export function parseProgress(raw: string | null): Progress {
  const empty: Progress = { version: 1, favorites: [], visited: [] };
  if (!raw) return empty;
  try {
    const value = JSON.parse(raw);
    if (!value || value.version !== 1) return empty;
    const ids = (input: unknown) => Array.isArray(input)
      ? [...new Set(input.filter((id): id is string => typeof id === "string" && isLandmarkId(id)))] : [];
    return { version: 1, favorites: ids(value.favorites), visited: ids(value.visited) };
  } catch { return empty; }
}
