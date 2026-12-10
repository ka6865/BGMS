BEGIN;

INSERT INTO public.weapon_meta_patches VALUES
  ('ranker-test', '2026-06-03T00:00:00Z', '2026-06-03T04:00:00Z', 'confirmed'),
  ('ranker-test-next', '2026-06-10T00:00:00Z', '2026-06-10T04:00:00Z', 'confirmed');

GRANT SELECT ON public.weapon_meta_patches TO service_role;
SET LOCAL ROLE service_role;
INSERT INTO public.ranker_weapon_loadout_matches VALUES
  ('before', '2026-06-03T03:59:59Z', 'season', '2026-06-06T00:00:00Z',
    '[{"weapon_name":"M416","parts":[],"votes":128}]'),
  ('first', '2026-06-03T04:00:00Z', 'season', '2026-06-06T00:00:00Z',
    '[{"weapon_name":"M416","parts":[],"votes":2},{"weapon_name":"M416","parts":["a"],"votes":1},{"weapon_name":"M416","parts":["b"],"votes":1},{"weapon_name":"M416","parts":["c"],"votes":1},{"weapon_name":"M416","parts":["d"],"votes":1},{"weapon_name":"M416","parts":["e"],"votes":1}]'),
  ('second', '2026-06-09T23:59:59Z', 'season', '2026-06-10T00:00:00Z',
    '[{"weapon_name":"M416","parts":["a"],"votes":3}]'),
  ('maintenance', '2026-06-10T00:00:00Z', 'season', '2026-06-11T00:00:00Z',
    '[{"weapon_name":"M416","parts":[],"votes":128}]');

INSERT INTO public.ranker_weapon_loadout_matches VALUES
  ('first', '2026-06-03T04:00:00Z', 'season', '2026-06-07T00:00:00Z',
    '[{"weapon_name":"M416","parts":[],"votes":128}]')
  ON CONFLICT (match_id, ranker_limit) DO NOTHING;

INSERT INTO public.ranker_weapon_loadout_matches VALUES
  ('first', '2026-06-03T04:00:00Z', 'season', '2026-06-07T00:00:00Z',
    '[{"weapon_name":"M416","parts":["top100"],"votes":3}]', 100);

DO $$
DECLARE report jsonb := public.get_ranker_weapon_loadout_report('ranker-test');
BEGIN
  IF jsonb_array_length(report) <> 1 OR (report #>> '{0,sample_count}')::integer <> 10
     OR jsonb_array_length(report #> '{0,combinations}') <> 5
     OR report #> '{0,combinations,0}' <> '{"parts":["a"],"votes":4}'::jsonb
     OR report #> '{0,combinations,1}' <> '{"parts":[],"votes":2}'::jsonb THEN
    RAISE EXCEPTION 'Invalid ranker loadout report: %', report;
  END IF;
  IF (public.get_ranker_weapon_loadout_report('ranker-test', 100) #>> '{0,sample_count}') IS DISTINCT FROM '3'
     OR public.get_ranker_weapon_loadout_report('ranker-test', 50) <> '[]'::jsonb THEN
    RAISE EXCEPTION 'Ranker cohorts must be isolated';
  END IF;
  IF public.get_ranker_weapon_loadout_report('absent') <> '[]'::jsonb
     OR public.get_ranker_weapon_loadout_report('ranker-test-next') <> '[]'::jsonb THEN
    RAISE EXCEPTION 'Empty report must not show another patch or maintenance samples';
  END IF;
  IF has_table_privilege('anon', 'public.ranker_weapon_loadout_matches', 'SELECT')
     OR has_table_privilege('authenticated', 'public.ranker_weapon_loadout_matches', 'SELECT')
     OR has_function_privilege('anon', 'public.get_ranker_weapon_loadout_report(text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.get_ranker_weapon_loadout_report(text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.get_ranker_weapon_loadout_report(text, integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.get_ranker_weapon_loadout_report(text, integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Ranker matches or report grants exposed to clients';
  END IF;
END $$;

ROLLBACK;
