-- A cursor is a useful lower bound on player-match rows, but it is not a safe
-- lower bound for a match's first played_at. Find keys in range, then verify
-- their global minimum through the identity index before returning them.
create or replace function public.list_retention_archive_candidates(
  p_limit integer,
  p_cutoff timestamptz,
  p_after_played_at timestamptz default null,
  p_after_platform text default null,
  p_after_match_id text default null
)
returns setof public.pubg_player_matches
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  use_cursor_range boolean;
begin
  if p_limit is null or p_limit < 1 or p_limit > 1000
    or p_cutoff is null
    or p_cutoff > pg_catalog.now() - interval '14 days' then
    raise exception 'retention-candidate-input-invalid' using errcode = '22023';
  end if;

  if not (
    p_after_played_at is null and p_after_platform is null and p_after_match_id is null
  ) and (
    p_after_played_at is null or p_after_platform is null or p_after_match_id is null
    or p_after_platform not in ('steam', 'kakao')
    or p_after_match_id !~ '^[A-Za-z0-9_-]{1,128}$'
    or p_after_played_at >= p_cutoff
  ) then
    raise exception 'retention-candidate-cursor-invalid' using errcode = '22023';
  end if;

  -- shortcut: 좁은 구간만 전적 인덱스로 읽는다. 장기 밀린 구간은 레지스트리에서 시작한다.
  use_cursor_range := p_after_played_at is not null and p_cutoff - p_after_played_at <= interval '2 days';
  return query
  with range_keys as materialized (
    select distinct m.platform, m.match_id
    from public.pubg_player_matches m
    where use_cursor_range and m.platform in ('steam', 'kakao')
      and m.played_at < p_cutoff
      and (m.played_at, m.platform, m.match_id) >
        (p_after_played_at, p_after_platform, p_after_match_id)
  ), keys as (
    select c.platform, c.match_id from public.telemetry_map_cache_entries c
    where not use_cursor_range
    union
    select t.platform, t.match_id from public.processed_match_telemetry t
    where not use_cursor_range
    union
    select k.platform, k.match_id from range_keys k
    where exists (select 1 from public.telemetry_map_cache_entries c
        where c.platform = k.platform and c.match_id = k.match_id)
       or exists (select 1 from public.processed_match_telemetry t
        where t.platform = k.platform and t.match_id = k.match_id)
  ), firsts as (
    select k.platform, k.match_id, f.played_at
    from keys k
    cross join lateral (
      select e.played_at from public.pubg_player_matches e
      where e.platform = k.platform and e.match_id = k.match_id
      order by e.played_at
      limit 1
    ) f
    where k.platform in ('steam', 'kakao')
  ), picked as (
    select x.platform, x.match_id, x.played_at
    from firsts x
    where x.played_at < p_cutoff
      and (p_after_played_at is null
        or (x.played_at, x.platform, x.match_id) > (p_after_played_at, p_after_platform, p_after_match_id))
    order by x.played_at, x.platform, x.match_id
    limit p_limit
  )
  select m.*
  from picked c
  cross join lateral (
    select r.* from public.pubg_player_matches r
    where r.platform = c.platform and r.match_id = c.match_id and r.played_at = c.played_at
    order by r.player_id
    limit 1
  ) m
  order by m.played_at, m.platform, m.match_id, m.player_id;
end;
$$;

revoke all on function public.list_retention_archive_candidates(integer, timestamptz, timestamptz, text, text)
  from public, anon, authenticated;
grant execute on function public.list_retention_archive_candidates(integer, timestamptz, timestamptz, text, text)
  to service_role;
