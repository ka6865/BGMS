-- 무기마다 전체 관측 행을 다시 훑던 하위 조회를 무기별 1회 집계로 바꿔 시간 초과를 막는다. 응답 형태와 값은 그대로다.
CREATE OR REPLACE FUNCTION public.get_ranker_part_accuracy_report(p_patch_version text, p_ranker_limit integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH patch_window AS (
    SELECT p.starts_at,
      least(now(), (SELECT min(n.maintenance_started_at) FROM public.weapon_meta_patches n WHERE n.starts_at > p.starts_at)) AS ends_at
    FROM public.weapon_meta_patches p
    WHERE p.version = p_patch_version
  ), sample AS (
    SELECT m.match_id, m.part_accuracy, m.combo_accuracy
    FROM patch_window p
    JOIN public.ranker_weapon_loadout_matches m ON m.ranker_limit = p_ranker_limit
      AND m.played_at >= p.starts_at AND m.played_at < p.ends_at AND m.part_accuracy IS NOT NULL
  ), observed AS (
    SELECT s.match_id, a.weapon_name, a.slot, a.part, a.shots, a.hits, a.players
    FROM sample s
    CROSS JOIN LATERAL jsonb_to_recordset(s.part_accuracy) AS a(weapon_name text, slot text, part text, shots integer, hits integer, players integer)
    WHERE a.weapon_name IS NOT NULL AND a.slot IS NOT NULL AND a.shots > 0 AND a.hits BETWEEN 0 AND a.shots AND a.players > 0
  ), parts AS (
    SELECT weapon_name, slot, part, sum(shots) AS shots, sum(hits) AS hits, sum(players) AS players
    FROM observed
    GROUP BY weapon_name, slot, part
  ), combos AS (
    SELECT c.weapon_name, c.basis, c.parts, sum(c.shots) AS shots, sum(c.hits) AS hits, sum(c.players) AS players
    FROM sample s
    CROSS JOIN LATERAL jsonb_to_recordset(coalesce(s.combo_accuracy, '[]'::jsonb)) AS c(weapon_name text, basis text, parts jsonb, shots integer, hits integer, players integer)
    WHERE c.weapon_name IS NOT NULL AND c.basis IS NOT NULL AND jsonb_typeof(c.parts) = 'array' AND c.shots > 0 AND c.hits BETWEEN 0 AND c.shots AND c.players > 0
    GROUP BY c.weapon_name, c.basis, c.parts
  ), match_counts AS (
    SELECT weapon_name, count(DISTINCT match_id) AS matches
    FROM observed
    GROUP BY weapon_name
  ), part_reports AS (
    -- 사격 1발은 슬롯마다 한 행씩 기록되므로 총구 슬롯 합계가 총 발사·명중 수다.
    SELECT weapon_name,
      sum(shots) FILTER (WHERE slot = 'Muzzle') AS shots,
      sum(hits) FILTER (WHERE slot = 'Muzzle') AS hits,
      jsonb_agg(jsonb_build_object('slot', slot, 'part', part, 'shots', shots, 'hits', hits, 'players', players)
        ORDER BY slot, shots DESC, part NULLS FIRST) AS parts
    FROM parts
    GROUP BY weapon_name
  ), combo_reports AS (
    SELECT weapon_name,
      jsonb_agg(jsonb_build_object('basis', basis, 'parts', parts, 'shots', shots, 'hits', hits, 'players', players)
        ORDER BY basis, shots DESC, parts) AS combinations
    FROM combos
    GROUP BY weapon_name
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('weapon_name', p.weapon_name, 'matches', m.matches, 'shots', coalesce(p.shots, 0),
      'hits', coalesce(p.hits, 0), 'parts', p.parts, 'combinations', coalesce(c.combinations, '[]'::jsonb))
    ORDER BY p.shots DESC NULLS LAST, p.weapon_name), '[]'::jsonb)
  FROM part_reports p
  JOIN match_counts m USING (weapon_name)
  LEFT JOIN combo_reports c USING (weapon_name);
$$;

REVOKE ALL ON FUNCTION public.get_ranker_part_accuracy_report(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_ranker_part_accuracy_report(text, integer) TO service_role;
