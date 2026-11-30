-- 계산 7: 고립 지수를 가장 가까운 생존 아군 거리 기준(0~5)으로 재고, 교전·기절 순간 고립을 실제 시점 값으로 기록한다
-- (docs/specs/2026-12-01-isolation-index-v7.md).
-- 텔레메트리가 필요한 변경이라 저장 데이터 기반 보정은 없다. 새 분석과 텔레메트리 재분석만 계산 7로 저장한다.
-- 함수 본문에서 버전 목록만 바꾼다. 바꿀 문자열이 없으면 실패해 예상하지 못한 정의를 덮어쓰지 않는다.

DO $migration$
DECLARE definition text; updated_definition text;
  fn record;
BEGIN
  -- 1. 텔레메트리 재분석 결과의 계산 7 저장을 허용한다. 이전 버전 1~6 행만 올릴 수 있다(같은 CAS·계정·모집단 검증).
  FOR fn IN SELECT unnest(ARRAY['upgrade_analysis_calculation','upgrade_analysis_calculation_canonical']) AS name LOOP
    SELECT pg_get_functiondef(p.oid) INTO STRICT definition
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname=fn.name;
    updated_definition := replace(replace(definition,
      $old$p_full_result->'calculationVersion' NOT IN ('2'::jsonb,'3'::jsonb,'4'::jsonb,'5'::jsonb,'6'::jsonb)$old$,
      $new$p_full_result->'calculationVersion' NOT IN ('2'::jsonb,'3'::jsonb,'4'::jsonb,'5'::jsonb,'6'::jsonb,'7'::jsonb)$new$),
      $old$NOT IN ('1'::jsonb,'2'::jsonb,'3'::jsonb,'4'::jsonb,'5'::jsonb)$old$,
      $new$NOT IN ('1'::jsonb,'2'::jsonb,'3'::jsonb,'4'::jsonb,'5'::jsonb,'6'::jsonb)$new$);
    IF fn.name = 'upgrade_analysis_calculation' THEN
      updated_definition := replace(updated_definition,
        $old$benchmark.calculation_version NOT IN (1,2,3,4,5)$old$,
        $new$benchmark.calculation_version NOT IN (1,2,3,4,5,6)$new$);
    END IF;
    IF position($p$'6'::jsonb,'7'::jsonb)$p$ IN updated_definition) = 0
      OR position($p$('1'::jsonb,'2'::jsonb,'3'::jsonb,'4'::jsonb,'5'::jsonb,'6'::jsonb)$p$ IN updated_definition) = 0
      OR (fn.name = 'upgrade_analysis_calculation' AND position('NOT IN (1,2,3,4,5,6)' IN updated_definition) = 0)
    THEN RAISE EXCEPTION 'calculation-v7: unexpected % definition', fn.name; END IF;
    EXECUTE updated_definition;
  END LOOP;

  -- 2. 텔레메트리 복구 결과의 계산 버전 provenance에 7을 추가한다.
  SELECT pg_get_functiondef(p.oid) INTO STRICT definition
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.proname='finalize_telemetry_cache_recovery';
  updated_definition := replace(definition,
    $old$v_processed.data #> '{fullResult,calculationVersion}' IN ('2'::jsonb,'3'::jsonb,'4'::jsonb,'5'::jsonb,'6'::jsonb) AND v_benchmark.calculation_version::text$old$,
    $new$v_processed.data #> '{fullResult,calculationVersion}' IN ('2'::jsonb,'3'::jsonb,'4'::jsonb,'5'::jsonb,'6'::jsonb,'7'::jsonb) AND v_benchmark.calculation_version::text$new$);
  IF definition = updated_definition THEN RAISE EXCEPTION 'calculation-v7: unexpected recovery function'; END IF;
  EXECUTE updated_definition;
END $migration$;

-- CREATE OR REPLACE는 기존 ACL을 유지한다. 그래도 권한 경계를 다시 고정한다.
REVOKE ALL ON FUNCTION public.upgrade_analysis_calculation(text,text,text,jsonb,jsonb,jsonb,jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upgrade_analysis_calculation(text,text,text,jsonb,jsonb,jsonb,jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.upgrade_analysis_calculation_canonical(text,text,text,jsonb,jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upgrade_analysis_calculation_canonical(text,text,text,jsonb,jsonb) TO service_role;
