begin;

alter table public.discord_guild_participants add column rank_roles_consented_at timestamptz;

create table public.discord_guild_rank_roles (
  guild_id text not null references public.discord_guild_settings(guild_id) on delete cascade,
  tier text not null check (tier in ('Bronze', 'Silver', 'Gold', 'Platinum', 'Crystal', 'Diamond', 'Master', 'Survivor')),
  role_id text not null check (role_id ~ '^[0-9]{17,20}$' and role_id <> guild_id),
  updated_by text not null check (updated_by ~ '^[0-9]{17,20}$'),
  updated_at timestamptz not null default now(),
  primary key (guild_id, tier)
);

-- Track both roles during a replacement. Keep records when consent or links disappear.
create table public.discord_guild_role_assignments (
  guild_id text not null references public.discord_guild_settings(guild_id),
  discord_user_id text not null check (discord_user_id ~ '^[0-9]{17,20}$'),
  role_id text not null check (role_id ~ '^[0-9]{17,20}$' and role_id <> guild_id),
  link_version uuid not null,
  consented_at timestamptz not null,
  member_joined_at timestamptz not null,
  season_id text not null,
  attempt_id uuid not null default gen_random_uuid(),
  state text not null check (state in ('pending_add', 'applied')),
  primary key (guild_id, discord_user_id, role_id)
);

alter table public.discord_guild_rank_roles enable row level security;
alter table public.discord_guild_role_assignments enable row level security;
revoke all on public.discord_guild_rank_roles, public.discord_guild_role_assignments from public, anon, authenticated;
grant select, insert, update, delete on public.discord_guild_rank_roles, public.discord_guild_role_assignments to service_role;

commit;
