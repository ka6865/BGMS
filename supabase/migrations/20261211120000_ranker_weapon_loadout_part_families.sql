CREATE OR REPLACE FUNCTION public.get_ranker_weapon_loadout_report(p_patch_version text, p_ranker_limit integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH patch_window AS (
    SELECT p.starts_at,
      least(now(), (SELECT min(n.maintenance_started_at) FROM public.weapon_meta_patches n WHERE n.starts_at > p.starts_at)) AS ends_at
    FROM public.weapon_meta_patches p
    WHERE p.version = p_patch_version
  ), counts AS (
    SELECT v.weapon_name, canonical.parts, sum(v.votes) AS votes
    FROM patch_window p
    JOIN public.ranker_weapon_loadout_matches m ON m.ranker_limit = p_ranker_limit
      AND m.played_at >= p.starts_at AND m.played_at < p.ends_at
    CROSS JOIN LATERAL jsonb_to_recordset(m.votes) AS v(weapon_name text, parts jsonb, votes integer)
    CROSS JOIN LATERAL (
      -- 수집기의 파츠 종류 규칙을 이미 저장된 원본 ID에도 적용한다.
      SELECT to_jsonb(ARRAY(
        SELECT DISTINCT regexp_replace(
          part.id,
          '^(Item_Attach_Weapon_(Magazine_(ExtendedQuickDraw|Extended|QuickDraw)|Muzzle_(Compensator|FlashHider|Suppressor)))_(Large|Medium|Small|SniperRifle)_C$',
          E'\\1_C'
        ) COLLATE "C"
        FROM jsonb_array_elements_text(v.parts) AS part(id)
        ORDER BY 1
      )) AS parts
    ) AS canonical
    GROUP BY v.weapon_name, canonical.parts
  ), ranked AS (
    SELECT *, sum(votes) OVER (PARTITION BY weapon_name) AS sample_count,
      row_number() OVER (PARTITION BY weapon_name ORDER BY votes DESC, parts) AS position
    FROM counts
  ), per_weapon AS (
    SELECT weapon_name, max(sample_count) AS sample_count,
      jsonb_agg(jsonb_build_object('parts', parts, 'votes', votes) ORDER BY position) AS combinations
    FROM ranked
    WHERE position <= 5
    GROUP BY weapon_name
  )
  SELECT coalesce(jsonb_agg(to_jsonb(w) ORDER BY w.sample_count DESC, w.weapon_name), '[]'::jsonb)
  FROM per_weapon w;
$$;
