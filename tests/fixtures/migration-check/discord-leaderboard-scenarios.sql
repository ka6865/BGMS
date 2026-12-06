begin;

do $$
begin
  if (select pubg_account_id from public.discord_user_links where discord_user_id = '10000000000000001')
    is distinct from 'account.discord-legacy'
    or exists (
      select 1 from public.discord_user_links where discord_user_id in ('10000000000000002', '10000000000000003')
        and pubg_account_id is not null
    ) then raise exception 'unexpected legacy linkage'; end if;
  if (select count(*) from pg_class where oid in (
    'public.discord_guild_settings'::regclass, 'public.discord_guild_participants'::regclass
  ) and relrowsecurity) <> 2 then raise exception 'RLS must be enabled'; end if;
end;
$$;

-- Mirror the production grant on the pre-existing table for the service-role RPC scenario.
grant select, insert, update, delete on public.discord_user_links to service_role;
set local role service_role;
do $$
begin
  if public.discord_join_guild('20000000000000001', '10000000000000002') <> 'missing_link'
    or public.discord_join_guild('20000000000000001', '10000000000000001') <> 'joined'
    or public.discord_join_guild('20000000000000002', '10000000000000001') <> 'joined'
    then raise exception 'unexpected consent result'; end if;
  begin
    update public.discord_user_links set pubg_account_id = 'account.discord-legacy'
      where discord_user_id = '10000000000000002';
    raise exception 'duplicate account binding allowed';
  exception when unique_violation then null;
  end;
  update public.discord_user_links set pubg_nickname = 'RenamedDiscord'
    where discord_user_id = '10000000000000001';
  if (select count(*) from public.discord_guild_participants) <> 2
    then raise exception 'same account rename affected other consent'; end if;
  delete from public.discord_guild_participants
    where guild_id = '20000000000000001' and discord_user_id = '10000000000000001';
  if not exists (select 1 from public.discord_guild_participants where guild_id = '20000000000000002')
    then raise exception 'withdrawal affected another guild'; end if;
  update public.discord_user_links set pubg_account_id = 'account.discord-new'
    where discord_user_id = '10000000000000001';
  if exists (select 1 from public.discord_guild_participants) then raise exception 'relink carried old consent'; end if;
  if public.discord_join_guild('20000000000000002', '10000000000000001') <> 'joined'
    then raise exception 'rejoin failed'; end if;
  delete from public.discord_user_links where discord_user_id = '10000000000000001';
  if exists (select 1 from public.discord_guild_participants) then raise exception 'unlink retained consent'; end if;
end;
$$;
reset role;

do $$
declare
  role_name text;
  table_name text;
begin
  foreach role_name in array array['anon', 'authenticated'] loop
    execute format('set local role %I', role_name);
    foreach table_name in array array['discord_guild_settings', 'discord_guild_participants'] loop
      begin
        execute format('select * from public.%I', table_name);
        raise exception '% had access to %', role_name, table_name;
      exception when insufficient_privilege then null;
      end;
      if has_table_privilege(current_user, format('public.%I', table_name), 'insert,update,delete')
        then raise exception '% could modify %', role_name, table_name; end if;
    end loop;
    begin
      perform public.discord_join_guild('20000000000000001', '10000000000000001');
      raise exception '% could join directly', role_name;
    exception when insufficient_privilege then null;
    end;
    reset role;
  end loop;
end;
$$;

rollback;
