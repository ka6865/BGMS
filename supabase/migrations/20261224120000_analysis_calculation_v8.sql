-- 계산 8: 소생·복수·연막 구출을 '기절 후 대응' 하나로 합친다(docs/superpowers/specs/2026-12-24-knock-response-design.md).
-- 추가 전용이다. 계산 7 코드가 그대로 동작하고, 계산 8 결과는 교체 배포 뒤에만 저장된다.
-- 함수 본문에서 버전·열 목록만 바꾼다. 바꿀 문자열이 없으면 실패해 예상하지 못한 정의를 덮어쓰지 않는다.
ALTER TABLE public.global_benchmarks ADD COLUMN IF NOT EXISTS knock_response_credits double precision;
COMMENT ON COLUMN public.global_benchmarks.knock_response_credits IS '[계산 8] 내 기절 후 대응 인정 합계(소생 1, 눕힌 적 처치 1, 같은 기절에서 둘 다 1.5). 솔로와 계산 7 이하는 NULL.';

DO $migration$
DECLARE definition text; updated_definition text;
  fn record;
BEGIN
  -- 1. 텔레메트리 재분석 결과의 계산 8 저장을 허용한다. 이전 버전 1~7 행만 올릴 수 있다(같은 CAS·계정·모집단 검증).
  FOR fn IN SELECT unnest(ARRAY['upgrade_analysis_calculation','upgrade_analysis_calculation_canonical']) AS name LOOP
    SELECT pg_get_functiondef(p.oid) INTO STRICT definition
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname=fn.name;
    updated_definition := replace(replace(definition,
      $old$p_full_result->'calculationVersion' NOT IN ('2'::jsonb,'3'::jsonb,'4'::jsonb,'5'::jsonb,'6'::jsonb,'7'::jsonb)$old$,
      $new$p_full_result->'calculationVersion' NOT IN ('2'::jsonb,'3'::jsonb,'4'::jsonb,'5'::jsonb,'6'::jsonb,'7'::jsonb,'8'::jsonb)$new$),
      $old$NOT IN ('1'::jsonb,'2'::jsonb,'3'::jsonb,'4'::jsonb,'5'::jsonb,'6'::jsonb)$old$,
      $new$NOT IN ('1'::jsonb,'2'::jsonb,'3'::jsonb,'4'::jsonb,'5'::jsonb,'6'::jsonb,'7'::jsonb)$new$);
    IF fn.name = 'upgrade_analysis_calculation' THEN
      updated_definition := replace(updated_definition,
        $old$benchmark.calculation_version NOT IN (1,2,3,4,5,6)$old$,
        $new$benchmark.calculation_version NOT IN (1,2,3,4,5,6,7)$new$);
      -- 새 비교 열도 함께 쓴다. 바꿀 열 목록이 정확히 두 번 없으면 실패한다.
      IF (length(updated_definition) - length(replace(updated_definition, 'eligible_counter_failure_rate, initiative_rate', '')))
        / length('eligible_counter_failure_rate, initiative_rate') <> 2
      THEN RAISE EXCEPTION 'calculation-v8: unexpected benchmark column list'; END IF;
      updated_definition := replace(updated_definition, 'eligible_counter_failure_rate, initiative_rate',
        'eligible_counter_failure_rate, knock_response_credits, initiative_rate');
    END IF;
    IF position($p$'7'::jsonb,'8'::jsonb)$p$ IN updated_definition) = 0
      OR position($p$('1'::jsonb,'2'::jsonb,'3'::jsonb,'4'::jsonb,'5'::jsonb,'6'::jsonb,'7'::jsonb)$p$ IN updated_definition) = 0
      OR (fn.name = 'upgrade_analysis_calculation' AND position('NOT IN (1,2,3,4,5,6,7)' IN updated_definition) = 0)
    THEN RAISE EXCEPTION 'calculation-v8: unexpected % definition', fn.name; END IF;
    EXECUTE updated_definition;
  END LOOP;

  -- 2. 텔레메트리 복구 결과의 계산 버전 provenance에 8을 추가한다.
  SELECT pg_get_functiondef(p.oid) INTO STRICT definition
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.proname='finalize_telemetry_cache_recovery';
  updated_definition := replace(definition,
    $old$'6'::jsonb,'7'::jsonb) AND v_benchmark.calculation_version::text$old$,
    $new$'6'::jsonb,'7'::jsonb,'8'::jsonb) AND v_benchmark.calculation_version::text$new$);
  IF definition = updated_definition THEN RAISE EXCEPTION 'calculation-v8: unexpected recovery function'; END IF;
  EXECUTE updated_definition;
END $migration$;

-- CREATE OR REPLACE는 기존 ACL을 유지한다. 그래도 권한 경계를 다시 고정한다.
REVOKE ALL ON FUNCTION public.upgrade_analysis_calculation(text,text,text,jsonb,jsonb,jsonb,jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upgrade_analysis_calculation(text,text,text,jsonb,jsonb,jsonb,jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.upgrade_analysis_calculation_canonical(text,text,text,jsonb,jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upgrade_analysis_calculation_canonical(text,text,text,jsonb,jsonb) TO service_role;

-- 3. 점수 구간별 비교 평균에 기절 후 대응을 더한다. 기존 열의 순서와 값은 그대로다.
CREATE OR REPLACE VIEW public.benchmark_stats_by_tier_v2
WITH (security_invoker = true)
AS
SELECT
  b.tier,
  b.game_mode,
  b.match_type,
  count(*) AS match_count,
  avg(NULLIF(b.damage, -1::double precision)) AS avg_damage,
  avg(NULLIF(b.kills, -1)) AS avg_kills,
  avg(NULLIF(b.survival_time, -1)) AS avg_survival_time,
  avg(NULLIF(b.duel_win_rate, -1::double precision)) AS avg_duel_win_rate,
  avg(NULLIF(b.initiative_rate, -1::double precision)) AS avg_initiative_rate,
  avg(NULLIF(b.trade_rate, -1::double precision)) AS avg_trade_rate,
  avg(NULLIF(b.revive_rate, -1::double precision)) AS avg_revive_rate,
  avg(NULLIF(b.smoke_rate, -1::double precision)) AS avg_smoke_rate,
  avg(NULLIF(b.pressure_index, -1::double precision)) AS avg_pressure_index,
  avg(NULLIF(b.team_wipes, -1)) AS avg_team_wipes,
  avg(NULLIF(b.reversal_rate, -1::double precision)) AS avg_reversal_rate,
  avg(NULLIF(b.isolation_index, -1::double precision)) AS avg_isolation_index,
  avg(NULLIF(b.min_dist, -1::double precision)) AS avg_min_dist,
  avg(NULLIF(b.counter_latency_ms, -1::double precision)) AS avg_counter_latency_ms,
  avg(NULLIF(b.trade_latency_ms, -1::double precision)) AS avg_trade_latency_ms,
  avg(NULLIF(b.solo_kill_rate, -1)) AS avg_solo_kill_rate,
  avg(NULLIF(b.death_phase, -1)) AS avg_death_phase,
  8::integer AS filter_version,
  1::integer AS population_evidence_version,
  count(*) FILTER (WHERE NULLIF(b.damage, -1::double precision) IS NOT NULL) AS avg_damage_count,
  count(*) FILTER (WHERE NULLIF(b.kills, -1) IS NOT NULL) AS avg_kills_count,
  count(*) FILTER (WHERE NULLIF(b.survival_time, -1) IS NOT NULL) AS avg_survival_time_count,
  count(*) FILTER (WHERE NULLIF(b.duel_win_rate, -1::double precision) IS NOT NULL) AS avg_duel_win_rate_count,
  count(*) FILTER (WHERE NULLIF(b.initiative_rate, -1::double precision) IS NOT NULL) AS avg_initiative_rate_count,
  count(*) FILTER (WHERE NULLIF(b.trade_rate, -1::double precision) IS NOT NULL) AS avg_trade_rate_count,
  count(*) FILTER (WHERE NULLIF(b.revive_rate, -1::double precision) IS NOT NULL) AS avg_revive_rate_count,
  count(*) FILTER (WHERE NULLIF(b.smoke_rate, -1::double precision) IS NOT NULL) AS avg_smoke_rate_count,
  count(*) FILTER (WHERE NULLIF(b.pressure_index, -1::double precision) IS NOT NULL) AS avg_pressure_index_count,
  count(*) FILTER (WHERE NULLIF(b.team_wipes, -1) IS NOT NULL) AS avg_team_wipes_count,
  count(*) FILTER (WHERE NULLIF(b.reversal_rate, -1::double precision) IS NOT NULL) AS avg_reversal_rate_count,
  count(*) FILTER (WHERE NULLIF(b.isolation_index, -1::double precision) IS NOT NULL) AS avg_isolation_index_count,
  count(*) FILTER (WHERE NULLIF(b.min_dist, -1::double precision) IS NOT NULL) AS avg_min_dist_count,
  count(*) FILTER (WHERE NULLIF(b.counter_latency_ms, -1::double precision) IS NOT NULL) AS avg_counter_latency_ms_count,
  count(*) FILTER (WHERE NULLIF(b.trade_latency_ms, -1::double precision) IS NOT NULL) AS avg_trade_latency_ms_count,
  count(*) FILTER (WHERE NULLIF(b.solo_kill_rate, -1) IS NOT NULL) AS avg_solo_kill_rate_count,
  count(*) FILTER (WHERE NULLIF(b.death_phase, -1) IS NOT NULL) AS avg_death_phase_count,
  b.calculation_version,
  avg(b.first_reply_latency_ms) FILTER (WHERE b.first_reply_latency_ms >= 0) AS avg_first_reply_latency_ms,
  count(*) FILTER (WHERE b.first_reply_latency_ms >= 0) AS avg_first_reply_latency_ms_count,
  avg(CASE WHEN b.counter_latency_ms >= 3000 THEN 100::double precision WHEN b.counter_latency_ms >= 0 THEN 0::double precision END) AS avg_counter_failure_rate,
  count(*) FILTER (WHERE b.counter_latency_ms >= 0) AS avg_counter_failure_rate_count,
  avg(b.eligible_first_reply_latency_ms) FILTER (WHERE b.eligible_first_reply_latency_ms >= 0) AS avg_eligible_first_reply_latency_ms,
  count(*) FILTER (WHERE b.eligible_first_reply_latency_ms >= 0) AS avg_eligible_first_reply_latency_ms_count,
  avg(b.eligible_counter_failure_rate) FILTER (WHERE b.eligible_counter_failure_rate BETWEEN 0 AND 100) AS avg_eligible_counter_failure_rate,
  count(*) FILTER (WHERE b.eligible_counter_failure_rate BETWEEN 0 AND 100) AS avg_eligible_counter_failure_rate_count,
  avg(b.knock_response_credits) FILTER (WHERE b.knock_response_credits >= 0) AS avg_knock_response_credits,
  count(*) FILTER (WHERE b.knock_response_credits >= 0) AS avg_knock_response_credits_count
FROM public.global_benchmarks AS b
WHERE b.filter_version = 8
  AND b.population_evidence_version = 1
  AND b.match_type IN ('official', 'competitive')
  AND b.game_mode IN ('solo', 'solo-fpp', 'duo', 'duo-fpp', 'squad', 'squad-fpp')
GROUP BY b.tier, b.game_mode, b.match_type, b.calculation_version;

ALTER VIEW public.benchmark_stats_by_tier_v2 OWNER TO postgres;
GRANT SELECT ON TABLE public.benchmark_stats_by_tier_v2 TO anon, authenticated;
GRANT ALL ON TABLE public.benchmark_stats_by_tier_v2 TO service_role;

-- 4. 팀 비교 기준에 평가 대상 기절과 인정 합계를 더한다.
alter table public.pubg_team_benchmarks
  add column if not exists response_sample_team_matches integer not null default 0 check (response_sample_team_matches >= 0),
  add column if not exists response_assessable_knocks bigint not null default 0 check (response_assessable_knocks >= 0),
  add column if not exists response_credits numeric not null default 0 check (response_credits >= 0);

create or replace function public.refresh_pubg_team_benchmarks()
returns integer
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  refreshed integer;
begin
  with observed as (
    select distinct on (p.platform, p.match_id, p.data->'fullResult'->'squadObservation'->'teamAccountIds')
      case when p.data->'fullResult'->>'gameMode' in ('duo', 'duo-fpp') then 'duo' else 'squad' end as team_mode,
      (p.data->'fullResult'->>'calculationVersion')::integer as calculation_version,
      (p.data->'fullResult'->'squadObservation'->>'version')::integer as observation_version,
      p.data->'fullResult'->'squadObservation' as observation
    from public.processed_match_telemetry as p
    where p.data->'fullResult'->'squadObservation'->>'status' = 'observed'
      and p.data->'fullResult'->>'gameMode' in ('duo', 'duo-fpp', 'squad', 'squad-fpp')
      and p.data->'fullResult'->>'calculationVersion' ~ '^[0-9]+$'
      and p.data->'fullResult'->'squadObservation'->>'version' ~ '^[0-9]+$'
    order by p.platform, p.match_id, p.data->'fullResult'->'squadObservation'->'teamAccountIds', p.updated_at desc
  ), totals as (
    select team_mode, calculation_version, observation_version,
      count(*)::integer as sample_team_matches,
      sum((observation->>'knocks')::bigint) as knocks,
      sum((observation->>'revives')::bigint) as revives,
      sum((observation->>'tradeKills')::bigint) as trade_kills,
      sum((observation->>'tradeLatencyTotalMs')::bigint) as trade_latency_total_ms,
      -- 연막 구출은 관측이 완전한 경기만 따로 센다(null 은 측정 불가).
      count(*) filter (where observation->>'smokeRescues' is not null)::integer as smoke_sample_team_matches,
      coalesce(sum((observation->>'knocks')::bigint) filter (where observation->>'smokeRescues' is not null), 0) as smoke_knocks,
      coalesce(sum((observation->>'smokeRescues')::bigint), 0) as smoke_rescues,
      -- 잡을 수 있었던 기절은 값이 기록된 경기만 센다(이전 분석·거리 누락은 null).
      count(*) filter (where observation->>'eligibleKnocks' is not null and observation->>'eligibleTradeKills' is not null)::integer as tradeable_sample_team_matches,
      coalesce(sum((observation->>'eligibleKnocks')::bigint) filter (where observation->>'eligibleTradeKills' is not null), 0) as tradeable_knocks,
      coalesce(sum((observation->>'eligibleTradeKills')::bigint) filter (where observation->>'eligibleKnocks' is not null), 0) as tradeable_trade_kills,
      -- 기절 후 대응은 계산 8 관측(knockResponse)이 있는 경기만 센다.
      count(*) filter (where jsonb_typeof(observation->'knockResponse'->'assessable') = 'number')::integer as response_sample_team_matches,
      coalesce(sum((observation->'knockResponse'->>'assessable')::bigint), 0) as response_assessable_knocks,
      coalesce(sum((observation->'knockResponse'->>'credits')::numeric), 0) as response_credits
    from observed
    group by team_mode, calculation_version, observation_version
  )
  insert into public.pubg_team_benchmarks as b (team_mode, calculation_version, observation_version, sample_team_matches,
    knocks, revives, trade_kills, trade_latency_total_ms, smoke_sample_team_matches, smoke_knocks, smoke_rescues,
    tradeable_sample_team_matches, tradeable_knocks, tradeable_trade_kills,
    response_sample_team_matches, response_assessable_knocks, response_credits, refreshed_at)
  select team_mode, calculation_version, observation_version, sample_team_matches,
    knocks, revives, trade_kills, trade_latency_total_ms, smoke_sample_team_matches, smoke_knocks, smoke_rescues,
    tradeable_sample_team_matches, tradeable_knocks, tradeable_trade_kills,
    response_sample_team_matches, response_assessable_knocks, response_credits, now()
  from totals
  on conflict (team_mode, calculation_version, observation_version) do update set
    sample_team_matches = excluded.sample_team_matches, knocks = excluded.knocks, revives = excluded.revives,
    trade_kills = excluded.trade_kills, trade_latency_total_ms = excluded.trade_latency_total_ms,
    smoke_sample_team_matches = excluded.smoke_sample_team_matches, smoke_knocks = excluded.smoke_knocks,
    smoke_rescues = excluded.smoke_rescues, tradeable_sample_team_matches = excluded.tradeable_sample_team_matches,
    tradeable_knocks = excluded.tradeable_knocks, tradeable_trade_kills = excluded.tradeable_trade_kills,
    response_sample_team_matches = excluded.response_sample_team_matches,
    response_assessable_knocks = excluded.response_assessable_knocks, response_credits = excluded.response_credits,
    refreshed_at = excluded.refreshed_at;
  get diagnostics refreshed = row_count;
  return refreshed;
end;
$$;

revoke all on function public.refresh_pubg_team_benchmarks() from public, anon, authenticated;
grant execute on function public.refresh_pubg_team_benchmarks() to service_role;
