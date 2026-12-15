# 웹 전적 수집 안정화 (2026-12-15)

PUBG 키 한도 상향 심사 중에 웹·앱 갱신이 같은 한도를 나눠 쓰는 상황을 정리했다. 앱 API 응답 형식은 바꾸지 않았다.

## 바뀐 동작

### 1. 갱신 중복 억제와 한도 배분 (`app/api/pubg/player/route.ts`)

- 웹·앱·자동 갱신은 기존과 같이 `refresh:<platform>:<소문자 닉네임>` 잠금(60초)을 함께 쓴다.
- 수동 갱신(`refresh=true`)이 잠금과 겹치고 저장된 전적이 있으면, 이제 429 대신 저장된 전적과 `retryAfterSeconds: 60`을 200으로 준다. 다른 화면이 방금 갱신했거나 갱신 중이므로 PUBG를 다시 부르지 않는다. 저장된 전적이 없으면 기존 429 응답을 유지한다.
- 한도 판단은 `pubg_api_status`의 최근 헤더 기록(`X-Ratelimit-Remaining`, `X-Ratelimit-Reset`)을 쓴다(`lib/pubg/playerQuota.server.ts`). reset이 지난 기록과 읽기 실패는 제한 없음으로 본다.
  - 자동 갱신(`refresh=auto`)은 기본 조회 4회와 수동 여유분 4회를 합쳐 잔여 8회부터 시작한다. 자동 이력 복구는 1회가 필요해 5회부터 시작한다. 부족하면 자동 갱신은 저장값과 `retryAfterSeconds`를 반환하고 캐시가 없으면 429를 준다. 캐시가 없는 자동 갱신도 같은 잠금을 사용한다.
  - 자동 갱신은 요청 안에서 병렬 호출과 재시도까지 차감하고 헤더의 잔여량이 더 작으면 반영한다. 일반·경쟁 전적을 숙련도·클랜보다 먼저 요청한다. 서로 다른 요청 사이에 한도를 원자적으로 예약하지 않으므로 동시 호출과 헤더 기록 지연에 따라 실제 잔여량은 달라질 수 있다.
  - 수동 갱신은 이 여유분을 쓸 수 있고, 잔여가 0일 때만 PUBG 호출 없이 `429 PLAYER_RATE_LIMITED`와 reset까지의 `Retry-After`를 준다.
- `/matches`와 telemetry는 키 한도 대상이 아니며, 응답에 한도 헤더가 없어 이 판단에 섞이지 않는다. 경기 수집 경로에는 한도 검사를 넣지 않았다.

### 2. 비어 있는 발견 큐 복구 (`lib/pubg/historyRecovery.server.ts`)

조건: 프로필에 계정 ID가 있고, 발견 대기열(`pending·running·retry`)이 0이며, 최근 14일(PUBG 원본 보관 기간) 안의 저장 경기가 없을 때.

1. 계정 ID로 `players?filter[playerIds]=`를 한 번 읽어 같은 계정인지 확인한다(다른 계정·404면 중단).
2. 응답의 현재 닉네임과 계정 ID로 비공개 여부를 확인한다(레지스트리 장애도 중단).
3. 최신 경기 ID만 `record_pubg_match_discovery`로 넣는다. 이미 있는 행(`saved`, `unavailable`)은 되살리지 않으므로 중복 저장과 무한 재시도가 없다.
4. 같은 계정의 복구 시도는 `history-recover:<platform>:<accountId>` 잠금으로 6시간에 한 번이다. `20261216130000_pubg_history_recovery_cooldown.sql`로 RPC 상한을 21,600초로 늘린다. 기존 15초·60초 요청은 동일하다.

실행 위치는 캐시 응답 뒤(`after()`, 응답 시간 영향 없음)와 `POST /api/pubg/player/matches`(수동 수집, 한도 0일 때만 중단)다. 프로필에 남아 있는 오래된 `recent_match_ids`는 PUBG 보관 기간이 지나 원본이 없을 수 있어 복구 대상으로 쓰지 않는다.

### 3. 비식별 운영 로그 (`lib/pubg/collectionLog.ts`)

한 줄 JSON `{"event":"pubg_collect","kind":...}`를 남긴다. 닉네임·계정 ID·경기 ID는 넣지 않는다. 공통 필드: `route`, `platform`, `stage`, `source`, `upstreamStatus`, `retryAfterSeconds`, `count`, `requestId`.

| kind | 의미 | 주요 위치 |
| --- | --- | --- |
| `pubg_rate_limited` | PUBG가 429를 돌려줌 | 전적 조회 단계별, 이력 복구, 경기 수집 집계 |
| `self_rate_limited` | 우리 잠금·쿨다운으로 거절하거나 저장값으로 대체 | 갱신 잠금(60초), 수동 수집 잠금(15초) |
| `quota_protected` | 잔여 한도 보호로 PUBG 호출을 건너뜀 | 자동 갱신, 수동 갱신(잔여 0), 이력 복구 |
| `discovery_failed` | 경기 ID를 발견 큐에 기록하지 못함 | 전적 갱신, 이력 복구 |
| `source_missing` | 경기 원본 없음(`not_found`) 집계 | 수동 수집, 예약 수집 |
| `save_failed` | 프로필 저장 실패 또는 수집 배치 실패 | 전적 갱신, 수동·예약 수집 |
| `history_recovered` | 기록 직후 대기열이 확인됨(info). count는 재조회한 대기 건수 | 이력 복구 |

## 확인 방법

- Vercel 대시보드 → 프로젝트 → Logs에서 검색어 `pubg_collect`로 거른 뒤 `"kind":"pubg_rate_limited"`처럼 종류를 더해 본다. PUBG 429와 자체 429는 `pubg_rate_limited`와 `self_rate_limited`로 나뉜다.
- 특정 실패 응답은 응답 본문 `requestId`로 같은 요청의 로그를 찾는다(전적 조회 경로).
- 한도 기록 자체는 `pubg_api_status`의 최근 행(`remaining`, `reset_at`)으로 확인한다(읽기 전용).

## 재현 사례와의 관계

보고된 Steam 사례(7월 30일 partial, `historyDiscoveryStatus: unknown`, 후보 56개 중 최근 20개, `unavailableCount 1`, `pendingCount 0`, `lastSavedAt null`)는 캐시 응답 경로라서 발견 큐를 다시 채우는 경로가 없었다. 이제 같은 조건의 캐시 응답 뒤에 최신 경기 ID 복구가 예약된다. 7월의 56개 ID는 PUBG 보관 기간이 지나 원본이 없을 가능성이 높아 복구하지 않는다. 당시 한도 초과 여부는 이 변경으로 확인되지 않으며, 배포 뒤 위 로그로 확인한다.
