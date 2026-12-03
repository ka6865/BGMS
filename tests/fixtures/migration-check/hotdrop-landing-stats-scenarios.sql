BEGIN;

SET LOCAL ROLE service_role;
INSERT INTO public.hotdrop_current_season (season, observed_at)
VALUES ('season-1', '2026-12-03T00:00:00Z')
ON CONFLICT (season) DO UPDATE SET observed_at = EXCLUDED.observed_at
WHERE hotdrop_current_season.season = EXCLUDED.season;

DO $$
DECLARE
  v_row jsonb := '{
    "platform":"steam","map_name":"erangel","match_type":"official",
    "team_size":4,"perspective":"fpp","poi":"pochinki","landings":2,
    "early_deaths":1,"survival_s_sum":580,"team_place_sum":5,"team_wins":1,
    "px_sum":7300.25,"py_sum":8100.5
  }';
  v_rows text := jsonb_build_array(v_row)::text;
  v_bad text;
BEGIN
  PERFORM public.ingest_hotdrop_match('hotdrop-match-1', 'season-1', v_rows);
  PERFORM public.ingest_hotdrop_match('hotdrop-match-1', 'season-1', v_rows);

  FOREACH v_bad IN ARRAY ARRAY[
    '{}',
    '[]',
    jsonb_build_array(v_row, v_row)::text,
    jsonb_build_array(v_row || '{"early_deaths":3}'::jsonb)::text,
    jsonb_build_array(v_row || '{"px_sum":-1}'::jsonb)::text,
    jsonb_build_array(v_row || '{"team_size":3}'::jsonb)::text,
    jsonb_build_array(v_row || '{"map_name":100}'::jsonb)::text,
    jsonb_build_array(v_row || '{"poi":true}'::jsonb)::text,
    jsonb_build_array(v_row - 'poi')::text
  ] LOOP
    BEGIN
      PERFORM public.ingest_hotdrop_match('hotdrop-retry', 'season-1', v_bad);
      RAISE EXCEPTION '잘못된 핫드랍 입력이 통과했습니다';
    EXCEPTION WHEN invalid_parameter_value THEN
      NULL;
    END;
  END LOOP;

  PERFORM public.ingest_hotdrop_match('hotdrop-retry', 'season-1', v_rows);
  PERFORM public.ingest_hotdrop_match('hotdrop-match-2', 'season-1',
    jsonb_build_array(v_row || '{"platform":"kakao"}'::jsonb)::text);
END $$;

SET LOCAL ROLE anon;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.hotdrop_poi_stats
    WHERE season = 'season-1' AND platform = 'steam' AND poi = 'pochinki'
      AND landings = 4 AND early_deaths = 2 AND survival_s_sum = 1160
      AND team_place_sum = 10 AND team_wins = 2 AND px_sum = 14600.5 AND py_sum = 16201
  ) OR NOT EXISTS (
    SELECT 1 FROM public.hotdrop_poi_stats
    WHERE season = 'season-1' AND platform = 'kakao' AND poi = 'pochinki' AND landings = 2
  ) THEN
    RAISE EXCEPTION '핫드랍 중복 방지 또는 플랫폼 분리 집계에 실패했습니다';
  END IF;
END $$;
RESET ROLE;

DO $$
DECLARE
  v_role text;
BEGIN
  IF (SELECT count(*) FROM public.hotdrop_ingested_matches WHERE season = 'season-1') <> 3 THEN
    RAISE EXCEPTION '핫드랍 경기 기록 수가 맞지 않습니다';
  END IF;

  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(v_role, 'public.ingest_hotdrop_match(text,text,text)', 'EXECUTE')
      OR has_table_privilege(v_role, 'public.hotdrop_ingested_matches', 'SELECT')
      OR has_table_privilege(v_role, 'public.hotdrop_current_season', 'SELECT')
      OR has_table_privilege(v_role, 'public.hotdrop_poi_stats', 'INSERT,UPDATE,DELETE')
    THEN
      RAISE EXCEPTION '핫드랍 비공개 권한이 노출되었습니다';
    END IF;
  END LOOP;
END $$;

ROLLBACK;
