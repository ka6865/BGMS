import { auditMaps, imageMeters, worldMeters, validPoint, type AuditMap } from "./coordinateAudit";
import { tileVersions } from "../markerCoordinates";
import { stats } from "./distanceAudit";

type Anchor = {
  id: string; evidence: string; role: "fit" | "check"; x: number; y: number;
  tileX: number; tileY: number; uncertaintyM: number;
};

const regions = ["중앙", "북서", "북동", "남서", "남동"] as const;

// 월드 좌표와 타일 좌표는 다른 자료에서 각각 판독해야 한다.
export function checkAnchors(input: unknown) {
  const doc = input as { map: AuditMap; gameVersion: string; tileVersion: string; points: Anchor[] };
  const label = (v: unknown) => typeof v === "string" && v.trim().length > 0 && v.length <= 160;
  if (!auditMaps.includes(doc?.map) || !label(doc.gameVersion) || !label(doc.tileVersion)
      || !Array.isArray(doc.points) || !doc.points.length || doc.points.length > 5000) {
    throw new Error("전장·게임 버전·타일 버전과 기준점 1~5,000개를 확인하세요.");
  }
  const { map, points, gameVersion, tileVersion } = doc;
  const side = worldMeters(map), scale = imageMeters(map);
  const seen = new Set<string>();
  for (const p of points) {
    if (!p || !label(p.id) || !label(p.evidence) || !["fit","check"].includes(p.role) ||
        !validPoint(p, side) || !validPoint({ x: p.tileX, y: p.tileY }, 8192) ||
        !Number.isFinite(p.uncertaintyM) || p.uncertaintyM <= 0) throw new Error("기준점의 좌표·출처·역할·판독 오차를 확인하세요.");
    for (const key of ["id/" + p.id.trim(), "world/" + p.x + "/" + p.y, "tile/" + p.tileX + "/" + p.tileY]) {
      if (seen.has(key)) throw new Error("한 지점을 보정과 검증에 중복 사용할 수 없습니다.");
      seen.add(key);
    }
  }
  const region = (p: Anchor) => {
    const x = p.x / side - 0.5, y = p.y / side - 0.5;
    if (Math.max(Math.abs(x), Math.abs(y)) <= 0.15) return "중앙";
    if (Math.min(Math.abs(x), Math.abs(y)) < 0.15) return "기타";
    return regions[1 + Number(x > 0) + 2 * Number(y > 0)];
  };
  const fit = points.filter(p => p.role === "fit");
  const check = points.filter(p => p.role === "check");
  for (const a of fit) {
    for (const b of check) {
      const limit = a.uncertaintyM + b.uncertaintyM;
      if ((a.x-b.x)**2 + (a.y-b.y)**2 <= limit**2 ||
          ((a.tileX-b.tileX)**2 + (a.tileY-b.tileY)**2) * scale**2 <= limit**2) {
        throw new Error(`보정점 ${a.id}와 검증점 ${b.id}의 판독 오차 범위가 겹칩니다.`);
      }
    }
  }
  const coverage = regions.map(name => ({ name, fit: fit.filter(p => region(p) === name).length,
    check: check.filter(p => region(p) === name).length }));
  const complete = coverage.every(r => r.fit >= 2 && r.check >= 2);
  // 등방 축척과 평행 이동만 추정한다. 검증점은 계수 계산에 넣지 않는다.
  const mean = (key: "x" | "y" | "tileX" | "tileY") => fit.reduce((n,p) => n + p[key], 0) / fit.length;
  const x = mean("x"), y = mean("y"), tx = mean("tileX"), ty = mean("tileY");
  const numerator = fit.reduce((n,p) => n + (p.tileX-tx)*(p.x-x) + (p.tileY-ty)*(p.y-y), 0);
  const denominator = fit.reduce((n,p) => n + (p.tileX-tx)**2 + (p.tileY-ty)**2, 0);
  const factor = numerator / denominator;
  const candidate = complete && factor > 0 && Number.isFinite(factor)
    ? { scale: factor, ox: x - factor*tx, oy: y - factor*ty } : null;
  const residual = (p: Anchor, model: { scale: number; ox: number; oy: number }) => {
    const dx = p.tileX * model.scale + model.ox - p.x, dy = p.tileY * model.scale + model.oy - p.y;
    return { dx, dy, error: Math.hypot(dx,dy) };
  };
  const results = check.map(p => ({
    id: p.id, region: region(p), uncertaintyM: p.uncertaintyM,
    current: residual(p, { scale, ox: 0, oy: 0 }), next: candidate && residual(p,candidate),
  }));
  const current = stats(results.map(p => p.current.error));
  const next = candidate ? stats(results.map(p => p.next!.error)) : null;
  const threshold = stats(results.map(p => p.uncertaintyM))?.max;
  const improves = !!(current && next && threshold && current.p95 - next.p95 > threshold
    && next.median <= current.median && results.every(p => p.next!.error <= p.current.error + p.uncertaintyM));
  const currentTile = tileVersions[map];
  return { map, gameVersion, tileVersion, currentTile, tileMatches: tileVersion === currentTile, coverage, complete, results, current, next, candidate, improves };
}
