-- 일회용 검증 DB에서 실제 무거운 집계 호출 횟수를 센다.
begin;
insert into public.system_settings(key,value) values('private_players_list','[]')
on conflict (key) do update set value=excluded.value;
delete from public.pubg_response_cache where cache_key like 'rankings:v2:%';

create or replace function public.pubg_ranking_week()
returns table(week_start timestamptz,week_end timestamptz,finalize_at timestamptz)
language sql stable set search_path='' as $$
  select '2099-06-07 00:00:00+09'::timestamptz,'2099-06-14 00:00:00+09'::timestamptz,
    case when current_setting('bgms_test.ranking_finalize',true)='true' then '2000-01-01 00:00:00+09'::timestamptz
      else '2099-06-15 09:00:00+09'::timestamptz end
$$;

alter function public.get_pubg_rankings(text,text[],text,integer,integer,integer,integer,text[],timestamptz,timestamptz)
  rename to get_pubg_rankings_before_empty_test;
create temp table ranking_empty_test_calls(tab text);
create function public.get_pubg_rankings(p_tab text,p_modes text[],p_match_type text,p_calculation integer,p_filter integer,
  p_population integer,p_result integer,p_excluded text[] default '{}',p_from timestamptz default null,p_to timestamptz default null)
returns table(platform text,player_id text,account_id text,value double precision,secondary double precision,tier text,
  game_mode text,map_name text,played_at timestamptz,match_count bigint)
language plpgsql volatile security invoker set search_path='' as $$
begin
  insert into pg_temp.ranking_empty_test_calls values(p_tab);
  return query select * from public.get_pubg_rankings_before_empty_test(
    p_tab,p_modes,p_match_type,p_calculation,p_filter,p_population,p_result,p_excluded,p_from,p_to);
end $$;

insert into public.pubg_player_cache(id,platform,nickname,lower_nickname,search_count)
values ('account.emptytest','steam','empty-test','empty-test',1);
insert into public.pubg_player_matches(player_id,platform,account_id,match_id,played_at,game_mode,map_name,kills,damage,match_type,ranking_eligible)
select 'empty-test','steam','account.emptytest',x.id,w.week_start+x.offset_days,
  x.mode,x.map_name,10,1000,x.match_type,x.eligible
from public.pubg_ranking_week() w cross join (values
  ('empty-after-window', interval '7 days','duo','Baltic_Main','competitive',true),
  ('empty-arcade', interval '1 day','solo','Savage_Main','arcade',true),
  ('empty-tdm-map', interval '1 day','solo-fpp','Italy_TDM_Main','official',true),
  ('empty-br-score-fallback', interval '1 day','squad','Baltic_Main','official',false)
) x(id,offset_days,mode,map_name,match_type,eligible);

insert into public.global_benchmarks(match_id,platform,player_id,game_mode,match_type,tier,score,source,filter_version,population_evidence_version,calculation_version)
values ('empty-br-score-fallback','steam','empty-test','squad','official','A',81,'user',8,1,7);

do $$
declare a jsonb; w record;
begin
  select * into w from public.pubg_ranking_week();
  a:=public.get_pubg_rankings_cached('damage',array['solo-fpp'],'official',7,8,1,73);
  if a->>'pending' is distinct from 'true' then raise exception 'FAIL: request should queue only'; end if;
  perform public.refresh_pubg_rankings_cache();
  perform public.refresh_pubg_rankings_cache();
  a:=public.get_pubg_rankings_cached('tier',array['squad'],'official',7,8,1,73);
  if a->>'pending' is distinct from 'true' then raise exception 'FAIL: tier request should promote a seeded key'; end if;
  if not exists(select 1 from public.pubg_response_cache
    where cache_key=public.pubg_ranking_cache_key('tier',array['squad'],'official',7,8,1,73,'{}',w.week_start)
      and (payload->>'requested_at')::timestamptz>'-infinity'::timestamptz)
  then raise exception 'FAIL: actual request timestamp was not saved on the seeded key'; end if;
  if public.refresh_pubg_rankings_cache()<>1 then raise exception 'FAIL: promoted request was not processed'; end if;
  a:=public.get_pubg_rankings_cached('tier',array['squad'],'official',7,8,1,73);
  if a->>'cache_hit' is distinct from 'true' or a->'entries'->0->>'value' is distinct from '81'
  then raise exception 'FAIL: promoted filter was not built before prewarm: %',a; end if;
  while public.refresh_pubg_rankings_cache()>0 loop end loop;

  -- 한 모드·유형에 데이터가 있으면 3탭 × 4모드 배열 × 2경기 유형만 실제 집계한다.
  if (select count(*) from pg_temp.ranking_empty_test_calls)<>24
  then raise exception 'FAIL: expected 24 aggregates for 108 combinations, got %',
      (select count(*) from pg_temp.ranking_empty_test_calls); end if;
  if (select count(*) from public.pubg_response_cache where cache_key like 'rankings:v2:%'
    and updated_at>'-infinity' and payload->'entries'='[]'::jsonb)<>84
  then raise exception 'FAIL: empty cohorts were not stored as usable cache entries'; end if;

  a:=public.get_pubg_rankings_cached('damage',array['solo-fpp'],'official',7,8,1,73);
  if a->>'cache_hit' is distinct from 'true' or a->'entries' is distinct from '[]'::jsonb
    or a->>'finalized' is distinct from 'false' or a->>'generated_at' is null
  then raise exception 'FAIL: empty cache does not satisfy the API contract: %',a; end if;
  a:=public.get_pubg_rankings_cached('tier',array['squad'],'official',7,8,1,73);
  if a->'entries'->0->>'value' is distinct from '81'
  then raise exception 'FAIL: presence gate incorrectly skipped a scored legacy match: %',a; end if;

  -- 첫 결과가 비었더라도 확정 집계 시 새로 저장된 지난주 경기를 본다.
  insert into public.pubg_player_matches(player_id,platform,account_id,match_id,played_at,game_mode,map_name,kills,damage,match_type,ranking_eligible)
  values ('empty-test','steam','account.emptytest','late-last-week',w.week_start+interval '2 days',
    'solo-fpp','Baltic_Main',4,600,'official',true);
  perform set_config('bgms_test.ranking_finalize','true',true);
  while public.refresh_pubg_rankings_cache()>0 loop end loop;
  a:=public.get_pubg_rankings_cached('damage',array['solo-fpp'],'official',7,8,1,73);
  if a->>'finalized' is distinct from 'true' or a->'entries'->0->>'value' is distinct from '600'
    or (select count(*) from pg_temp.ranking_empty_test_calls)<>66
  then raise exception 'FAIL: newly imported candidate was not aggregated: %',a; end if;
end $$;
rollback;
