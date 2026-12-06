create function public.find_pubg_discovered_accounts(p_platform text, p_nickname text)
returns text[] language sql stable security invoker set search_path = '' as $$
  select array(
    select distinct d.account_id
    from public.pubg_player_match_discovery d
    where d.platform = p_platform
      and lower(d.nickname_at_discovery) = lower(p_nickname)
  );
$$;

revoke all on function public.find_pubg_discovered_accounts(text, text) from public, anon, authenticated;
grant execute on function public.find_pubg_discovered_accounts(text, text) to service_role;

create or replace function public.record_pubg_match_discovery(
  p_platform text, p_account_id text, p_nickname text, p_match_ids text[]
)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if p_platform not in ('steam','kakao') or p_account_id !~ '^account\.[A-Za-z0-9_-]+$'
    or coalesce(length(trim(p_nickname)),0) not between 1 and 64 or coalesce(cardinality(p_match_ids),0)>250 then
    raise exception 'invalid discovery input';
  end if;
  insert into public.pubg_player_match_discovery as d (platform,account_id,match_id,nickname_at_discovery)
  select p_platform,p_account_id,id,p_nickname from (select distinct unnest(p_match_ids) as id) ids
  where id is not null and length(trim(id)) between 1 and 128
  on conflict (platform,account_id,match_id) do update set last_seen_at = excluded.last_seen_at
  -- 완료 시각이 있는 행은 정리 기준이 saved_at이고 수집 우선순위에 쓰이지 않는다.
  where (d.state <> 'saved' or d.saved_at is null) and d.last_seen_at < excluded.last_seen_at;
end;
$$;
