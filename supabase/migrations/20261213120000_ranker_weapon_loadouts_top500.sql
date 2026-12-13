-- 도감 랭커 파츠 조합을 상위 500명 집계로 확대한다. 기존 20·100명 집계는 그대로 보존한다.
ALTER TABLE public.ranker_weapon_loadout_matches
  DROP CONSTRAINT ranker_weapon_loadout_matches_ranker_limit_check,
  ADD CONSTRAINT ranker_weapon_loadout_matches_ranker_limit_check CHECK (ranker_limit IN (20, 100, 500));
