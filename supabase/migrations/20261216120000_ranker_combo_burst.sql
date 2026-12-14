-- 첫 1초 피해를 명중률 조합과 같은 기준(총구+손잡이, 총구+손잡이+개머리판, 전체 파츠)으로 묶은 조합·거리 구간별 합계도 저장하고 보고서에 넣는다.
-- 기존 행은 null로 두고 조합 집계에서 제외한다. 파츠별 집계와 응답의 나머지 형태는 그대로다.
ALTER TABLE public.ranker_weapon_loadout_matches
  ADD COLUMN combo_burst jsonb CHECK (combo_burst IS NULL OR jsonb_typeof(combo_burst) = 'array');

CREATE OR REPLACE FUNCTION public.get_ranker_part_burst_report(p_patch_version text, p_ranker_limit integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH patch_window AS (
    SELECT p.starts_at,
      least(now(), (SELECT min(n.maintenance_started_at) FROM public.weapon_meta_patches n WHERE n.starts_at > p.starts_at)) AS ends_at
    FROM public.weapon_meta_patches p
    WHERE p.version = p_patch_version
  ), sample AS (
    SELECT m.match_id, m.part_burst, m.combo_burst
    FROM patch_window p
    JOIN public.ranker_weapon_loadout_matches m ON m.ranker_limit = p_ranker_limit
      AND m.played_at >= p.starts_at AND m.played_at < p.ends_at AND m.part_burst IS NOT NULL
  ), observed AS (
    SELECT s.match_id, b.weapon_name, b.slot, b.part, b.band, b.engagements, b.damage, b.knocks, b.players
    FROM sample s
    CROSS JOIN LATERAL jsonb_to_recordset(s.part_burst)
      AS b(weapon_name text, slot text, part text, band text, engagements integer, damage numeric, knocks integer, players integer)
    WHERE b.weapon_name IS NOT NULL AND b.slot IS NOT NULL AND b.band IN ('near', 'far') AND b.engagements > 0
      AND b.damage >= 0 AND b.knocks BETWEEN 0 AND b.engagements AND b.players > 0
  ), parts AS (
    SELECT weapon_name, slot, part, band, sum(engagements) AS engagements, sum(damage) AS damage, sum(knocks) AS knocks, sum(players) AS players
    FROM observed
    GROUP BY weapon_name, slot, part, band
  ), combos AS (
    SELECT c.weapon_name, c.basis, c.parts, c.band, sum(c.engagements) AS engagements, sum(c.damage) AS damage, sum(c.knocks) AS knocks, sum(c.players) AS players
    FROM sample s
    CROSS JOIN LATERAL jsonb_to_recordset(coalesce(s.combo_burst, '[]'::jsonb))
      AS c(weapon_name text, basis text, parts jsonb, band text, engagements integer, damage numeric, knocks integer, players integer)
    WHERE c.weapon_name IS NOT NULL AND c.basis IS NOT NULL AND jsonb_typeof(c.parts) = 'array' AND c.band IN ('near', 'far')
      AND c.engagements > 0 AND c.damage >= 0 AND c.knocks BETWEEN 0 AND c.engagements AND c.players > 0
    GROUP BY c.weapon_name, c.basis, c.parts, c.band
  ), per_weapon AS (
    SELECT p.weapon_name,
      (SELECT count(DISTINCT o.match_id) FROM observed o WHERE o.weapon_name = p.weapon_name) AS matches,
      -- 교전 1건은 슬롯마다 한 행씩 기록되므로 총구 슬롯 합계가 무기 전체 교전 수다.
      sum(p.engagements) FILTER (WHERE p.slot = 'Muzzle') AS engagements,
      jsonb_agg(jsonb_build_object('slot', p.slot, 'part', p.part, 'band', p.band, 'engagements', p.engagements,
        'damage', p.damage, 'knocks', p.knocks, 'players', p.players)
        ORDER BY p.slot, p.band, p.engagements DESC, p.part NULLS FIRST) AS parts,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('basis', c.basis, 'parts', c.parts, 'band', c.band, 'engagements', c.engagements,
        'damage', c.damage, 'knocks', c.knocks, 'players', c.players)
        ORDER BY c.basis, c.band, c.engagements DESC, c.parts), '[]'::jsonb) FROM combos c WHERE c.weapon_name = p.weapon_name) AS combinations
    FROM parts p
    GROUP BY p.weapon_name
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('weapon_name', weapon_name, 'matches', matches, 'parts', parts, 'combinations', combinations)
    ORDER BY engagements DESC NULLS LAST, weapon_name), '[]'::jsonb)
  FROM per_weapon;
$$;

REVOKE ALL ON FUNCTION public.get_ranker_part_burst_report(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_ranker_part_burst_report(text, integer) TO service_role;
