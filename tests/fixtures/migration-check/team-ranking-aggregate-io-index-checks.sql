do $$
declare team_index text; ranking_index text;
begin
  select indexdef into team_index from pg_indexes
  where schemaname='public' and indexname='processed_match_telemetry_team_observation_idx';
  select indexdef into ranking_index from pg_indexes
  where schemaname='public' and indexname='pubg_response_cache_rankings_refresh_idx';
  if team_index is null or ranking_index is null then
    raise exception 'FAIL: aggregate IO indexes missing: %, %', team_index, ranking_index;
  end if;
  if ranking_index not like '%(updated_at) WHERE %' then
    raise exception 'FAIL: ranking candidate index must support the refreshed-at sort: %', ranking_index;
  end if;
  raise notice 'PASS: sparse team and ranking cache indexes are valid and narrow';
end $$;
