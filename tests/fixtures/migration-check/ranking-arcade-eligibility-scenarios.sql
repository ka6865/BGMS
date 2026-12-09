-- 일회용 검증 DB에서만 사용한다. TDM 과거 플래그·저장 점수와 주간 확정 캐시를 검사한다.
begin;
insert into public.system_settings(key,value) values('private_players_list','[]')
on conflict (key) do update set value=excluded.value;
delete from public.pubg_response_cache where cache_key like 'rankings:v2:%';

insert into public.pubg_player_cache(id,platform,nickname,lower_nickname,search_count)
select 'account.arcadeproof'||n,'steam','arcade-proof-'||n,'arcade-proof-'||n,1
from generate_series(1,31) n;

insert into public.pubg_player_matches(player_id,platform,account_id,match_id,played_at,game_mode,map_name,kills,damage,match_type,ranking_eligible)
select 'arcade-proof-'||n,'steam','account.arcadeproof'||n,'arcade-br-'||n,w.week_start+interval '1 day',
  'squad','Savage_Main',case when n=1 then 28 else 0 end,case when n=1 then 3187 else 100+n end,'official',true
from public.pubg_ranking_week() w cross join generate_series(1,31) n;

insert into public.pubg_player_matches(player_id,platform,account_id,match_id,played_at,game_mode,map_name,kills,damage,match_type,ranking_eligible)
select 'arcade-proof-1','steam','account.arcadeproof1',x.match_id,w.week_start+interval '2 days',
  x.game_mode,x.map_name,70,9000,x.match_type,x.eligible
from public.pubg_ranking_week() w cross join (values
  ('arcade-tdm','tdm','Savage_Main','arcade',true),
  ('arcade-tdm-mode','tdm','Savage_Main','official',true),
  ('arcade-demolition','mordor-fpp','Hacienda_M_Main','event',true),
  ('arcade-demolition-type','squad-fpp','Hacienda_M_Main','event',true),
  ('arcade-pillar','squad','PillarCompound_Main','official',true),
  ('arcade-italy-benchmark','squad',' ItAlY_TDM_Main ','official',false),
  ('arcade-italy-retained','squad','italy_tdm_main','official',false)
) x(match_id,game_mode,map_name,match_type,eligible);

insert into public.global_benchmarks(match_id,platform,player_id,game_mode,match_type,tier,score,source,filter_version,population_evidence_version,calculation_version)
select match_id,platform,player_id,game_mode,'official','A',
  case when match_id='arcade-br-1' then 80 when match_id like 'arcade-br-%' then 50 else 99 end,'user',8,1,7
from public.pubg_player_matches
where match_id like 'arcade-%' and match_id not in ('arcade-pillar','arcade-italy-retained');

insert into public.pubg_match_performance(platform,account_id,match_id,player_id,calculation_version,result_version,score,tier,ranking_eligible)
values ('steam','account.arcadeproof1','arcade-italy-retained','arcade-proof-1',7,73,100,'S',true);

do $$
declare w record; tab text; rows jsonb; a jsonb; old_key text; new_key text;
  modes text[]:=array['squad','squad-fpp'];
begin
  select * into w from public.pubg_ranking_week();
  foreach tab in array array['damage','kills','tier'] loop
    select jsonb_agg(to_jsonb(r) order by ordinality) into rows
    from public.get_pubg_rankings(tab,modes,'all',7,8,1,73,'{}',w.week_start,w.week_end) with ordinality r;
    if jsonb_array_length(rows) is distinct from 30
      or (rows->0->>'player_id') is distinct from 'arcade-proof-1'
      or (rows->0->>'map_name') is distinct from 'Savage_Main'
      or (rows->0->>'match_count') is distinct from '1'
      or (rows->0->>'value')::integer is distinct from (case tab when 'damage' then 3187 when 'kills' then 28 else 80 end)
    then raise exception 'FAIL: arcade exclusion, BR winner or match count for %: %',tab,rows->0; end if;
  end loop;

  old_key:='rankings:v2:'||md5(jsonb_build_array('searched-players-v1','damage',modes,'all',7,8,1,73,array[]::text[],w.week_start)::text);
  new_key:=public.pubg_ranking_cache_key('damage',modes,'all',7,8,1,73,'{}',w.week_start);
  if new_key=old_key then raise exception 'FAIL: TDM filter must use a new cache key'; end if;
  insert into public.pubg_response_cache(cache_key,payload,expires_at,updated_at)
  values(old_key,jsonb_build_object('entries',jsonb_build_array(jsonb_build_object(
    'player_id','arcade-proof-1','account_id','account.arcadeproof1','platform','steam',
    'played_at',w.week_start+interval '2 days','game_mode','squad','map_name','PillarCompound_Main')),
    'finalized',true,'requested_at',clock_timestamp(),
    'params',jsonb_build_object('tab','damage','modes',modes,'match_type','all','calculation',7,'filter',8,'population',1,'result',73)),
    clock_timestamp()+interval '1 day',clock_timestamp());

  a:=public.get_pubg_rankings_cached('damage',modes,'all',7,8,1,73);
  if a->>'pending' is distinct from 'true' or a->'entries' is distinct from '[]'::jsonb
  then raise exception 'FAIL: previous finalized cache was exposed'; end if;
  perform public.refresh_pubg_rankings_cache();
  while public.refresh_pubg_rankings_cache()>0 loop end loop;
  a:=public.get_pubg_rankings_cached('damage',modes,'all',7,8,1,73);
  if a->>'cache_hit' is distinct from 'true' or jsonb_array_length(a->'entries') is distinct from 30
    or a->'entries'->0->>'map_name' is distinct from 'Savage_Main'
  then raise exception 'FAIL: rebuilt ranking did not use the new map rule'; end if;

  update public.pubg_response_cache set payload=jsonb_set(payload,'{finalized}','true') where cache_key=new_key;
  update public.pubg_player_matches set map_name='PillarCompound_Main' where match_id='arcade-br-1';
  a:=public.get_pubg_rankings_cached('damage',modes,'all',7,8,1,73);
  if a->>'pending' is distinct from 'true' or a->'entries' is distinct from '[]'::jsonb
  then raise exception 'FAIL: cache survived a correction to its winning map'; end if;
  while public.refresh_pubg_rankings_cache()>0 loop end loop;
  a:=public.get_pubg_rankings_cached('damage',modes,'all',7,8,1,73);
  if a->>'cache_hit' is distinct from 'true' or jsonb_array_length(a->'entries') is distinct from 30
    or exists(select 1 from jsonb_array_elements(a->'entries') as r where r->>'player_id'='arcade-proof-1')
  then raise exception 'FAIL: map correction did not refill TOP 30'; end if;

  update public.pubg_response_cache set payload=jsonb_set(payload,'{finalized}','true') where cache_key=new_key;
  update public.pubg_player_matches set match_type='event'
    where player_id=(a->'entries'->0->>'player_id') and match_id like 'arcade-br-%';
  a:=public.get_pubg_rankings_cached('damage',modes,'all',7,8,1,73);
  if a->>'pending' is distinct from 'true' or a->'entries' is distinct from '[]'::jsonb
  then raise exception 'FAIL: cache survived a correction to a non-BR match type'; end if;
end $$;
rollback;
