begin;

grant select, insert, update, delete on public.discord_user_links to service_role;
set local role service_role;

select public.discord_join_guild('20000000000000001', '10000000000000001');
do $$
begin
  if exists (select 1 from public.discord_guild_participants where rank_roles_consented_at is not null)
    then raise exception 'leaderboard consent enabled rank roles'; end if;
end;
$$;

update public.discord_guild_participants set rank_roles_consented_at = now()
  where guild_id = '20000000000000001' and discord_user_id = '10000000000000001';
insert into public.discord_guild_rank_roles (guild_id, tier, role_id, updated_by) values
  ('20000000000000001', 'Gold', '30000000000000001', '10000000000000001'),
  ('20000000000000001', 'Platinum', '30000000000000002', '10000000000000001');

insert into public.discord_guild_role_assignments
  (guild_id, discord_user_id, role_id, link_version, consented_at, member_joined_at, season_id, state)
select p.guild_id, p.discord_user_id, r.role_id, p.link_version, p.rank_roles_consented_at, now(), 'season-44',
  case when r.tier = 'Gold' then 'applied' else 'pending_add' end
from public.discord_guild_participants p join public.discord_guild_rank_roles r using (guild_id);

delete from public.discord_user_links where discord_user_id = '10000000000000001';

do $$
begin
  if exists (select 1 from public.discord_guild_participants)
    or (select count(*) from public.discord_guild_role_assignments) <> 2
    then raise exception 'unlink must retain role cleanup records'; end if;
end;
$$;
reset role;

do $$
declare
  role_name text;
  table_name text;
begin
  if (select count(*) from pg_class where oid in (
    'public.discord_guild_rank_roles'::regclass, 'public.discord_guild_role_assignments'::regclass
  ) and relrowsecurity) <> 2 then raise exception 'RLS must be enabled'; end if;
  foreach role_name in array array['anon', 'authenticated'] loop
    execute format('set local role %I', role_name);
    foreach table_name in array array['discord_guild_rank_roles', 'discord_guild_role_assignments'] loop
      begin
        execute format('select * from public.%I', table_name);
        raise exception '% had access to %', role_name, table_name;
      exception when insufficient_privilege then null;
      end;
      if has_table_privilege(current_user, format('public.%I', table_name), 'insert,update,delete')
        then raise exception '% could modify %', role_name, table_name; end if;
    end loop;
    reset role;
  end loop;
end;
$$;

rollback;
