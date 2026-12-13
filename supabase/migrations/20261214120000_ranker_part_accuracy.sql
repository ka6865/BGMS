-- 랭커 파츠 조합과 같은 표본에서 무기·슬롯·파츠별, 무기·조합 기준·조합별 발사/명중 수를 함께 저장한다. 기존 행은 null로 두고 집계에서 제외한다.
-- players는 경기 안 고유 선수 수이며, 합계는 선수·경기 단위다(같은 선수가 여러 경기에 나오면 경기마다 센다).
ALTER TABLE public.ranker_weapon_loadout_matches
  ADD COLUMN part_accuracy jsonb CHECK (part_accuracy IS NULL OR jsonb_typeof(part_accuracy) = 'array'),
  ADD COLUMN combo_accuracy jsonb CHECK (combo_accuracy IS NULL OR jsonb_typeof(combo_accuracy) = 'array');

CREATE FUNCTION public.get_ranker_part_accuracy_report(p_patch_version text, p_ranker_limit integer)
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
  ), per_weapon AS (
    SELECT p.weapon_name,
      (SELECT count(DISTINCT o.match_id) FROM observed o WHERE o.weapon_name = p.weapon_name) AS matches,
      -- 사격 1발은 슬롯마다 한 행씩 기록되므로 총구 슬롯 합계가 총 발사·명중 수다.
      sum(p.shots) FILTER (WHERE p.slot = 'Muzzle') AS shots,
      sum(p.hits) FILTER (WHERE p.slot = 'Muzzle') AS hits,
      jsonb_agg(jsonb_build_object('slot', p.slot, 'part', p.part, 'shots', p.shots, 'hits', p.hits, 'players', p.players)
        ORDER BY p.slot, p.shots DESC, p.part NULLS FIRST) AS parts,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('basis', c.basis, 'parts', c.parts, 'shots', c.shots, 'hits', c.hits, 'players', c.players)
        ORDER BY c.basis, c.shots DESC, c.parts), '[]'::jsonb) FROM combos c WHERE c.weapon_name = p.weapon_name) AS combinations
    FROM parts p
    GROUP BY p.weapon_name
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('weapon_name', weapon_name, 'matches', matches, 'shots', coalesce(shots, 0),
      'hits', coalesce(hits, 0), 'parts', parts, 'combinations', combinations)
    ORDER BY shots DESC NULLS LAST, weapon_name), '[]'::jsonb)
  FROM per_weapon;
$$;

REVOKE ALL ON FUNCTION public.get_ranker_part_accuracy_report(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_ranker_part_accuracy_report(text, integer) TO service_role;
