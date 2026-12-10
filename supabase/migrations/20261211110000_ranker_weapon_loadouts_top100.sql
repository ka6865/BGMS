ALTER TABLE public.ranker_weapon_loadout_matches
  ADD COLUMN ranker_limit smallint NOT NULL DEFAULT 20 CHECK (ranker_limit IN (20, 100)),
  DROP CONSTRAINT ranker_weapon_loadout_matches_pkey,
  ADD PRIMARY KEY (match_id, ranker_limit);

CREATE INDEX ranker_weapon_loadout_matches_limit_played_at_idx
  ON public.ranker_weapon_loadout_matches (ranker_limit, played_at);

CREATE FUNCTION public.get_ranker_weapon_loadout_report(p_patch_version text, p_ranker_limit integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH patch_window AS (
    SELECT p.starts_at,
      least(now(), (SELECT min(n.maintenance_started_at) FROM public.weapon_meta_patches n WHERE n.starts_at > p.starts_at)) AS ends_at
    FROM public.weapon_meta_patches p
    WHERE p.version = p_patch_version
  ), counts AS (
    SELECT v.weapon_name, v.parts, sum(v.votes) AS votes
    FROM patch_window p
    JOIN public.ranker_weapon_loadout_matches m ON m.ranker_limit = p_ranker_limit
      AND m.played_at >= p.starts_at AND m.played_at < p.ends_at
    CROSS JOIN LATERAL jsonb_to_recordset(m.votes) AS v(weapon_name text, parts jsonb, votes integer)
    GROUP BY v.weapon_name, v.parts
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

REVOKE ALL ON FUNCTION public.get_ranker_weapon_loadout_report(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_ranker_weapon_loadout_report(text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.get_ranker_weapon_loadout_report(p_patch_version text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT public.get_ranker_weapon_loadout_report(p_patch_version, 20);
$$;
