-- 랭커 파츠 조합과 같은 표본에서 무기·슬롯·파츠·거리 구간별 첫 1초 피해 교전 합계를 저장한다. 기존 행은 null로 두고 집계에서 제외한다.
-- engagements는 선제 사격 교전 수, damage는 첫 1초 피해 합계, knocks는 10초 안에 본인이 기절시킨 교전 수, players는 경기 안 고유 선수 수다.
ALTER TABLE public.ranker_weapon_loadout_matches
  ADD COLUMN part_burst jsonb CHECK (part_burst IS NULL OR jsonb_typeof(part_burst) = 'array');

CREATE FUNCTION public.get_ranker_part_burst_report(p_patch_version text, p_ranker_limit integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH patch_window AS (
    SELECT p.starts_at,
      least(now(), (SELECT min(n.maintenance_started_at) FROM public.weapon_meta_patches n WHERE n.starts_at > p.starts_at)) AS ends_at
    FROM public.weapon_meta_patches p
    WHERE p.version = p_patch_version
  ), observed AS (
    SELECT m.match_id, b.weapon_name, b.slot, b.part, b.band, b.engagements, b.damage, b.knocks, b.players
    FROM patch_window p
    JOIN public.ranker_weapon_loadout_matches m ON m.ranker_limit = p_ranker_limit
      AND m.played_at >= p.starts_at AND m.played_at < p.ends_at AND m.part_burst IS NOT NULL
    CROSS JOIN LATERAL jsonb_to_recordset(m.part_burst)
      AS b(weapon_name text, slot text, part text, band text, engagements integer, damage numeric, knocks integer, players integer)
    WHERE b.weapon_name IS NOT NULL AND b.slot IS NOT NULL AND b.band IN ('near', 'far') AND b.engagements > 0
      AND b.damage >= 0 AND b.knocks BETWEEN 0 AND b.engagements AND b.players > 0
  ), parts AS (
    SELECT weapon_name, slot, part, band, sum(engagements) AS engagements, sum(damage) AS damage, sum(knocks) AS knocks, sum(players) AS players
    FROM observed
    GROUP BY weapon_name, slot, part, band
  ), per_weapon AS (
    SELECT p.weapon_name,
      (SELECT count(DISTINCT o.match_id) FROM observed o WHERE o.weapon_name = p.weapon_name) AS matches,
      -- 교전 1건은 슬롯마다 한 행씩 기록되므로 총구 슬롯 합계가 무기 전체 교전 수다.
      sum(p.engagements) FILTER (WHERE p.slot = 'Muzzle') AS engagements,
      jsonb_agg(jsonb_build_object('slot', p.slot, 'part', p.part, 'band', p.band, 'engagements', p.engagements,
        'damage', p.damage, 'knocks', p.knocks, 'players', p.players)
        ORDER BY p.slot, p.band, p.engagements DESC, p.part NULLS FIRST) AS parts
    FROM parts p
    GROUP BY p.weapon_name
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('weapon_name', weapon_name, 'matches', matches, 'parts', parts)
    ORDER BY engagements DESC NULLS LAST, weapon_name), '[]'::jsonb)
  FROM per_weapon;
$$;

REVOKE ALL ON FUNCTION public.get_ranker_part_burst_report(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_ranker_part_burst_report(text, integer) TO service_role;
