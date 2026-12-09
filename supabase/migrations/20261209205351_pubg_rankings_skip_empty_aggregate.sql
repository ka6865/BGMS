-- 기본 후보가 확실히 없는 조합은 점수 조회와 TOP 30 정렬을 생략한다.
do $migration$
declare definition text;
  target text;
begin
  select pg_get_functiondef('public.pubg_ranking_build(text,text[],text,integer,integer,integer,integer,text[],timestamptz)'::regprocedure)
  into strict definition;
  target:=$old$  select coalesce(jsonb_agg(to_jsonb(r)-'ordinality' order by ordinality),'[]'::jsonb) into entries
  from public.get_pubg_rankings(p_tab,p_modes,p_match_type,p_calculation,p_filter,p_population,p_result,p_private_keys,w.week_start,w.week_end) with ordinality r;$old$;
  if cardinality(string_to_array(definition,target))<>2 then
    raise exception 'ranking-presence: unexpected build definition';
  end if;
  execute replace(definition,target,$new$  select case when exists (
    select 1 from public.pubg_player_matches m
    where m.game_mode=any(p_modes)
      and m.match_type=any(case when p_match_type='all' then array['official','competitive'] else array[p_match_type] end)
      and m.played_at>=w.week_start and m.played_at<w.week_end
      and m.platform in ('steam','kakao') and m.match_type in ('official','competitive')
      and lower(btrim(m.map_name)) not in ('pillarcompound_main','italy_tdm_main')
      and m.kills>=0 and m.damage>=0
  ) then (
    select coalesce(jsonb_agg(to_jsonb(r)-'ordinality' order by ordinality),'[]'::jsonb)
    from public.get_pubg_rankings(p_tab,p_modes,p_match_type,p_calculation,p_filter,p_population,p_result,
      p_private_keys,w.week_start,w.week_end) with ordinality r
  ) else '[]'::jsonb end into entries;$new$);

  -- 미리 등록된 조합도 실제 요청이 들어오면 대기열에서 우선 처리한다.
  select pg_get_functiondef('public.queue_pubg_ranking_refresh(text,text[],text,integer,integer,integer,integer)'::regprocedure)
  into strict definition;
  target:='on conflict (cache_key) do nothing;';
  if cardinality(string_to_array(definition,target))<>2 then
    raise exception 'ranking-presence: unexpected queue definition';
  end if;
  execute replace(definition,target,$new$on conflict (cache_key) do update
  set payload=jsonb_set(pubg_response_cache.payload,'{requested_at}',excluded.payload->'requested_at')
  where pubg_response_cache.updated_at='-infinity'::timestamptz
    and pubg_response_cache.payload->>'requested_at'='-infinity';$new$);

  select pg_get_functiondef('public.refresh_pubg_rankings_cache()'::regprocedure)
  into strict definition;
  target:='order by c.updated_at';
  if cardinality(string_to_array(definition,target))<>2 then
    raise exception 'ranking-presence: unexpected refresh definition';
  end if;
  execute replace(definition,target,$new$order by
      (c.updated_at='-infinity'::timestamptz and coalesce(c.payload->>'requested_at','-infinity')<>'-infinity') desc,
      c.updated_at$new$);
end $migration$;
