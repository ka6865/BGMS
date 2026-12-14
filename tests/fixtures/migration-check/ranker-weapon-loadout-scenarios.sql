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

INSERT INTO public.ranker_weapon_loadout_matches VALUES
  ('first', '2026-06-03T04:00:00Z', 'season', '2026-06-07T00:00:00Z',
    '[{"weapon_name":"M416","parts":["top500"],"votes":7}]', 500);

INSERT INTO public.ranker_weapon_loadout_matches VALUES
  ('mk12-before-grouping', '2026-06-05T04:00:00Z', 'season', '2026-06-07T00:00:00Z',
    '[
      {"weapon_name":"Mk12","parts":["Item_Attach_Weapon_Magazine_ExtendedQuickDraw_Large_C","Item_Attach_Weapon_Muzzle_Suppressor_SniperRifle_C","Item_Attach_Weapon_Upper_CQBSS_C"],"votes":4},
      {"weapon_name":"Mk12","parts":["Item_Attach_Weapon_Muzzle_Suppressor_Large_C","Item_Attach_Weapon_Upper_CQBSS_C","Item_Attach_Weapon_Magazine_ExtendedQuickDraw_SniperRifle_C"],"votes":3},
      {"weapon_name":"Mk12","parts":["Item_Attach_Weapon_Magazine_ExtendedQuickDraw_Large_C","Item_Attach_Weapon_Muzzle_Compensator_Large_C","Item_Attach_Weapon_Upper_CQBSS_C"],"votes":5},
      {"weapon_name":"Mk12","parts":["Item_Attach_Weapon_Muzzle_Suppressor_Large_C","Item_Attach_Weapon_Magazine_Extended_Large_C","Item_Attach_Weapon_Upper_CQBSS_C"],"votes":5},
      {"weapon_name":"Mk12","parts":["Item_Attach_Weapon_Muzzle_Suppressor_Large_C","Item_Attach_Weapon_Magazine_ExtendedQuickDraw_Large_C","Item_Attach_Weapon_Upper_Scope6x_C"],"votes":5},
      {"weapon_name":"Mk12","parts":["Item_Attach_Weapon_Muzzle_AR_MuzzleBrake_C"],"votes":5},
      {"weapon_name":"Mk12","parts":[],"votes":5}
    ]', 100);

DO $$
DECLARE
  report jsonb := public.get_ranker_weapon_loadout_report('ranker-test');
  top100 jsonb := public.get_ranker_weapon_loadout_report('ranker-test', 100);
  mk12 jsonb := top100 -> 0;
BEGIN
  IF jsonb_array_length(report) <> 1 OR (report #>> '{0,sample_count}')::integer <> 10
     OR jsonb_array_length(report #> '{0,combinations}') <> 5
     OR report #> '{0,combinations,0}' <> '{"parts":["a"],"votes":4}'::jsonb
     OR report #> '{0,combinations,1}' <> '{"parts":[],"votes":2}'::jsonb THEN
    RAISE EXCEPTION 'Invalid ranker loadout report: %', report;
  END IF;
  IF (top100 #>> '{1,sample_count}') IS DISTINCT FROM '3'
     OR public.get_ranker_weapon_loadout_report('ranker-test', 500) <> '[{"weapon_name":"M416","sample_count":7,"combinations":[{"parts":["top500"],"votes":7}]}]'::jsonb
     OR public.get_ranker_weapon_loadout_report('ranker-test', 50) <> '[]'::jsonb THEN
    RAISE EXCEPTION 'Ranker cohorts must be isolated';
  END IF;
  IF jsonb_array_length(mk12 -> 'combinations') <> 5
     OR mk12 ->> 'weapon_name' IS DISTINCT FROM 'Mk12'
     OR mk12 ->> 'sample_count' IS DISTINCT FROM '32'
     OR mk12 #> '{combinations,0}' IS DISTINCT FROM
        '{"parts":["Item_Attach_Weapon_Magazine_ExtendedQuickDraw_C","Item_Attach_Weapon_Muzzle_Suppressor_C","Item_Attach_Weapon_Upper_CQBSS_C"],"votes":7}'::jsonb
     OR NOT (mk12 -> 'combinations' @> '[{"parts":["Item_Attach_Weapon_Magazine_ExtendedQuickDraw_C","Item_Attach_Weapon_Muzzle_Compensator_C","Item_Attach_Weapon_Upper_CQBSS_C"],"votes":5}]'::jsonb) THEN
    RAISE EXCEPTION 'Expected part variants to merge before selecting the top five: %', mk12;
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

INSERT INTO public.ranker_weapon_loadout_matches VALUES
  ('accuracy-a', '2026-06-04T04:00:00Z', 'season', '2026-06-07T00:00:00Z', '[]', 500,
    '[{"weapon_name":"M416","slot":"Muzzle","part":"Item_Attach_Weapon_Muzzle_Compensator_C","shots":100,"hits":20,"players":2},
      {"weapon_name":"M416","slot":"Muzzle","part":null,"shots":50,"hits":5,"players":1},
      {"weapon_name":"M416","slot":"Lower","part":null,"shots":150,"hits":25,"players":3},
      {"weapon_name":"M416","slot":"Muzzle","part":"bad","shots":10,"hits":11,"players":1}]',
    '[{"weapon_name":"M416","basis":"Muzzle,Lower","parts":["Item_Attach_Weapon_Muzzle_Compensator_C","Item_Attach_Weapon_Lower_TiltedGrip_C"],"shots":100,"hits":20,"players":2},
      {"weapon_name":"M416","basis":"Muzzle,Lower","parts":[null,null],"shots":50,"hits":5,"players":1},
      {"weapon_name":"M416","basis":"","parts":[],"shots":50,"hits":5,"players":1}]'),
  ('accuracy-b', '2026-06-05T04:00:00Z', 'season', '2026-06-07T00:00:00Z', '[]', 500,
    '[{"weapon_name":"M416","slot":"Muzzle","part":"Item_Attach_Weapon_Muzzle_Compensator_C","shots":40,"hits":4,"players":1},
      {"weapon_name":"M416","slot":"Lower","part":null,"shots":40,"hits":4,"players":1}]',
    '[{"weapon_name":"M416","basis":"Muzzle,Lower","parts":["Item_Attach_Weapon_Muzzle_Compensator_C","Item_Attach_Weapon_Lower_TiltedGrip_C"],"shots":40,"hits":4,"players":1},
      {"weapon_name":"M416","basis":"Muzzle,Lower","parts":"bad","shots":9,"hits":1,"players":1},
      {"weapon_name":"M416","parts":[],"shots":9,"hits":1,"players":1}]'),
  ('accuracy-other-cohort', '2026-06-05T04:00:00Z', 'season', '2026-06-07T00:00:00Z', '[]', 100,
    '[{"weapon_name":"M416","slot":"Muzzle","part":null,"shots":999,"hits":1,"players":1}]', NULL),
  ('accuracy-next-patch', '2026-06-10T05:00:00Z', 'season', '2026-06-11T00:00:00Z', '[]', 500,
    '[{"weapon_name":"M416","slot":"Muzzle","part":null,"shots":999,"hits":1,"players":1}]', NULL);

DO $$
DECLARE
  accuracy jsonb := public.get_ranker_part_accuracy_report('ranker-test', 500);
BEGIN
  IF accuracy <> '[{"weapon_name":"M416","matches":2,"shots":190,"hits":29,"combinations":[
      {"basis":"","parts":[],"shots":50,"hits":5,"players":1},
      {"basis":"Muzzle,Lower","parts":["Item_Attach_Weapon_Muzzle_Compensator_C","Item_Attach_Weapon_Lower_TiltedGrip_C"],"shots":140,"hits":24,"players":3},
      {"basis":"Muzzle,Lower","parts":[null,null],"shots":50,"hits":5,"players":1}],"parts":[
      {"slot":"Lower","part":null,"shots":190,"hits":29,"players":4},
      {"slot":"Muzzle","part":"Item_Attach_Weapon_Muzzle_Compensator_C","shots":140,"hits":24,"players":3},
      {"slot":"Muzzle","part":null,"shots":50,"hits":5,"players":1}]}]'::jsonb THEN
    RAISE EXCEPTION 'Invalid ranker part accuracy report: %', accuracy;
  END IF;
  IF public.get_ranker_part_accuracy_report('ranker-test', 20) <> '[]'::jsonb
     OR public.get_ranker_part_accuracy_report('absent', 500) <> '[]'::jsonb THEN
    RAISE EXCEPTION 'Accuracy rows from legacy, other cohorts or patches must be excluded';
  END IF;
  IF has_function_privilege('anon', 'public.get_ranker_part_accuracy_report(text, integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.get_ranker_part_accuracy_report(text, integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Part accuracy report exposed to clients';
  END IF;
END $$;

INSERT INTO public.ranker_weapon_loadout_matches (match_id, played_at, leaderboard_season, leaderboard_observed_at, votes, ranker_limit, part_burst, combo_burst) VALUES
  ('burst-a', '2026-06-04T04:00:00Z', 'season', '2026-06-07T00:00:00Z', '[]', 500,
    '[{"weapon_name":"M416","slot":"Muzzle","part":"Item_Attach_Weapon_Muzzle_Compensator_C","band":"near","engagements":3,"damage":150.5,"knocks":1,"players":2},
      {"weapon_name":"M416","slot":"Muzzle","part":"Item_Attach_Weapon_Muzzle_Compensator_C","band":"far","engagements":1,"damage":20,"knocks":0,"players":1},
      {"weapon_name":"M416","slot":"Muzzle","part":null,"band":"middle","engagements":9,"damage":9,"knocks":0,"players":1},
      {"weapon_name":"M416","slot":"Muzzle","part":null,"band":"near","engagements":1,"damage":9,"knocks":2,"players":1}]',
    '[{"weapon_name":"M416","basis":"Muzzle,Lower","parts":["Item_Attach_Weapon_Muzzle_Compensator_C",null],"band":"near","engagements":3,"damage":150.5,"knocks":1,"players":2},
    {"weapon_name":"M416","basis":"Muzzle,Lower","parts":"bad","band":"near","engagements":3,"damage":1,"knocks":0,"players":1},
    {"weapon_name":"M416","basis":"","parts":[],"band":"far","engagements":1,"damage":20,"knocks":0,"players":1}]'),
  ('burst-b', '2026-06-05T04:00:00Z', 'season', '2026-06-07T00:00:00Z', '[]', 500,
    '[{"weapon_name":"M416","slot":"Muzzle","part":"Item_Attach_Weapon_Muzzle_Compensator_C","band":"near","engagements":2,"damage":100,"knocks":2,"players":1}]', NULL),
  ('burst-other-cohort', '2026-06-05T04:00:00Z', 'season', '2026-06-07T00:00:00Z', '[]', 100,
    '[{"weapon_name":"M416","slot":"Muzzle","part":null,"band":"near","engagements":99,"damage":1,"knocks":0,"players":1}]', NULL),
  ('burst-next-patch', '2026-06-10T05:00:00Z', 'season', '2026-06-11T00:00:00Z', '[]', 500,
    '[{"weapon_name":"M416","slot":"Muzzle","part":null,"band":"near","engagements":99,"damage":1,"knocks":0,"players":1}]', NULL);

DO $$
DECLARE
  burst jsonb := public.get_ranker_part_burst_report('ranker-test', 500);
BEGIN
  IF burst <> '[{"weapon_name":"M416","matches":2,"parts":[
      {"slot":"Muzzle","part":"Item_Attach_Weapon_Muzzle_Compensator_C","band":"far","engagements":1,"damage":20,"knocks":0,"players":1},
      {"slot":"Muzzle","part":"Item_Attach_Weapon_Muzzle_Compensator_C","band":"near","engagements":5,"damage":250.5,"knocks":3,"players":3}],"combinations":[
      {"basis":"","parts":[],"band":"far","engagements":1,"damage":20,"knocks":0,"players":1},
      {"basis":"Muzzle,Lower","parts":["Item_Attach_Weapon_Muzzle_Compensator_C",null],"band":"near","engagements":3,"damage":150.5,"knocks":1,"players":2}]}]'::jsonb THEN
    RAISE EXCEPTION 'Invalid ranker part burst report: %', burst;
  END IF;
  IF public.get_ranker_part_burst_report('ranker-test', 20) <> '[]'::jsonb
     OR public.get_ranker_part_burst_report('absent', 500) <> '[]'::jsonb THEN
    RAISE EXCEPTION 'Burst rows from other cohorts or patches must be excluded';
  END IF;
  IF has_function_privilege('anon', 'public.get_ranker_part_burst_report(text, integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.get_ranker_part_burst_report(text, integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Part burst report exposed to clients';
  END IF;
END $$;

ROLLBACK;
