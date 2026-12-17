-- 회원 자동 수집 후보 상한을 15명에서 40명으로 올린다. 본문은 상한 외 기존 정의와 같다.
create or replace function public.list_pubg_linked_sync_candidates(
  p_limit integer,
  p_active_since timestamptz
)
returns table (
  platform text,
  normalized_nickname text,
  display_nickname text,
  last_active_at timestamptz,
  last_success_at timestamptz,
  consecutive_failures integer
)
language sql
stable
security invoker
set search_path = ''
as $function$
  with linked_profiles as (
    select
      lower(btrim(profile.pubg_platform)) as platform,
      lower(btrim(profile.pubg_nickname)) as normalized_nickname,
      (
        array_agg(
          btrim(profile.pubg_nickname)
          order by profile.last_active_at desc nulls last,
            profile.updated_at desc nulls last,
            profile.id
        )
      )[1] as display_nickname,
      max(profile.last_active_at) as last_active_at
    from public.profiles as profile
    where profile.pubg_nickname is not null
      and btrim(profile.pubg_nickname) <> ''
      and lower(btrim(coalesce(profile.pubg_platform, ''))) in ('steam', 'kakao')
      and profile.last_active_at >= p_active_since
    group by lower(btrim(profile.pubg_platform)), lower(btrim(profile.pubg_nickname))
  )
  select
    linked.platform,
    linked.normalized_nickname,
    linked.display_nickname,
    linked.last_active_at,
    state.last_success_at,
    coalesce(state.consecutive_failures, 0) as consecutive_failures
  from linked_profiles as linked
  left join public.pubg_linked_player_sync_state as state
    on state.platform = linked.platform
    and state.normalized_nickname = linked.normalized_nickname
  where (state.next_eligible_at is null or state.next_eligible_at <= now())
    and (
      state.status is distinct from 'running'
      or state.lease_token is null
      or state.lease_expires_at is null
      or state.lease_expires_at <= now()
    )
  order by state.last_success_at nulls first,
    state.last_success_at asc,
    linked.last_active_at desc
  limit least(greatest(coalesce(p_limit, 15), 0), 40);
$function$;

revoke all on function public.list_pubg_linked_sync_candidates(integer, timestamptz) from public;
revoke all on function public.list_pubg_linked_sync_candidates(integer, timestamptz) from anon, authenticated;
grant execute on function public.list_pubg_linked_sync_candidates(integer, timestamptz) to service_role;
