/** PUBG 텔레메트리 character.zone 지역 ID를 해설에 쓰는 한글 지명으로 바꾸고, 좌표로 가까운 지명을 찾는다. */
const PLACE_NAMES: Record<string, string> = {
  // 에란겔
  pochinki: "포친키", sosnovkamilitarybase: "소스노브카 군사기지", militarybase: "군사기지", yasnayapolyana: "야스나야 폴랴나",
  georgopol: "게오르고폴", rozhok: "로족", mylta: "밀타", myltapower: "밀타 파워", quarry: "채석장", farm: "농장",
  ferrypier: "페리 선착장", gatka: "가트카", school: "학교", primorsk: "프리모르스크", novorepnoye: "노보레프노예",
  lipovka: "리포브카", zharki: "자르키", severny: "세베르니", stalber: "스탈버", kameshki: "카메시키",
  hospital: "병원", prison: "감옥", mansion: "저택", ruins: "유적", shelter: "대피소", shootingrange: "사격장",
  // 미라마
  losleones: "로스 레오네스", sanmartin: "산 마르틴", elpozo: "엘 포조", elazahar: "엘 아자하르", chumacera: "추마세라",
  brickyard: "벽돌 공장", haciendadelpatron: "아시엔다 델 파트론", montenuevo: "몬테 누에보", oasis: "오아시스",
  truckstop: "트럭 휴게소", gdtruckstop: "트럭 휴게소", manisgenerales: "미나스 헤네랄레스", lacobreria: "라 코브레리아",
  cruzdelvalle: "크루즈 델 바예", pecado: "페카도", impala: "임팔라", valledelmar: "바예 델 마르",
  puertoparaiso: "푸에르토 파라이소", campomilitar: "캄포 밀리타르", stadium: "경기장", alcantara: "알칸타라",
  cantera: "칸테라", craterfields: "크레이터 필드", graveyard: "묘지", partona: "파르토나", powergrid: "발전소",
  tierrabronca: "티에라 브롱카", watertreatment: "정수장",
  // 론도
  danching: "단칭", hungshan: "훙산", jadenacity: "제이드나 시티", jaotin: "자오틴", lohuaxing: "로화싱",
  longho: "롱호", meyran: "메이란", nanchuan: "난촨", neoxfactory: "네오엑스 공장", testtrack: "테스트 트랙", yulin: "위린",
  beili: "베이리", fongtun: "펑툰", kunxia: "쿤샤", lanpo: "란포", muhopan: "무호판", raian: "라이안",
  tinlonggarden: "틴롱 가든", tuling: "투링", yungu: "윈구",
  // 태이고
  hapo: "하포", hosan: "호산", terminal: "터미널", palace: "궁전", boatyard: "조선소", buksansa: "북산사",
  haemoosa: "해무사", hosanprison: "호산 교도소", kangneung: "강릉", ohhyang: "오향",
  // 사녹
  banana_01: "바나나 농장", banana_02: "바나나 농장", bootcamp: "부트캠프", campalpha: "캠프 알파",
  cave: "동굴", docks: "부두", paradiseresort: "파라다이스 리조트",
  // 비켄디
  castle: "캐슬", dinoland: "다이노랜드", observatory: "관측소", trainstation: "기차역", winery: "와이너리",
  // 데스턴
  arena: "페인트볼 경기장", concert: "야외 콘서트장", hydroelectricdam: "수력 발전 댐",
  lodge: "별장", ripton: "립톤", swamp: "늪지대",
  // 아래 세 맵 이름은 공식 표기 확인 전 음역이다. 게임 내 표기와 다르면 고친다.
  bantai: "반 타이", campbravo: "캠프 브라보", campcharlie: "캠프 찰리", hatinh: "하 띤", kampong: "캄퐁",
  khao: "카오", lawaki: "라카위", mongnai: "몽 나이", nakham: "나 캄", painan: "파이 난", sahmee: "사 미",
  tambang: "탐방", tatmok: "탓 목",
  coalmine: "탄광", dekamesto: "데카메스토", kranik: "크라닉", laveni: "라베니", lumberyard: "제재소",
  naros: "나로스", naznova: "나즈노바", pavilka: "파빌카", trika: "트리카",
  assembly: "조립 공장", barclift: "바클리프", buxley: "벅슬리", cavala: "카발라", constructionsite: "공사장",
  elkoro: "엘 코로", holstonmeadows: "홀스턴 메도우", lipton: "리프턴", losacros: "로스 아크로스",
  sancarna: "산 카르나", tenforts: "텐 포츠", turrita: "투리타", windfarm: "풍력 발전소",
};

/**
 * 맵별 지역 중심 좌표와 반경(m) [x, y, r]. 기존 4개 맵의 값은 2026-10-28~11-09 랭커 경기 텔레메트리 16건에서
 * zone이 하나만 붙은 위치 기록의 중앙값과 90% 거리로 만들었다. 반경 1km가 넘게 퍼진 지역은 뺐다.
 * 사녹·비켄디·데스턴 표본과 재계산 방법은 docs/plans/2026-12-04-hotdrop-landing-stats.md의 11절 참고.
 */
const PLACE_CENTERS: Record<string, Record<string, [number, number, number]>> = {
  "에란겔": { boatyard: [3492, 3191, 140], farm: [5399, 4571, 151], ferrypier: [2798, 5731, 276], gatka: [2180, 3958, 87], georgopol: [1722, 2759, 698], kameshki: [6666, 1004, 184], lipovka: [7080, 3338, 173], mansion: [6244, 3035, 74], mylta: [6026, 4812, 209], myltapower: [6880, 4339, 402], novorepnoye: [6160, 6099, 196], pochinki: [3636, 4069, 172], primorsk: [1701, 6139, 254], prison: [6175, 3789, 144], quarry: [1622, 5299, 195], rozhok: [4054, 2914, 278], ruins: [3119, 3271, 229], school: [4368, 3317, 229], severny: [3867, 1222, 140], shelter: [5621, 3824, 114], shootingrange: [3376, 1662, 144], sosnovkamilitarybase: [4506, 6408, 507], stalber: [5810, 1308, 121], yasnayapolyana: [5434, 2367, 342], zharki: [1127, 1354, 176] },
  "미라마": { alcantara: [912, 2211, 140], brickyard: [1911, 4618, 118], campomilitar: [5735, 732, 322], cantera: [5066, 4274, 124], chumacera: [2665, 5277, 180], craterfields: [2090, 2015, 182], cruzdelvalle: [5497, 1559, 172], elazahar: [6367, 2585, 162], elpozo: [1619, 2826, 433], graveyard: [4466, 3652, 108], haciendadelpatron: [4371, 2803, 72], impala: [6375, 4707, 125], lacobreria: [2513, 1313, 243], losleones: [4823, 5351, 170], manisgenerales: [5036, 3648, 319], montenuevo: [1820, 4219, 249], oasis: [3683, 621, 195], partona: [3468, 7552, 163], pecado: [3693, 4391, 175], powergrid: [3252, 3505, 126], prison: [1243, 6999, 119], puertoparaiso: [6290, 6216, 227], sanmartin: [3713, 2967, 276], tierrabronca: [6566, 1170, 184], truckstop: [6176, 3082, 212], valledelmar: [1501, 5957, 414], watertreatment: [4304, 1910, 225] },
  "론도": { beili: [1081, 1767, 155], danching: [4919, 5182, 120], fongtun: [931, 5106, 192], hungshan: [3672, 6376, 112], jadenacity: [6902, 5842, 536], jaotin: [1718, 3429, 319], kunxia: [5328, 1086, 104], lanpo: [1368, 5889, 94], lohuaxing: [5924, 3093, 138], meyran: [6418, 3488, 160], muhopan: [5991, 1596, 159], nanchuan: [2466, 841, 256], neoxfactory: [4880, 3722, 134], raian: [3897, 907, 94], stadium: [2800, 2462, 292], testtrack: [4609, 3542, 322], tinlonggarden: [4896, 7169, 173], tuling: [5597, 5755, 168], yulin: [3040, 4455, 187], yungu: [6351, 4477, 53] },
  "태이고": { buksansa: [5126, 5141, 169], haemoosa: [1036, 2491, 108], hapo: [722, 4418, 118], hosan: [3389, 5028, 205], hosanprison: [1876, 5861, 78], hospital: [5680, 6749, 194], kangneung: [6394, 4454, 177], ohhyang: [5590, 6006, 234], palace: [2963, 3675, 127], school: [3171, 6365, 141], terminal: [4725, 3622, 203] },
  "사녹": {
    banana_01: [2181, 1950, 86], banana_02: [1787, 3658, 374], bantai: [2443, 3725, 89], bootcamp: [1950, 1946, 175],
    campalpha: [802, 1670, 95], campbravo: [3432, 1551, 79], campcharlie: [2377, 3453, 62], cave: [2638, 3035, 97],
    docks: [3305, 3458, 88], hatinh: [1298, 1141, 123], kampong: [3424, 2855, 89], khao: [2319, 736, 86],
    lawaki: [3473, 2227, 82], mongnai: [3114, 749, 191], nakham: [1136, 3298, 118], painan: [1890, 2738, 95],
    paradiseresort: [2522, 1382, 103], quarry: [2663, 2497, 293], ruins: [1218, 2585, 106], sahmee: [1481, 3571, 89],
    tambang: [790, 2884, 87], tatmok: [2217, 937, 115],
  },
  "비켄디": {
    castle: [5379, 5165, 102], dekamesto: [3856, 5414, 225], dinoland: [1886, 3356, 191], laveni: [5337, 2596, 239],
    lumberyard: [2654, 4388, 189], naros: [3471, 2813, 177], naznova: [941, 4969, 147], observatory: [3807, 1371, 128],
    pavilka: [1982, 6313, 137], trainstation: [4974, 3982, 140], trika: [6952, 4655, 200], winery: [3198, 6630, 163],
  },
  "데스턴": {
    arena: [4661, 4081, 238], assembly: [6642, 1948, 242], barclift: [1625, 3374, 305], buxley: [4768, 2816, 486],
    cavala: [1695, 4641, 381], concert: [5144, 1919, 222], constructionsite: [3095, 2616, 232], elkoro: [1172, 6182, 656],
    holstonmeadows: [5900, 6109, 430], hydroelectricdam: [2371, 4713, 217], lipton: [6740, 5263, 892], lodge: [3835, 4622, 200],
    losacros: [1832, 2096, 600], ripton: [5302, 4276, 896], sancarna: [3661, 5728, 342], swamp: [3466, 1482, 696],
    tenforts: [2612, 724, 451], turrita: [3147, 3691, 425], windfarm: [7468, 4008, 68],
  },
};
/** 지역 반경 밖이어도 이 거리 안이면 "인근"으로 부른다. 그보다 멀면 지명 없는 들판으로 본다. */
const NEARBY_METERS = 500;

/** "truckstop, GDTruckStop"처럼 겹친 지역은 첫 지명 하나만 쓴다. 사전에 없는 ID는 원문을 그대로 둔다. */
export function dailyPlaceLabel(raw: string | null | undefined): string | null {
  const first = (raw ?? "").split(",").map((part) => part.trim()).find(Boolean);
  if (!first) return null;
  const id = first.toLowerCase();
  return Object.hasOwn(PLACE_NAMES, id) ? PLACE_NAMES[id] : first;
}

function nearestPlace(mapName: string, point: { x: number; y: number } | null | undefined) {
  const centers = PLACE_CENTERS[mapName];
  if (!centers || !point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  return Object.entries(centers).map(([id, [x, y, radius]]) => ({ id, gap: Math.hypot(point.x - x, point.y - y) - radius }))
    .sort((a, b) => a.gap - b.gap)[0];
}

/** 반경 안에 있는 좌표의 지역 ID를 반환한다. */
export function dailyPlaceIdAt(mapName: string, point: { x: number; y: number }): string | null {
  const nearest = nearestPlace(mapName, point);
  return nearest && nearest.gap <= 0 ? nearest.id : null;
}

/** 미터 좌표에서 가장 가까운 지역명을 찾는다. 지역 안이면 지명, 가까우면 "지명 인근", 멀면 null. */
export function dailyNearbyPlace(mapName: string, point: { x: number; y: number } | null | undefined): string | null {
  const nearest = nearestPlace(mapName, point);
  if (!nearest || nearest.gap > NEARBY_METERS) return null;
  const label = dailyPlaceLabel(nearest.id) ?? nearest.id;
  return label + (nearest.gap > 0 ? " 인근" : "");
}
