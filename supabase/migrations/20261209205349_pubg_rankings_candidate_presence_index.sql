-- 빈 모드·경기 유형을 찾을 때 주간 경기 전체를 읽지 않는다.
create index concurrently if not exists pubg_matches_ranking_candidate_presence_idx
  on public.pubg_player_matches (game_mode,match_type,played_at)
  where platform in ('steam','kakao') and match_type in ('official','competitive')
    and lower(btrim(map_name)) not in ('pillarcompound_main','italy_tdm_main')
    and kills>=0 and damage>=0;
