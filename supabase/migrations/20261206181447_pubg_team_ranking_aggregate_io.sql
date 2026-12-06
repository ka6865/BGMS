set lock_timeout = '3s';

-- Team aggregates touch a small observation inside a large toasted telemetry document.
-- An index scan can skip reading the toasted data of ineligible rows.
create index if not exists processed_match_telemetry_team_observation_idx
  on public.processed_match_telemetry (
    platform,
    match_id,
    (data->'fullResult'->'squadObservation'->'teamAccountIds'),
    updated_at desc
  )
  where data->'fullResult'->'squadObservation'->>'status' = 'observed'
    and data->'fullResult'->>'gameMode' in ('duo', 'duo-fpp', 'squad', 'squad-fpp')
    and data->'fullResult'->>'calculationVersion' ~ '^[0-9]+$'
    and data->'fullResult'->'squadObservation'->>'version' ~ '^[0-9]+$';

-- Keep the 10-second scheduler's candidate scan on ranking rows, not the whole response cache.
create index if not exists pubg_response_cache_rankings_refresh_idx
  on public.pubg_response_cache (updated_at)
  where cache_key like 'rankings:v2:%' and payload ? 'params';

reset lock_timeout;
