insert into public.pubg_player_cache (id, nickname, lower_nickname, platform) values
  ('account.discord-legacy', 'LegacyDiscord', 'legacydiscord', 'steam');

insert into public.discord_user_links (discord_user_id, pubg_nickname, pubg_platform, created_at) values
  ('10000000000000001', 'LegacyDiscord', 'steam', '2026-01-01'),
  ('10000000000000002', ' legacydiscord ', 'steam', '2026-02-01'),
  ('10000000000000003', 'NoCacheDiscord', 'steam', '2026-01-01');
