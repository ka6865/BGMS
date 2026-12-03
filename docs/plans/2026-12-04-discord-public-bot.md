# BGMS Discord 공개 봇 고도화 설계

2026-12-04 기준. 외부 Discord 서버가 초대해 사용하는 공개 봇을 Vercel Pro에서 운영한다. 도입 순서는 최근 경기 장면 링크, 서버 리더보드, 치킨·상위권 자동 게시, 랭크 역할 동기화다. 이번 PR의 구현 범위는 최근 경기 장면 링크까지다.

## 현재 구조와 실행 제약

- `app/api/discord/interactions/route.ts`는 HTTP로 요청을 받아 `lib/discord/verify.ts`의 Ed25519 서명 검사 후 `lib/discord/commands/`의 핸들러로 연결한다. Discord는 최초 응답에 3초를 허용하며 정상 응답 후 상호작용 토큰은 15분간 유효하다. 명령은 즉시 `type: 5`로 지연 응답하고 `after()`에서 처리한 뒤 `@original`을 갱신한다. 자동완성은 `type: 8`로 즉시 응답한다. 현재 명령 처리 제한은 15초, 개별 Discord 응답 요청은 5초, 라우트 `maxDuration`은 35초다. `after()` 작업도 함수 실행 시간 안에서 끝나야 한다. [Discord 상호작용 응답](https://docs.discord.com/developers/interactions/receiving-and-responding), [Next.js after](https://nextjs.org/docs/app/api-reference/functions/after)
- `/연동`은 호출자 ID, 존재를 확인한 PUBG 닉네임과 플랫폼을 `discord_user_links`에 저장한다. `lib/discord/commands/link.ts`와 `lib/discord/userLinkStore.ts` 기준으로 연동은 Discord 사용자당 한 건이며, `/연동해제`로 삭제한다. 현재 확인하는 것은 닉네임의 존재다. 공개 자동 기능에서는 PUBG 계정 소유 증명과 서버별 참여 동의를 추가로 확인해야 한다.
- `/방금판`은 `lib/discord/commands/recentMatch.ts`에서 비공개 여부를 확인한 뒤 `pubg_player_matches`의 최신 저장 경기와 `processed_match_telemetry`의 저장 분석을 읽는다. 지원 맵과 `getMatchDetailRetention`의 제공 기간을 확인해 `/maps/<mapId>?playback=<matchId>&nickname=<닉네임>&platform=<platform>&playedAt=<경기시각>` 링크를 붙인다. 검증된 저장 분석의 `deathContext.atDeath.atMs`가 있으면 사망 12초 전을 `t`로 전달하고, 경기 시작 전으로 넘어가면 `t=0`으로 맞춘다. 지도 이동과 초 단위 시작 시각은 `ExpandedMatchDetails.tsx`와 `MapShell.tsx`의 웹 계약을 따른다.
- 배포 구조는 HTTP interactions와 서버 측 REST 호출을 사용한다. 상시 Discord Gateway 접속은 도입 범위 밖이다. 방송 채팅 명령, 일반 메시지 명령, 입장 이벤트는 상시 수신 경로가 필요할 때 Vercel Daemons 또는 별도 VPS를 검토한다. 스트리머 기능을 시작할 때는 플랫폼 공통 OBS 오버레이를 우선 검토한다. [Vercel Daemons](https://vercel.com/daemons)

## 공통 기반 제안

### 서버 설정과 참여 동의

- `discord_guild_settings`를 추가해 `guild_id`별 알림 채널 ID, 리더보드·자동 게시·역할 동기화 사용 여부, 설정 변경자와 시각을 저장한다. 기능 기본값은 꺼짐이다. 설정은 서버 안의 서명된 상호작용만 허용하고, `member.permissions` 문자열을 `BigInt`로 읽어 `MANAGE_GUILD` 또는 `ADMINISTRATOR`를 서버에서 검사한다. 채널 선택 시 같은 서버의 일반 텍스트 채널인지 확인하고 봇의 실제 채널 권한을 확인한다. 모든 조회와 쓰기는 서명된 `guild_id`로 제한한다. [Discord 권한](https://docs.discord.com/developers/topics/permissions)
- 서버별 참여 테이블 `discord_guild_participants`에 `(guild_id, discord_user_id)`와 연동 버전, 기능별 동의 시각, 탈퇴 상태를 저장한다. 자신이 `/연동`한 계정의 소유 증명을 완료한 당사자만 자기 ID로 참여를 등록한다. 운영자가 타인을 등록하거나 명령 인자·서버 별명으로 사용자를 추가할 수 없게 한다. 제안하는 연동 migration은 `discord_user_links`에 확인된 PUBG 계정 ID, 소유 확인 시각, 연동 버전을 추가하는 것이다. 기존 연동은 소유 확인 전까지 수동 조회에 사용한다. 닉네임 변경은 같은 계정 ID인지 확인하고, 재연동은 기존 동의를 무효화한다.
- 공개 직전에 서버 기능·채널 설정, 현재 연동 버전·동의, Discord 서버 멤버 여부와 비공개 상태를 다시 확인한다. 비공개 판정에는 `lib/pubg/privatePlayers.ts`의 플랫폼·닉네임·계정 ID 규칙을 적용한다. 확인 실패 시 해당 결과의 공개를 보류한다. 새 운영 테이블은 RLS를 켜고 공개 클라이언트에 권한을 부여하지 않는다. 서버 코드는 `guild_id`를 모든 서버별 조회 조건에 포함한다. [Supabase RLS](https://supabase.com/docs/guides/database/postgres/row-level-security)

### PUBG API 예산과 예약 위치

- 웹과 백그라운드 수집은 같은 `PUBG_API_KEY`를 공유한다. 저장 캐시를 우선 읽고, 새 경기 발견에 필요한 플레이어 조회는 전체 서버에서 `(platform, PUBG account ID)`로 중복 제거한 뒤 플랫폼별 최대 10명씩 `filter[playerIds]`로 묶는다. 실제 키 한도와 웹 트래픽을 관측해 웹·기존 작업 몫을 먼저 확보하고, 봇 작업 전체에 공유 분당 상한과 일일 상한을 둔다. 서버당 초기 제안은 활성 참가자 최대 50명, 15분 회차당 플레이어 배치 최대 6회다. 대상이 예산을 초과하면 아직 조회하지 않은 서버부터 다음 회차에 처리한다. [PUBG 플레이어 배치](https://documentation.pubg.com/en/getting-started.html#making-batch-requests), [PUBG 호출 한도](https://documentation.pubg.com/en/rate-limits.html)
- `429`가 오면 해당 키의 봇 측 추가 호출을 멈춘다. `Retry-After` 또는 `X-RateLimit-Reset`을 읽어 재개 가능 시각을 저장하고, 해당 시각 이후 다음 예약 회차에서 미처리분을 가져간다. 파싱할 수 있는 헤더가 없어도 같은 회차에서 재호출하지 않는다. `/matches`와 텔레메트리는 PUBG 문서상 분당 키 제한에서 제외되지만 함수 실행 시간과 저장 용량을 쓰므로 별도 처리량 상한을 둔다. [PUBG 호출 한도](https://documentation.pubg.com/en/rate-limits.html)
- 새 봇 예약 작업에는 Vercel Cron을 권장한다. 초기 자동 게시 간격은 15분, 역할 동기화는 하루 1회로 시작한다. 기존 `.github/workflows/daily-tasks.yml`은 `17:41 UTC`에 일일 유지보수를 실행하며 키를 쓰는 작업을 포함한다. GitHub Actions 일일 방식은 수동 실행과 운영 기록에 적합하지만 빈번한 게시에는 큐 지연과 일일 실행 간격이 걸린다. Vercel Cron은 배포된 서버 함수에서 같은 코드와 서버 비밀을 쓰며 Pro에서 분 단위 실행 시간을 지정할 수 있다. 구현 시 `CRON_SECRET`을 확인하는 별도 라우트에 연결하고 `next_attempt_at` 및 DB lease를 둔다. 호출이 누락·중복되거나 실패해도 다음 실행이 누락분을 회수하도록 한다. 현재 `vercel.json`에는 cron 설정이 없다. [GitHub 예약 실행](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule), [Vercel Cron 운영](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs)

### 게시 중복 방지와 Discord 권한

- 자동 게시에는 `discord_match_publications`를 추가한다. `(guild_id, platform, match_id)`를 유일 키로 두고 치킨과 상위권 조건이 겹치거나 같은 분대의 여러 참가자가 잡혀도 서버당 경기 하나를 발행한다. `pending`·`sending`·`sent`와 재시도 시각, lease, 메시지 ID를 저장한다. 후보 등록과 수집 커서 갱신은 같은 트랜잭션에서 하고, 워커는 원자적으로 선점한다. 채널 설정을 바꿔도 이미 보낸 경기를 재게시하지 않는다.
- 메시지 생성에는 게시 키에서 만든 고정 `nonce`와 `enforce_nonce`를 붙인다. Discord의 nonce 중복 검사 기간은 수분이므로 DB 기록으로 장기 중복을 막는다. 네트워크 타임아웃이나 전송 후 DB 기록 실패로 발행 여부가 모호하면 짧은 중복 검사 기간 안에서만 같은 nonce를 재시도한다. 기간이 지나면 자동 재전송을 보류하고 운영자가 채널 기록으로 확인한다. `429`는 Discord의 `Retry-After`를 따라 다음 회차로 넘긴다. `403`과 채널 `404`는 설정 오류로 기록하고 해당 작업을 중지한다. [Discord 메시지 생성](https://docs.discord.com/developers/resources/message#create-message), [Discord 호출 한도](https://docs.discord.com/developers/topics/rate-limits)
- 수동 명령의 응답은 상호작용 토큰으로 처리한다. 서버 멤버십·채널 확인과 자동 REST 쓰기에는 명령용 앱의 봇 토큰이 필요하다. `scripts/register_discord_commands.ts`가 읽는 `DISCORD_COMMAND_BOT_TOKEN`을 운영 서버 비밀로 추가하고 커뮤니티 검토용 `DISCORD_BOT_TOKEN`과 분리한다. 게시 쓰기는 설정된 채널의 메시지 생성과 봇 자신의 게시물 정정·삭제에 한정한다. 역할 쓰기는 해당 서버의 등록된 역할을 멤버에게 추가·삭제하는 REST 작업으로 한정한다. 토큰과 요청 URL의 상호작용 비밀은 로그에 남기지 않고, 메시지의 `allowed_mentions.parse`를 빈 배열로 보낸다. [Discord 메시지 API](https://docs.discord.com/developers/resources/message), [Discord 역할 API](https://docs.discord.com/developers/resources/guild#add-guild-member-role)

## 기능별 설계

### 서버 리더보드

- **데이터와 표시.** 해당 서버에서 참여에 동의한 현재 멤버의 `pubg_player_cache.season_stats_data`에서 지정 시즌과 경쟁전 모드의 유효한 RP를 읽는다. `/전적`과 `lib/discord/seasonStats.ts`에서 쓰는 버킷 검증을 재사용한다. 모드·시즌을 고정하고 RP 내림차순 상위 10명을 표시한다. 동점은 공동 순위로 표시하고 경계 표시는 정렬 키를 고정한다. 캐시에 시점별 구분이 없으므로 FPP/TPP를 표기하지 않는다. 시즌과 모드, 집계 시각을 함께 보여준다.
- **Migration과 호출량.** 공통 서버 설정에 리더보드 모드를 추가하고 참여 테이블의 서버·활성 상태 인덱스를 쓴다. 초기 버전은 호출 시 조회하며 순위 스냅샷 테이블이 필요 없다. 서버당 최대 50명의 캐시를 일괄 조회하고, 서버 멤버십 캐시가 비었다면 참가자당 Discord 멤버 조회 최대 1회가 들 수 있다. 명령 응답 자체의 PUBG 호출량은 0이다. 비어 있거나 오래된 경쟁전 데이터는 표시에서 제외한다.
- **실패와 테스트.** 조회 실패는 개인 안내로 응답한다. 여러 서버의 참여 범위 격리, 비공개 전환·탈퇴·동의 철회 제외, 시즌·모드 혼합 차단, 동점과 상위 10명 경계, 오래된 캐시와 빈 순위, 3초 내 지연 응답을 검증한다.

### 치킨·상위권 자동 게시

- **데이터와 표시.** `pubg_player_matches`의 `account_id`, `win_place`, `game_mode`, `match_type`, `played_at`, `map_name`을 사용한다. 소유 확인한 계정 ID와 일치하고 참가 동의 이후에 열린 경기 중 치킨과 서버 설정 상위권을 집계한다. 조건이 겹치면 치킨을 우선하며, 같은 경기의 참가자는 한 게시물에 모은다. 검증된 `processed_match_telemetry`가 있으면 해당 플레이어의 사망 장면을 붙인다. 장면 링크는 1단계의 지원 맵·보존 기간·사망 시각 조건을 재사용한다. 링크를 만들기 위해 게시 작업에서 텔레메트리를 새로 수집하지 않는다.
- **Migration과 호출량.** 서버 설정에 순위 기준과 대상 경기 유형을 추가한다. 게시 테이블과, 참가자별 발견·처리 진행을 저장할 커서 및 재시도 상태가 필요하다. 저장 기록을 먼저 읽고, 새로 발견한 match ID는 기존 수집 구조 `pubg_player_match_discovery`와 `lib/pubg/scheduledDiscovery.server.ts`에 연결하는 방안을 검토한다. 50명이 Steam·Kakao에 나뉜 서버에서 모두 캐시 미스면 플레이어 조회는 15분마다 최대 6회다. 같은 경기 ID를 여러 플레이어에게서 발견해도 경기 상세 요청은 `(platform, match_id)`별 최대 1회를 목표로 한다. 최대 부하 예시로 100개 서버에서 중복 계정과 캐시 적중이 하나도 없으면 15분당 최대 600회에 이르므로 실제 전체 호출 상한에 맞춰 등록 서버 수와 조회 빈도를 제한한다. Discord 쓰기는 첫 운영 기준 서버당 회차 최대 3건으로 제한한다.
- **실패와 테스트.** 신규 동의 직전의 백필 결과는 발행하지 않는다. 플레이어·경기 요청이 실패한 커서는 전진시키지 않고, 전송 장애 시에는 게시 원장에 남긴다. 만료된 예약 건은 폐기해 복구 직후 오래된 게시가 쏟아지지 않게 한다. 1위와 상위권 겹침, 분대 중복, 병렬 작업·함수 중단·전송 타임아웃, 해제·비공개 전환 직후, 삭제된 채널, `429`, 사망 시각 유무 및 만료 링크를 검증한다.

### 랭크 역할 동기화

- **데이터와 표시.** 현재 시즌의 지정 경쟁전 모드에서 `pubg_player_cache.season_stats_data`의 `currentTier`를 읽는다. 멤버의 실제 역할과 원하는 티어 역할을 비교해 일치하면 Discord 쓰기를 생략한다. 역할 매핑을 바꾸는 관리자는 `MANAGE_ROLES` 또는 `ADMINISTRATOR`도 갖춰야 한다. 설정과 동기화 시 모두 봇의 최고 역할보다 낮고, 권한 비트와 채널 접근 허용을 추가하지 않는 표시용 역할인지 확인한다. 봇이 할당한 랭크 역할만 정리하며, 참가자가 동의를 철회하거나 연동을 해제하면 이전 할당 기록으로 제거를 시도한다. [Discord 역할 계층](https://docs.discord.com/developers/topics/permissions#permission-hierarchy), [Discord 멤버 역할 API](https://docs.discord.com/developers/resources/guild#add-guild-member-role)
- **Migration과 호출량.** `(guild_id, tier)`의 역할 매핑 테이블과 `(guild_id, discord_user_id)`의 마지막 적용 역할·시즌·처리 상태 테이블을 추가한다. 연동 해제가 할당 기록을 즉시 삭제하면 역할을 회수할 수 없으므로 정리 완료까지 별도 상태를 유지한다. 초기에는 저장 캐시를 읽어 PUBG 호출 0회를 목표로 한다. 직접 보충을 도입하면 공식 경쟁전 엔드포인트 기준 만료된 계정당 최대 1회이므로, 50명이 모두 만료되면 최대 50회의 추가 PUBG 요청이 생긴다. Discord는 서버 설정 확인에 더해 대상자당 멤버 조회 1회, 역할 변경 시 추가·제거 최대 2회가 든다. [PUBG 경쟁전 통계](https://documentation.pubg.com/en/getting-started.html#getting-player-ranked-stats)
- **실패와 테스트.** 시즌 전환, 미측정, 오래된 캐시에서는 마지막 확인 역할을 유지한다. 최신 데이터에서 시즌 미배치가 확인된 경우의 정책은 출시 전에 정한다. 새 역할을 추가한 뒤 기존 역할을 제거하고, 일부 요청이 실패하면 다음 회차에 실제 역할을 읽어 수렴시킨다. 누락 멤버, 권한 철회, 역할 계층 오류는 해당 멤버 또는 설정만 중지한다. 승급·강등, 동일 상태 재실행, 부분 성공, 빈 랭크와 새 시즌, 동의 철회, 수동 역할·권한 역할 보존을 검증한다.

## 공개 봇 운영

- **초대.** Discord Developer Portal에서 명령용 앱에 공개 Guild Install을 활성화한다. 기본 초대 URL은 `https://discord.com/oauth2/authorize?client_id=<APPLICATION_ID>&scope=bot%20applications.commands&integration_type=0&permissions=0` 형식이다. 슬래시 명령 중심 설치 권한은 `0`으로 시작한다. 자동 게시 채널에는 `VIEW_CHANNEL` (`1 << 10`), `SEND_MESSAGES` (`1 << 11`), `EMBED_LINKS` (`1 << 14`)를 부여한다. 초대 URL에서 이 세 권한을 미리 요청할 때의 합은 `19456`이다. 역할 동기화를 켤 서버만 `MANAGE_ROLES` (`1 << 28`, `268435456`)를 추가하며, 게시 권한 세 개를 함께 요청할 때의 합은 `268454912`다. `ADMINISTRATOR`는 초대에서 요청하지 않는다. 멤버의 슬래시 명령 허용은 서버의 `USE_APPLICATION_COMMANDS` 설정을 따른다. [Discord 초대 OAuth2](https://docs.discord.com/developers/topics/oauth2), [Discord 권한 비트](https://docs.discord.com/developers/topics/permissions)
- **앱 인증.** Discord 앱은 100개 서버를 초과해 설치하려면 인증이 필요하다. 100개 도달 전에 Developer Portal의 App Verification과 개발팀 소유자 본인 확인을 준비한다. 이번 설계는 Gateway 특권 인텐트 없이 참여 신청한 사용자만 건별 REST 조회한다. [Discord 앱 인증](https://support-dev.discord.com/hc/en-us/articles/23926564536471-How-Do-I-Get-My-App-Verified), [Discord 멤버 API](https://docs.discord.com/developers/resources/guild#get-guild-member)
- **개인정보와 이용약관.** BGMS의 `/privacy`, `/terms`를 공개 봇의 실제 처리에 맞춰 검토하고, Developer Portal과 봇 도움말에 게시한다. Discord 사용자·서버·채널 ID, PUBG 연동 정보와 동의, 공개 메시지 범위, 보존 기간, 연동·동의 철회와 삭제 요청 방법을 안내한다. 서버를 탈퇴하거나 연결이 해제된 사용자의 자동 게시를 중단한다. 이전 게시물의 정정·삭제 요청 처리 기준도 정한다. [Discord 개발자 정책](https://support-dev.discord.com/hc/en-us/articles/8563934450327-Discord-Developer-Policy)
- **남용 대응.** 사용자·서버별 호출과 발행 상한, 서버별 기능 중지, 전체 자동 작업 중지 수단을 마련한다. 신고 채널과 대응 담당을 정하고 다른 사람의 계정 사칭·반복 발행 신고가 오면 해당 참여나 서버 게시를 보류한다. 운영 지표는 호출량, `429`·`403`, 중복 방지 건수, 커서 지연, 중지된 서버 수로 한정해 수집한다.

## PR 분할과 남은 결정

1. 이번 PR은 `/방금판` 장면 링크와 테스트, 고도화 설계 문서를 포함한다.
2. 공통 설정·본인 확인·옵트인 및 서버 리더보드 PR에서 권한과 RLS를 검증한다. 공개 설치에 필요한 약관·개인정보 문구와 테스트 서버 초대 절차도 준비한다.
3. 자동 게시 PR에서 경기 발견·중복 방지·Vercel 예약 경로를 추가한다. 테스트 서버와 제한된 회차부터 검증한다.
4. 랭크 역할 PR에서 역할 매핑·동기화·철회 정리를 추가하고, 권한 계층과 부분 실패 복구를 검증한다. 각 migration PR에는 격리 DB의 `npm run verify:migrations` 시나리오와 익명·일반 사용자 접근 거부 검증을 포함한다.

- Steam·Kakao 각각에서 어떤 소유 증명을 제공할 수 있는가? 계정 검증과 참여 동의 화면을 어디에 둘 것인가?
- 리더보드 경쟁전 모드, 자동 게시 대상 경기 유형과 상위권 기준, 하루 최대 게시량과 게시 유효 시각을 무엇으로 정할 것인가?
- 웹 피크 시간에 보장할 PUBG 호출 여유는 얼마이며, 첫 테스트 서버 수와 감당할 최대 게시 지연은 얼마인가?
- 시즌 변경·정상 미배치의 역할 철회 유예 기간, 게시 원장과 해제 기록의 보존 기간, 삭제 요청 응답 기준을 어떻게 정할 것인가?
