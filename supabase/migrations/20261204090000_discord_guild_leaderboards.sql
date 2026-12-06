begin;

alter table public.discord_user_links
  add column pubg_account_id text check (pubg_account_id ~ '^account\.[A-Za-z0-9_-]+$'),
  add column link_version uuid not null default gen_random_uuid(),
  add unique (discord_user_id, link_version);

-- Keep ambiguous/uncached legacy links usable for manual commands only.
with resolved as (
  select l.discord_user_id, l.pubg_platform, min(c.id) as account_id
  from public.discord_user_links l
  join public.pubg_player_cache c
    on c.platform = l.pubg_platform and c.lower_nickname = lower(btrim(l.pubg_nickname))
  where c.id ~ '^account\.[A-Za-z0-9_-]+$'
  group by l.discord_user_id, l.pubg_platform
  having count(distinct c.id) = 1
), ranked as (
  select r.*, row_number() over (
    partition by r.pubg_platform, r.account_id order by l.created_at, l.discord_user_id
  ) as priority
  from resolved r join public.discord_user_links l using (discord_user_id)
)
update public.discord_user_links l
set pubg_account_id = ranked.account_id
from ranked
where l.discord_user_id = ranked.discord_user_id and ranked.priority = 1;

create unique index discord_user_links_account_uidx
  on public.discord_user_links (pubg_platform, pubg_account_id)
  where pubg_account_id is not null;

create table public.discord_guild_settings (
  guild_id text primary key check (guild_id ~ '^[0-9]{17,20}$'),
  leaderboard_enabled boolean not null default false,
  leaderboard_mode text not null default 'squad' check (leaderboard_mode in ('solo', 'duo', 'squad')),
  updated_by text check (updated_by ~ '^[0-9]{17,20}$'),
  updated_at timestamptz not null default now()
);

create table public.discord_guild_participants (
  guild_id text not null references public.discord_guild_settings(guild_id) on delete cascade,
  discord_user_id text not null,
  link_version uuid not null,
  consented_at timestamptz not null default now(),
  primary key (guild_id, discord_user_id),
  foreign key (discord_user_id, link_version)
    references public.discord_user_links(discord_user_id, link_version) on delete cascade
);

create index discord_guild_participants_user_idx
  on public.discord_guild_participants (discord_user_id, link_version);

alter table public.discord_guild_settings enable row level security;
alter table public.discord_guild_participants enable row level security;
revoke all on public.discord_guild_settings, public.discord_guild_participants from public, anon, authenticated;
grant select, insert, update, delete on public.discord_guild_settings, public.discord_guild_participants to service_role;

create function public.discord_invalidate_guild_consent()
returns trigger language plpgsql set search_path = '' as $$
begin
  if (new.pubg_platform, new.pubg_account_id) is distinct from (old.pubg_platform, old.pubg_account_id)
    or new.link_version is distinct from old.link_version then
    delete from public.discord_guild_participants where discord_user_id = old.discord_user_id;
    new.link_version := gen_random_uuid();
  end if;
  return new;
end;
$$;

revoke all on function public.discord_invalidate_guild_consent() from public, anon, authenticated;

create trigger discord_invalidate_guild_consent
  before update on public.discord_user_links
  for each row execute function public.discord_invalidate_guild_consent();

-- Lock the binding before the guild so concurrent relinks cannot restore old consent.
create function public.discord_join_guild(p_guild_id text, p_discord_user_id text)
returns text language plpgsql set search_path = '' as $$
declare
  binding uuid;
begin
  select link_version into binding from public.discord_user_links
    where discord_user_id = p_discord_user_id and pubg_account_id is not null for update;
  if binding is null then return 'missing_link'; end if;

  insert into public.discord_guild_settings (guild_id) values (p_guild_id) on conflict do nothing;
  perform 1 from public.discord_guild_settings where guild_id = p_guild_id for update;
  update public.discord_guild_participants set consented_at = now()
    where guild_id = p_guild_id and discord_user_id = p_discord_user_id;
  if found then return 'joined'; end if;
  if (select count(*) from public.discord_guild_participants where guild_id = p_guild_id) >= 50 then
    return 'full';
  end if;

  insert into public.discord_guild_participants (guild_id, discord_user_id, link_version)
    values (p_guild_id, p_discord_user_id, binding);
  return 'joined';
end;
$$;

revoke all on function public.discord_join_guild(text, text) from public, anon, authenticated;
grant execute on function public.discord_join_guild(text, text) to service_role;

commit;
