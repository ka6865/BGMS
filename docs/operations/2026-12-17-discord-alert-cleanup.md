# Discord 운영 알림 정리

작성일: 2026-12-17. 같은 `DISCORD_WEBHOOK_URL`로 나가는 운영 점검 알림, 일일 데이터 점검, 일일 작업 실패 알림의 발송 기준을 바꾸고, 회원 자동 수집이 전적 화면 목록을 갱신하도록 바꾼 기록이다.

## 바꾼 이유

12-03~12-16 운영 기록(`agent_runs.summary.notification`, `pubg_api_errors`, daily-tasks 실행 기록)을 읽기 전용으로 확인했다.

- 운영 점검 알림이 14일 동안 매일 발송됐다. 원인은 매일 8~34건 생기는 PUBG 429, 마지막 호출 직후 순간값인 quota 0, Git 빌드를 꺼서 생긴 CANCELED 배포였다.
- 알림 본문에 경고와 무관한 점검 점수, 콘텐츠 추천 프롬프트, 일반 조치 문구가 들어갔다.
- daily-tasks 실패 3건(12-06·12-10·12-15)은 모두 Smart Scraper가 리더보드에서 429를 1번 받은 경우였다. 12-15는 15명을 수집하고도 실패로 끝났다.
- 일일 데이터 점검에는 고정 안내 문구가 3줄 있었고, 메타·랭커 수집량은 없었다.

## 현재 기준

| 알림 | 발송 조건 | 본문 |
| --- | --- | --- |
| 운영 점검(`/api/admin/agent/monitor`) | Discord 대상 경고가 하나라도 있을 때. 직전 60분 안에 같은 경고 종류·등급으로 보냈으면 생략 | 제목·범위 한 줄, 경고마다 내용과 조치 한 줄, 수집 정체·승인 차단은 있을 때만, 확인 위치 |
| PUBG API 오류 경고(`api_errors`) | 24시간 서버 오류 + 429 외 요청 오류가 `ADMIN_AGENT_API_ERRORS_CRITICAL`(기본 10) 이상. 429만으로는 울리지 않음 | 429 건수는 참고로 함께 적음 |
| quota 경고(`pubg_quota`) | 관리 화면 snapshot에만 남기고 Discord로 보내지 않음 | - |
| 배포 경고(`deployment_failure`) | production 대상 배포의 `ERROR`만 실패로 셈. `CANCELED`(Ignored Build Step)는 제외 | - |
| daily-tasks 실패 | Smart Scraper는 429 외 실패가 있거나 한 명도 수집하지 못했을 때만 실패로 끝남 | 기존 실패 알림 그대로 |
| 일일 데이터 점검 | 매일, User Matches Sync 뒤 | 용량, 보존 매치, 벤치마커 수집(429 건수 포함), 회원 자동 수집(대상·성공·닉네임 확인 필요·오류·새 경기), 회원 현황(닉네임 등록·30일 안에 접속·3일 안에 갱신), 메타 수집(무기 표본 24시간 행, 랭커 조합 2일 전·어제 경기 수와 첫 1초 피해 경기 수), 경고 |

회원 현황은 자동 수집 후보 RPC와 같은 기준(steam·kakao, 소문자·앞뒤 공백 제거 닉네임)으로 센다. 한도 부족으로 처리하지 못한 회원이 있거나 전적 화면 목록 갱신이 실패하면 경고를 붙인다.

## 회원 자동 수집의 전적 화면 목록 갱신

전적 화면은 `pubg_player_cache.recent_match_ids`로 최근 경기 목록을 만든다. 이전에는 `scripts/sync_user_matches.ts`가 경기만 저장하고 이 목록은 바꾸지 않아, 자동 수집에 성공해도 수동 갱신 전까지 화면이 예전 목록을 보여 줬다. 이제 회원 수집에 성공하면 PUBG가 돌려준 최근 경기 ID로 같은 계정의 `recent_match_ids`를 바꾼다. 시즌 통계는 다시 받지 않으므로 `updated_at`은 그대로 둔다. 캐시 행이 없는 계정은 바꾸지 않는다. 목록 갱신이 실패해도 회원 수집은 성공으로 처리하고 실패 건수(`recentListErrors`)만 남긴다.

## 회원 자동 수집 처리량

하루 대상 회원 상한을 15명에서 40명으로 올렸다(`--limit 40`, 스크립트 `MAX_LIMIT = 40`, 후보 조회 래퍼 `MAX_CANDIDATE_LIMIT = 40`, DB 함수 `list_pubg_linked_sync_candidates` 상한 40). 2026-12-17 기준 30일 안에 접속한 수집 대상은 34명이다. 플레이어 API(10 RPM)는 웹 검색과 같이 쓰므로 다음 기준으로 속도를 맞춘다.

- 회원 조회 사이 최소 10초(분당 최대 6회). 나머지 분당 4회는 웹 검색 몫으로 남긴다.
- 남은 한도가 4 이하(`AUTO_REFRESH_QUOTA_RESERVE`와 같은 여유분)면 건너뛰지 않는다. reset이 65초 안이면 기다렸다가 다시 확인하고, 그보다 멀면 기존처럼 `quota_exhausted`로 멈춘다.
- 실행 전체가 15분을 넘으면 `time_budget`으로 멈추고 남은 회원은 다음 실행에서 처리한다.

회원당 새 경기 저장 상한(10경기)은 바꾸지 않았다.

PR #581은 스크립트 상한만 올리고 후보 조회 래퍼와 DB 함수의 15명 상한을 남겨 2026-12-17 일일 작업이 `linked-player-sync-invalid-list-limit`으로 시작 직후 실패했다. PR #582로 15명으로 되돌린 뒤 세 곳 상한을 함께 올렸다. DB 함수는 요청이 상한을 넘으면 오류 없이 잘라 돌려주므로, migration `20261217120000_linked_sync_candidate_limit_40` 적용 전에는 40을 요청해도 15명만 처리된다.

일일 데이터 점검의 메타 경고는 무기 표본 24시간 0행, 또는 2일 전 랭커 조합 0경기일 때 붙는다. 랭커 수집은 하루 늦게 돌아서 어제 0경기는 경고하지 않는다.

## 검증

- `tests/admin-agent-api.test.ts`: 429만 있는 날 `api_errors` 없음, 본문에서 점수·추천·일반 조치 제거, quota만 다른 경우 cooldown 유지.
- `tests/daily-storage-report.test.ts`: 새 본문과 메타 경고.
- `tests/benchmark-cohort-scraper.test.ts`: `scraperRunNeedsAttention`의 429 부분 실패 처리.
- `tests/sync-user-matches.test.ts`: 자동 수집 성공 시 최근 경기 목록 갱신, 갱신 실패 시 건수만 남김, 회원 조회 간격, 한도 reset 대기, 시간 상한.
- `tests/daily-storage-report.test.ts`: 회원 자동 수집 줄, 회원 현황 집계 기준, `sync_summary` 파싱.
- `npm run verify:migrations` 시나리오 13-1: 후보 45명 중 40을 요청하면 40명, 100을 요청해도 40명.
