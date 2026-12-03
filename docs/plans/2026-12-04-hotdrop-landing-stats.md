# 핫드랍 착지 통계 재설계

- 작성일: 2026-12-04
- 기준 커밋: `origin/main` 31c6b5c6
- 상태: 작업 단위 1·2 구현
- 작업 worktree: `ka6865/hotdrop-landing-stats`

## 1. 목표

지도 핫드랍을 "랭커 몇 판의 착지 격자"에서 "BGMS가 분석한 경기 전체의 지역별 착지 결과"로 바꾼다.

- 지역(POI)별로 착지 수, 착지 비율, 3분 내 사망률, 평균 생존 시간, 평균 팀 순위, 팀 치킨률을 보여준다.
- 사용자는 맵, 시즌, 경쟁전/일반전, 솔로/듀오/스쿼드, 1인칭/3인칭으로 나눠 본다.
- 플랫폼(Steam/카카오)별로 나눠 저장하고, 화면 기본값은 두 플랫폼 통합으로 보여준다. 필터로 플랫폼별로도 볼 수 있다.
- PUBG API 호출을 추가하지 않는다.

## 2. 현재 상태와 문제

| 항목 | 현재 (`lib/hotdrop/runHotdropCollection.ts`) |
| --- | --- |
| 수집원 | Steam 샤드 `squad-fpp` 리더보드 상위 랭커의 최근 경기 |
| 수집량 | daily-tasks가 설정값을 넘기지 않아 기본값(랭커 1명, 실행당 최대 3경기)으로 하루 1회 |
| 저장 | `hotdrop_heatmap(map_name, season, grid_x, grid_y, px, py, count)`, 256×256 격자 착지 수 |
| 갱신 | `upsert_hotdrop_counts(text)` RPC 원자적 누적, 시즌이 바뀌면 이전 시즌 삭제 |
| 화면 | `app/api/pubg/hotdrop/route.ts` → `components/map/HotDropLayer.tsx` 열지도, 필터 없음 |

문제점:

- 표본이 하루 3경기 수준이고 Steam·FPP·랭커로 치우쳐 있다. 카카오와 TPP 유저는 반영되지 않는다.
- 착지 수만 있고 결과(생존·사망·순위)가 없어 "어디가 위험하고 어디가 유리한가"를 답하지 못한다.
- 모드 구분이 없다.

## 3. 수집원: 분석 파이프라인 재사용

`app/api/pubg/match/route.ts`는 사용자가 검색한 경기를 분석할 때 경기 속성(`matchAttr`), `rosters`, `participants`와 로비 전원의 `LogParachuteLanding`을 담은 원본 텔레메트리를 받는다. 분석용 `telData`에는 `filterTelemetryEvents`가 제거한 `character.zone`이 빠져 있다.

- 이 시점에서 착지 집계를 만들면 PUBG API 호출이 늘지 않는다.
- 검색 대상은 Steam과 카카오, 모든 모드를 포함한다.
- 일반 원본 다운로드가 경기와 계정 검증을 통과한 시점에 `LogMatchStart`와 `LogParachuteLanding`에서 필요한 필드만 추린다. `reanalyzeAndSave`의 `engine.run` 직후, `writeSharedTelemetrySource`와 같은 신선한 원본 조건으로 `after()`를 예약한다. RPC 실패는 분석 응답과 격리한다.
- 시즌 조회나 RPC가 실패하면 경고를 남긴다. 분석 원본이 이미 저장된 경기는 저장본 재사용 시 집계를 재시도하지 않으므로 표본에서 빠질 수 있다.
- 같은 경기를 여러 사람이 검색할 수 있으므로 경기 단위로 한 번만 반영한다(5절).

반영하지 않는 경우:

- `recovery` 모드와 저장본 재사용 경로. 신선한 원본 텔레메트리를 받은 일반 분석일 때만 반영한다. 재분석·복구 때문에 같은 경기를 다시 세지 않기 위해서다.
- 사용자 지정 경기, 이벤트 모드, 아케이드·TDM 등 비표준 경기. `lib/pubg-analysis/matchEligibility.ts`의 `evaluateMatchEligibility` 기준을 재사용한다.
- `matchType`이 `official`/`competitive`가 아닌 경기(`normalizeBenchmarkMatchType`).
- 분석 코드의 `MAP_IDS`와 `MAP_SIZES`로 식별할 수 없는 맵. 파라모·카라킨·헤이븐은 분석 코드의 ID와 크기를 사용해 집계한다.

### 표본 성격

검색된 경기만 들어가므로 무작위 표본이 아니다. 대신 한 경기의 로비 전원(최대 100명)의 착지를 쓰므로 검색한 사람 한 명의 성향에 묶이지 않는다. 화면에 "BGMS에서 분석된 경기의 로비 전체 기준"이라고 적는다.

## 4. 착지 한 건의 계산

입력은 원본에서 추린 착지·경기 시작 이벤트, `matchAttr`, `rosters`, `participants`다.

1. `LogParachuteLanding` 중 계정의 **첫 착지**만 쓴다. 블루칩 재투입 뒤의 착지는 초반 낙하 선택이 아니므로 뺀다.
2. 봇 제외: `accountId`가 `ai.`로 시작하면 뺀다(`lib/pubg-analysis/matchReport.ts`의 `isBotActor`와 같은 규칙).
3. 좌표: 텔레메트리 cm 좌표를 미터로 바꾼다(맵 8km 기준 0~8192).
4. 지역 판정:
   - 1순위: 이벤트의 `character.zone` 첫 값(PUBG가 붙인 지역 ID).
   - 2순위: zone이 비거나 지역 ID 형식에 맞지 않으면 `lib/learn/dailyPlaces.ts`의 중심 좌표·반경을 사용한다. 반경 안에 든 경우에만 지역을 부여한다.
   - 둘 다 없으면 `open`(들판)으로 센다.
   - 저장은 지역 ID(소문자, 예: `pochinki`)로 하고, 한글 이름은 화면에서 `PLACE_NAMES`로 바꾼다. 지역 ID 매핑과 반경 판정은 `dailyPlaces.ts`에서 공용 함수로 꺼내 재사용한다.
5. 결과 지표(참가자 `stats`와 `rosters` 사용, 텔레메트리 재해석 없음):
   - `time_survived_s`는 `stats.timeSurvived`를 초 단위 정수로 반올림해 누적한다.
   - `early_death`는 사망했고(`deathType !== "alive"`) `0 ≤ timeSurvived - 착지 시각 ≤ 180초`면 센다. 반올림 전 값과 `LogMatchStart` 대비 상대 착지 시각을 사용한다.
   - `team_place`: 소속 roster의 `stats.rank`(없으면 참가자 `winPlace`)
   - `team_won`: `team_place === 1`

경기 시작 시각을 확인할 수 없거나 착지 좌표·참가자 생존 시간·순위가 유효하지 않으면 집계에서 제외한다.

알려진 한계: 블루칩 재투입이 있는 경기에서 `timeSurvived`는 마지막 생존 기준이라, 착지 직후 죽었다가 부활한 경우가 `early_death`로 잡히지 않을 수 있다. 첫 버전은 이 한계를 문서화하고, 필요하면 `LogPlayerKillV2`의 첫 사망 시각으로 바꾼다.

## 5. 저장 구조

원본 착지 행은 저장하지 않는다. 경기당 최대 100행이 쌓이면 DB 용량 부담이 커서 집계만 둔다.

### 5.1 `hotdrop_poi_stats` (집계)

| 컬럼 | 타입 | 설명 |
| --- | --- | --- |
| `season` | text | PUBG 시즌 ID |
| `platform` | text | `steam` / `kakao` |
| `map_name` | text | `erangel` 등 분석 코드의 맵 ID |
| `match_type` | text | `official`(일반) / `competitive`(경쟁) |
| `team_size` | smallint | 1 / 2 / 4 |
| `perspective` | text | `fpp` / `tpp` |
| `poi` | text | 지역 ID 또는 `open` |
| `landings` | integer | 착지 수 |
| `early_deaths` | integer | 3분 내 사망 수 |
| `survival_s_sum` | bigint | 생존 시간 합계(초) |
| `team_place_sum` | bigint | 팀 순위 합계 |
| `team_wins` | integer | 착지한 사람 기준 팀 치킨 수 |
| `px_sum`, `py_sum` | double precision | 지도 표시용 착지 좌표 합계(평균 위치 계산) |
| `updated_at` | timestamptz | |

- 기본키: `(season, platform, map_name, match_type, team_size, perspective, poi)`
- 평균과 비율은 조회 시 합계 ÷ `landings`로 계산한다.
- 착지 비율은 같은 필터 조합의 전체 `landings` 합으로 나눈다.
- `gameMode` → `team_size`·`perspective` 변환: `solo`/`duo`/`squad` + `-fpp` 접미사. 그 밖의 값은 반영하지 않는다.

### 5.2 `hotdrop_ingested_matches` (중복 방지)

| 컬럼 | 타입 |
| --- | --- |
| `match_id` | text, 기본키 |
| `season` | text |
| `ingested_at` | timestamptz |

- 같은 경기를 두 번 세지 않는다. 시즌이 지나면 정리 대상이다.
- 키는 `match_id`만 쓴다. 한 경기는 한 플랫폼에만 속하고 PUBG 경기 ID는 샤드 간에 겹치지 않는다. 경기의 플랫폼은 분석 요청의 `platform` 값을 쓴다.

### 5.3 RPC `ingest_hotdrop_match(match_id text, season text, rows text)`

- `SECURITY DEFINER`, `search_path = ''`, `service_role`만 실행. 기존 `upsert_hotdrop_counts`와 같은 패턴.
- 한 트랜잭션에서 `hotdrop_ingested_matches`에 `INSERT ... ON CONFLICT DO NOTHING`을 한다. 새로 들어간 경우에만 집계 행을 누적한다. 동시 요청 두 개가 같은 경기를 넣어도 한 번만 반영된다.
- 입력 검증은 기존 RPC처럼 JSON 형식, 문자열 타입·길이·패턴, 숫자 범위, 중복 키를 확인한다. 집계 행과 전체 착지 수는 각각 경기당 최대 100개다.
- 운영 Supabase의 safeupdate 때문에 WHERE 없는 UPDATE/DELETE를 쓰지 않는다.

### 5.4 RLS와 공개 범위

- `hotdrop_poi_stats`: 집계 공개 데이터이므로 `anon` SELECT 허용(현재 `hotdrop_heatmap`과 같은 정책).
- `hotdrop_ingested_matches`는 비공개이며 RPC에서 경기 ID를 기록한다.
- `hotdrop_current_season`은 서비스 역할에서 조회하고 기록한다.

### 5.5 시즌

- 분석 경로에는 현재 시즌을 아는 공용 캐시가 없다(`lib/pubg/encounterPage.server.ts`가 요청마다 `seasons`를 조회하는 정도). 분석 요청마다 시즌 API를 부르지 않도록 작은 테이블 `hotdrop_current_season(season, observed_at)`을 둔다.
  - daily-tasks의 기존 핫드랍 단계에서 `/seasons` 응답의 시즌과 관측 시각을 시즌 ID 기준으로 갱신한다. 7절 4단계에서 랭커 수집을 끈 뒤에도 시즌 기록은 유지한다.
  - 현재 시즌 기록은 `runHotdropCollection.ts`에서 기존 시즌 응답을 재사용한다. DB에서 시즌 기록 오류를 반환하면 기존 열지도 수집을 마친 뒤 작업 실패로 보고한다.
  - 수집 시 가장 최근에 관측한 시즌을 읽고 서버 메모리에 5분간 캐시한다. 아직 시즌이 기록되지 않았으면 집계를 건너뛴다.
- 첫 버전은 경기일 기준 시즌을 판정하는 대신 수집 시점에 알려진 현재 시즌을 사용한다. 시즌 전환 직후 갱신 전의 경기와 늦게 분석된 이전 시즌 경기는 시즌이 다르게 분류될 수 있다.
- 이전 시즌 데이터의 보관 방침 초안은 한 시즌이다. 화면의 시즌 선택에 "지난 시즌"을 남기기 위해서다. 작업 단위 1·2에서는 새 집계의 정리 작업을 도입하지 않는다.

## 6. API와 화면

### 6.1 `GET /api/pubg/hotdrop`

- 파라미터: `mapName`, `season`(생략 시 현재), `platform`(`all`/`steam`/`kakao`, 기본 `all`), `matchType`(`all`/`official`/`competitive`), `teamSize`(`all`/`1`/`2`/`4`), `perspective`(`all`/`fpp`/`tpp`).
- `all`은 해당 차원을 합산한다. 합산은 서버에서 `GROUP BY poi`로 한다.
- 응답: 지역별 `{ poi, landings, share, earlyDeathRate, avgSurvivalS, avgTeamPlace, teamWinRate, x, y, sampleOk }`, 전체 표본 수, 시즌, 집계 기준 문구.
- 데이터가 없는 필터 조합(예: 경쟁전 솔로)은 `available: false`와 사유를 돌려준다.
- 캐시는 기존과 같이 `s-maxage=3600`.
- 입력값은 허용 목록으로 검증한다.
- 기존 열지도 응답은 전환 기간 동안 유지한다(7절).

### 6.2 화면 (`components/map/HotDropLayer.tsx` 확장)

- 지도: 지역 평균 위치에 원을 그린다. 크기는 착지 수, 색은 3분 내 사망률.
- 목록: 착지 많은 순 표. 정렬은 착지 수, 3분 내 사망률, 평균 생존, 팀 치킨률로 바꿀 수 있다. 모바일은 바텀시트에 둔다.
- 필터: 플랫폼(기본 통합), 경쟁/일반, 솔로/듀오/스쿼드, 1인칭/3인칭. 데이터가 없는 조합은 비활성화한다.
- 표본 표시: 지역마다 착지 수를 함께 쓴다. 최소 표본(초안: 지역당 30착지) 미만이면 비율 대신 "표본 부족"을 표시하고 정렬에서 뒤로 보낸다.
- 기준 문구: 시즌, 마지막 갱신 시각, "BGMS에서 분석된 경기의 로비 전체 기준, 봇 제외".

## 7. 전환 계획

1. 새 테이블·RPC migration과 수집 코드를 배포한다. 화면은 그대로 둔다.
2. 운영에서 하루 이상 쌓인 표본 수를 맵·모드별로 확인한다.
3. 표본이 충분한 맵부터 새 화면을 켠다. 기존 열지도는 "착지 밀도" 보기로 남긴다. 새 데이터의 평균 위치와 지역 원으로 대체할 수 있으면 제거한다.
4. 새 데이터가 안정되면 daily-tasks의 `Run Hotdrop Collection` 단계를 끄고, `runHotdropCollection.ts`·`hotdrop_heatmap`의 정리 여부를 따로 결정한다.

## 8. 작업 단위

| PR | 내용 | 검증 |
| --- | --- | --- |
| 1 | migration(`hotdrop_poi_stats`, `hotdrop_ingested_matches`, `hotdrop_current_season`, `ingest_hotdrop_match`), daily-tasks 시즌 기록 단계, `scripts/verify_migrations_local.sh`의 `MIGRATIONS` 배열, `tests/fixtures/migration-check/` 시나리오 | `npm run verify:migrations` |
| 2 | 착지 추출 순수 함수(`lib/hotdrop/landingStats.ts`), `dailyPlaces.ts` 지역 판정 공용화, match route `after()` 연결 | 단위 테스트, `npm run verify:core`, `npm run verify:analysis` |
| 3 | API 필터 확장, `HotDropLayer` 지역 원·목록·필터 | `npm run test:unit`, `bgms-frontend-qa` 375/390/430/데스크톱 |
| 4 | 사녹·비켄디·데스턴 중심 좌표·반경 계산 스크립트, `PLACE_CENTERS`·`PLACE_NAMES` 추가(11절) | 단위 테스트, 수집된 `poi` 목록과 대조 |
| 5 | 사녹 지도 타일 추가(이미지 출처 확정 후) | `bgms-frontend-qa` 지도 화면 |
| 6 | 기존 랭커 수집 중단 | daily-tasks 수정 검토 |

PR 1·2는 같은 배포에 묶고, 화면(PR 3)은 표본이 쌓인 뒤 배포한다.

## 9. 테스트 기준

- 착지 추출: 첫 착지만, 봇 제외, zone 우선·좌표 대체·`open`, 3분 경계(180초 포함/초과), 생존자는 `early_death` 아님, 블루칩 재투입 착지 무시.
- 모드 변환: 6개 `gameMode`의 `team_size`·`perspective` 변환, 비표준 값과 비표준 `matchType`은 제외.
- 중복 방지: 같은 `match_id` 두 번 호출 시 집계가 한 번만 늘어난다(migration 시나리오 SQL).
- 반영 제외 경로: recovery, 저장본 재사용, 비표준 경기에서는 RPC를 호출하지 않는다.
- 실패 격리: RPC 실패가 분석 응답 상태 코드와 본문을 바꾸지 않는다.
- 저장 계약: `RESULT_VERSION`, `ANALYSIS_CALCULATION_VERSION`, `TELEMETRY_VERSION` 불변. 분석 결과 형식을 바꾸지 않는다.

## 10. 결정된 사항과 남은 질문

결정됨(2026-12-04):

- 수집원을 분석 파이프라인으로 바꾼다.
- 경쟁/일반, 솔로/듀오/스쿼드, 1인칭/3인칭으로 모두 수집해 필터로 나눈다.
- 플랫폼별로 저장하고, 화면 기본값은 통합으로 보되 플랫폼별로도 볼 수 있게 한다.

남은 질문:

- 최소 표본 기준(초안 30착지)과 3분 기준을 그대로 쓸지.
- 사녹 지도 이미지 출처: 11절 참고.
- 원본에서 착지와 경기 시작에 필요한 필드를 고르는 순회와 `after()` 집계가 운영 함수 실행 시간에 미치는 영향은 배포 뒤 확인한다.
- 지난 시즌 보관 기간(초안 한 시즌).

## 11. 사녹·비켄디·데스턴 지원

PR4 시작 시 `lib/learn/dailyPlaces.ts`의 중심 좌표(`PLACE_CENTERS`)와 한글 지명(`PLACE_NAMES`)은 에란겔·미라마·론도·태이고만 지원했다. 지도 타일은 `public/tiles/`에 Vikendi·Deston은 있고 Sanhok은 없다.

### 11.1 중심 좌표: 수집 데이터로 만든다

- 착지 이벤트의 `character.zone`으로 지역이 붙은 경우, 집계 행의 `px_sum`·`py_sum`이 그대로 지역의 평균 착지 위치가 된다. 사녹·비켄디·데스턴도 수집이 쌓이면 중심 좌표가 자동으로 나온다.
- 반경은 집계로는 알 수 없다. 기존 `PLACE_CENTERS`를 만든 방식(zone이 하나만 붙은 위치 기록의 중앙값과 90% 거리)을 스크립트로 만들어 세 맵의 저장된 텔레메트리 표본으로 한 번 계산한다. 그 결과를 `PLACE_CENTERS`에 추가한다.
- zone이 비어 좌표로 판정해야 하는 착지는 좌표 추가 전까지 `open`으로 센다. 좌표를 추가한 뒤에도 과거 행은 다시 분류하지 않는다(원본 행을 저장하지 않으므로). 화면의 `open` 비율로 영향 크기를 확인한다.

### 11.2 한글 지명

세 맵의 zone ID 목록은 수집된 `poi` 값에서 뽑는다. 한글 이름을 `PLACE_NAMES`에 추가하고, 이름이 없는 ID는 원래 ID를 그대로 보여준다(현재 `dailyPlaceLabel` 동작).

### 11.3 사녹 지도 이미지

- 사녹은 타일이 없어 지도 화면 자체가 없다. 핫드랍 표시와 별개로 지도 이미지를 구해 다른 맵과 같은 타일 구조(`public/tiles/<Map>/<z>/...`)로 만들어야 한다.
- 이미지 출처: PUBG 공식 개발자 리소스 저장소 `pubg/api-assets`의 `Assets/Maps/Sanhok_Main_No_Text_High_Res.png`(Git LFS, 약 76MB). 다른 맵 타일과 같은 출처를 쓰는 것으로 정했다(2026-12-04). 리마스터 이후 지형과 맞는지는 실제 텔레메트리 좌표를 겹쳐 확인한다. 출처가 정해지면 기존 맵 타일과 같은 해상도·좌표계(맵 크기 4km, 0~4096m)로 맞추고, 지도 목록과 `MapShell` 맵 ID 매핑에 사녹을 추가한다.
- 수집과 집계는 이미지와 무관하게 먼저 시작한다. 사녹 화면은 이미지가 준비된 뒤 켠다.

### 11.4 PR4 산출 기록

`04331812`에서 기존 방식과 표본 기간을 확인했다. 스크립트는 `LogMatchStart.mapName`으로 맵을 식별하고, `LogPlayerPosition`의 단일 zone과 맵 범위 내 좌표를 모은다. cm를 m로 바꿔 축별 중앙값을 구하고, 그 점에서 잰 거리의 90번째 백분위수(오름차순 `ceil(n × 0.9)`번째)를 반경으로 쓴다. 반경이 1km 초과이거나 반올림 후 0m인 항목은 제외한다. [랭커 경기 해설 PR #454](https://github.com/ka6865/BGMS/pull/454)

```bash
npx tsx scripts/derive_place_centers.ts tmp/telemetry-samples/*.json
```

입력은 경기별 PUBG 텔레메트리 이벤트 배열이다. 출력에는 맵별 경기 수와 zone별 `[x, y, 반경]`, 위치 기록 수, 관측 경기 수가 들어간다. 분석용 R2 보관본은 zone이 제거된 상태라, 운영 DB 경기 목록 및 R2 보관 경기 메타데이터나 PUBG API로 자산을 식별한 뒤 PUBG CDN에 저장된 원본을 읽었다. 원본의 `LogMatchDefinition`과 `LogMatchStart`로 경기 ID·플랫폼·맵을 대조했다. 운영 DB·R2 조회는 읽기 전용으로 수행했다. [PUBG 텔레메트리 문서](https://documentation.pubg.com/en/telemetry.html), [PUBG 표본 문서](https://documentation.pubg.com/en/samples-endpoint.html)

| 맵 | 표본의 경기 시작일 (UTC) | 표본 출처 | 경기 수 | 단일 zone 위치 수 | 추가 지역 |
| --- | --- | --- | ---: | ---: | ---: |
| 사녹 | 2026-12-03 | 운영 `pubg_player_matches` 최근 일반전 (Steam 13, Kakao 3) | 16 | 40,634 | 22 |
| 비켄디 | 2026-12-03 | 운영 `pubg_player_matches` 최근 일반전 (Steam) | 16 | 43,329 | 12 |
| 데스턴 | 2026-11-25~28 | Steam 일반전, 운영 `pubg_player_matches` 1경기와 공식 `/samples` 18경기 | 19 | 35,345 | 19 |
| 에란겔 대조 | 2026-12-03 | 운영 `pubg_player_matches` 최근 Steam 일반전 13경기·경쟁전 3경기 | 16 | 47,743 | 기존 25곳과 대조 |

- 최초 좌표에 사용된 2026-10-28~11-09 발행 경기 16건은 원본 조회 시 403 또는 404였다. 별도 에란겔 표본에서 기존 ID 25개를 모두 찾았으며 새 중심 25개가 모두 기존 반경 안에 있었다. 중심 간 거리 차이는 중앙값 51m·최대 306m(`myltapower`), 반경 차이는 중앙값 34m·최대 127m(`georgopol`)였다. 포친키는 기존 `[3636, 4069, 172]`에서 재계산 `[3642, 4063, 192]`로 나왔다.
- 비켄디 `coalmine`(4,333m)과 `kranik`(3,315m)은 1km 상한으로 중심 목록에서 제외했다. 데스턴 `tenforts`는 1경기, `windfarm`과 사녹 `mongnai`는 2경기에만 나와 반경 편향 가능성이 있다.
- 2026-12-04 KST 운영 `hotdrop_poi_stats`에서 세 맵의 행은 0건이었다. 표본 원본의 `LogParachuteLanding` 첫 zone은 사녹 7종·비켄디 10종·데스턴 8종이었으며, 모두 좌표 목록에 있었다. 운영 `poi`와 `open` 비율은 집계가 쌓인 뒤 대조할 수 있다.
- 데일리 브리핑 착지 문구와 교전 제목은 좌표 판정 결과를 표시한다. 핫드랍은 착지 zone이 비어 있을 때 반경 안의 ID를 사용한다.

한글명은 제작사 또는 배급사의 한국어 자료에서 확인한 표기를 사용했다. 사녹의 `quarry`와 `ruins`는 기존 공용 표기인 ‘채석장’과 ‘유적’을 사용한다. 데스턴의 `lipton`과 `ripton`은 원본에서 서로 다른 ID로 기록되므로 각각 보존했다. [사녹 업데이트 13.1](https://blog.krafton.com/5732/), [업데이트 15.1](https://blog.krafton.com/5819/), [업데이트 18.1](https://blog.krafton.com/5994/), [사녹 바나나 농장 이벤트](https://pubg.com/ko/events/notice/7981), [비켄디 개발자 Q&A](https://pubg.com/ko/news/70), [업데이트 21.2](https://blog.krafton.com/6229/), [데스턴 출시](https://blog.krafton.com/6052/), [데스턴 지역 소개](https://blog.krafton.com/6120/)

한글 표기 미확정 ID는 아래와 같다.

- 사녹 `bantai`, `campbravo`, `campcharlie`, `hatinh`, `kampong`, `khao`, `lawaki`, `mongnai`, `nakham`, `painan`, `sahmee`, `tambang`, `tatmok`
- 비켄디 `coalmine`, `dekamesto`, `kranik`, `laveni`, `lumberyard`, `naros`, `naznova`, `pavilka`, `trika`
- 데스턴 `assembly`, `barclift`, `buxley`, `cavala`, `constructionsite`, `elkoro`, `holstonmeadows`, `lipton`, `losacros`, `sancarna`, `tenforts`, `turrita`, `windfarm`
