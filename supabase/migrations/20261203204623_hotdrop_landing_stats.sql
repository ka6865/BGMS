BEGIN;

CREATE TABLE public.hotdrop_poi_stats (
  season text NOT NULL,
  platform text NOT NULL,
  map_name text NOT NULL,
  match_type text NOT NULL,
  team_size smallint NOT NULL,
  perspective text NOT NULL,
  poi text NOT NULL,
  landings integer NOT NULL,
  early_deaths integer NOT NULL,
  survival_s_sum bigint NOT NULL,
  team_place_sum bigint NOT NULL,
  team_wins integer NOT NULL,
  px_sum double precision NOT NULL,
  py_sum double precision NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (season, platform, map_name, match_type, team_size, perspective, poi)
);

CREATE TABLE public.hotdrop_ingested_matches (
  match_id text PRIMARY KEY,
  season text NOT NULL,
  ingested_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.hotdrop_current_season (
  season text PRIMARY KEY CHECK (season ~ '^[A-Za-z0-9._-]{1,100}$'),
  observed_at timestamptz NOT NULL
);

ALTER TABLE public.hotdrop_poi_stats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hotdrop_ingested_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hotdrop_current_season ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.hotdrop_poi_stats, public.hotdrop_ingested_matches,
  public.hotdrop_current_season FROM PUBLIC, anon, authenticated;
CREATE POLICY hotdrop_poi_stats_public_read ON public.hotdrop_poi_stats
  FOR SELECT TO anon USING (true);
GRANT SELECT ON TABLE public.hotdrop_poi_stats TO anon;
GRANT SELECT, INSERT, UPDATE ON TABLE public.hotdrop_current_season TO service_role;

CREATE FUNCTION public.ingest_hotdrop_match(match_id text, season text, rows text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rows jsonb;
BEGIN
  IF match_id IS NULL OR match_id !~ '^[A-Za-z0-9._-]{1,160}$'
    OR season IS NULL OR season !~ '^[A-Za-z0-9._-]{1,100}$'
    OR rows IS NULL OR octet_length(rows) > 65536
  THEN
    RAISE EXCEPTION 'invalid hotdrop match input' USING ERRCODE = '22023';
  END IF;

  v_rows := rows::jsonb;
  IF jsonb_typeof(v_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'hotdrop rows must be a JSON array' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(v_rows) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'invalid hotdrop row count' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(v_rows) AS item(value)
    WHERE jsonb_typeof(item.value) IS DISTINCT FROM 'object'
      OR coalesce(item.value->>'platform', '') NOT IN ('steam', 'kakao')
      OR jsonb_typeof(item.value->'map_name') IS DISTINCT FROM 'string'
      OR coalesce(item.value->>'map_name', '') !~ '^[a-z0-9_]{1,50}$'
      OR coalesce(item.value->>'match_type', '') NOT IN ('official', 'competitive')
      OR coalesce(item.value->>'perspective', '') NOT IN ('fpp', 'tpp')
      OR jsonb_typeof(item.value->'poi') IS DISTINCT FROM 'string'
      OR coalesce(item.value->>'poi', '') !~ '^[a-z0-9_-]{1,100}$'
      OR coalesce(item.value->>'team_size', '') NOT IN ('1', '2', '4')
      OR coalesce(item.value->>'landings', '') !~ '^[1-9][0-9]{0,2}$'
      OR coalesce(item.value->>'early_deaths', '') !~ '^(0|[1-9][0-9]{0,2})$'
      OR coalesce(item.value->>'team_wins', '') !~ '^(0|[1-9][0-9]{0,2})$'
      OR coalesce(item.value->>'survival_s_sum', '') !~ '^(0|[1-9][0-9]{0,6})$'
      OR coalesce(item.value->>'team_place_sum', '') !~ '^[1-9][0-9]{0,4}$'
      OR jsonb_typeof(item.value->'px_sum') IS DISTINCT FROM 'number'
      OR jsonb_typeof(item.value->'py_sum') IS DISTINCT FROM 'number'
  ) THEN
    RAISE EXCEPTION 'invalid hotdrop row' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_to_recordset(v_rows) AS item(
      landings integer, early_deaths integer, survival_s_sum bigint,
      team_place_sum bigint, team_wins integer, px_sum numeric, py_sum numeric
    )
    WHERE landings > 100
      OR early_deaths > landings OR team_wins > landings
      OR survival_s_sum > landings * 86400
      OR team_place_sum NOT BETWEEN landings AND landings * 100
      OR px_sum NOT BETWEEN 0 AND landings * 8192
      OR py_sum NOT BETWEEN 0 AND landings * 8192
  ) OR (SELECT sum((item.value->>'landings')::integer) FROM jsonb_array_elements(v_rows) AS item(value)) > 100 THEN
    RAISE EXCEPTION 'hotdrop row out of range' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_to_recordset(v_rows) AS item(
      platform text, map_name text, match_type text, team_size smallint, perspective text, poi text
    )
    GROUP BY item.platform, item.map_name, item.match_type, item.team_size, item.perspective, item.poi
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'duplicate hotdrop POI' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.hotdrop_ingested_matches (match_id, season)
  VALUES ($1, $2)
  ON CONFLICT ON CONSTRAINT hotdrop_ingested_matches_pkey DO NOTHING;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  INSERT INTO public.hotdrop_poi_stats AS stats (
    season, platform, map_name, match_type, team_size, perspective, poi,
    landings, early_deaths, survival_s_sum, team_place_sum, team_wins, px_sum, py_sum
  )
  SELECT $2, item.platform, item.map_name, item.match_type, item.team_size, item.perspective, item.poi,
    item.landings, item.early_deaths, item.survival_s_sum, item.team_place_sum, item.team_wins, item.px_sum, item.py_sum
  FROM jsonb_to_recordset(v_rows) AS item(
    platform text, map_name text, match_type text, team_size smallint, perspective text, poi text,
    landings integer, early_deaths integer, survival_s_sum bigint, team_place_sum bigint,
    team_wins integer, px_sum double precision, py_sum double precision
  )
  ORDER BY item.platform, item.map_name, item.match_type, item.team_size, item.perspective, item.poi
  ON CONFLICT ON CONSTRAINT hotdrop_poi_stats_pkey DO UPDATE SET
    landings = stats.landings + EXCLUDED.landings,
    early_deaths = stats.early_deaths + EXCLUDED.early_deaths,
    survival_s_sum = stats.survival_s_sum + EXCLUDED.survival_s_sum,
    team_place_sum = stats.team_place_sum + EXCLUDED.team_place_sum,
    team_wins = stats.team_wins + EXCLUDED.team_wins,
    px_sum = stats.px_sum + EXCLUDED.px_sum,
    py_sum = stats.py_sum + EXCLUDED.py_sum,
    updated_at = now()
  WHERE stats.season = EXCLUDED.season;
END;
$$;

REVOKE ALL ON FUNCTION public.ingest_hotdrop_match(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ingest_hotdrop_match(text, text, text) TO service_role;

COMMIT;
