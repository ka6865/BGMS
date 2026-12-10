begin;
do $$
declare
  owner_id uuid := gen_random_uuid();
  next_owner_id uuid := gen_random_uuid();
  device_token text := repeat('a', 64);
begin
  if not (select relrowsecurity from pg_class where oid = 'public.push_tokens'::regclass)
    or exists (
      select from unnest(array['anon', 'authenticated']) as role_name
      cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) as privilege
      where has_table_privilege(role_name, 'public.push_tokens', privilege)
    ) then
    raise exception 'push_tokens must use RLS and deny client roles';
  end if;

  insert into public.profiles(id) values (owner_id), (next_owner_id);
  set local role service_role;
  insert into public.push_tokens(token, user_id, environment) values (device_token, owner_id, 'sandbox');
  insert into public.push_tokens(token, user_id, environment) values (device_token, next_owner_id, 'production')
    on conflict (token) do update set user_id = excluded.user_id, environment = excluded.environment;
  delete from public.push_tokens where token = device_token and user_id = owner_id;
  if not exists (
    select from public.push_tokens where token = device_token and user_id = next_owner_id and environment = 'production'
  ) then
    raise exception 'registration must transfer the token to the new owner';
  end if;
  reset role;
  delete from public.profiles where id = next_owner_id;
  if exists (select from public.push_tokens where token = device_token) then
    raise exception 'profile deletion must cascade to push_tokens';
  end if;
  raise notice 'push token scenarios passed';
end $$;
rollback;
