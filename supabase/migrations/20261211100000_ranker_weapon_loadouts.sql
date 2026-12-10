CREATE TABLE public.ranker_weapon_loadout_matches (
  match_id text PRIMARY KEY,
  played_at timestamptz NOT NULL,
  leaderboard_season text NOT NULL,
  leaderboard_observed_at timestamptz NOT NULL,
  votes jsonb NOT NULL CHECK (jsonb_typeof(votes) = 'array')
);
CREATE INDEX ranker_weapon_loadout_matches_played_at_idx ON public.ranker_weapon_loadout_matches (played_at);
ALTER TABLE public.ranker_weapon_loadout_matches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ranker_weapon_loadout_matches FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.ranker_weapon_loadout_matches TO service_role;

CREATE FUNCTION public.get_ranker_weapon_loadout_report(p_patch_version text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH patch_window AS (
    SELECT p.starts_at,
      least(now(), (SELECT min(n.maintenance_started_at) FROM public.weapon_meta_patches n WHERE n.starts_at > p.starts_at)) AS ends_at
    FROM public.weapon_meta_patches p
    WHERE p.version = p_patch_version
  ), counts AS (
    SELECT v.weapon_name, v.parts, sum(v.votes) AS votes
    FROM patch_window p
    JOIN public.ranker_weapon_loadout_matches m ON m.played_at >= p.starts_at AND m.played_at < p.ends_at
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

REVOKE ALL ON FUNCTION public.get_ranker_weapon_loadout_report(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_ranker_weapon_loadout_report(text) TO service_role;
