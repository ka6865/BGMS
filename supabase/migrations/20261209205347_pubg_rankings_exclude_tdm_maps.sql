-- 과거 참가 플래그나 점수가 있어도 TDM 전용 맵은 TOP 30 후보가 될 수 없다.
do $migration$
declare definition text;
  target text;
begin
  select pg_get_functiondef('public.get_pubg_rankings(text,text[],text,integer,integer,integer,integer,text[],timestamptz,timestamptz)'::regprocedure)
  into strict definition;
  target:=$sql$and m.match_type in ('official','competitive') and (p_match_type='all' or m.match_type=p_match_type)$sql$;
  if cardinality(string_to_array(definition,target))<>2 then
    raise exception 'tdm-rankings: unexpected candidate definition';
  end if;
  execute replace(definition,target,target||$sql$
      and lower(btrim(m.map_name)) not in ('pillarcompound_main','italy_tdm_main')$sql$);

  -- 기본 경기 메타데이터가 정정되면 확정 캐시를 공개하기 전에 다시 집계한다.
  select pg_get_functiondef('public.pubg_ranking_cached_entries_public(jsonb,text[])'::regprocedure)
  into strict definition;
  target:='e(platform text,player_id text,account_id text,played_at timestamptz)';
  if cardinality(string_to_array(definition,target))<>2 then
    raise exception 'tdm-rankings: unexpected cached entry definition';
  end if;
  definition:=replace(definition,target,'e(platform text,player_id text,account_id text,played_at timestamptz,game_mode text,map_name text)');
  target:='and m.account_id is not distinct from e.account_id)';
  if cardinality(string_to_array(definition,target))<>2 then
    raise exception 'tdm-rankings: unexpected cached match lookup';
  end if;
  execute replace(definition,target,$sql$and m.account_id is not distinct from e.account_id
          and m.game_mode=e.game_mode and m.map_name=e.map_name
          and m.match_type in ('official','competitive'))$sql$);
end $migration$;

-- 접두사는 유지해 예약 작업이 기존 요청 이력으로 새 기준의 캐시를 준비할 수 있게 한다.
create or replace function public.pubg_ranking_cache_key(
  p_tab text,p_modes text[],p_match_type text,p_calculation integer,p_filter integer,p_population integer,
  p_result integer,p_private_keys text[],p_week_start timestamptz
) returns text language sql immutable set search_path='' as $$
  select 'rankings:v2:'||md5(jsonb_build_array('searched-players-br-only-v2',p_tab,p_modes,p_match_type,
    p_calculation,p_filter,p_population,p_result,p_private_keys,p_week_start)::text);
$$;
