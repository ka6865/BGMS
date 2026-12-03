# BGMS Discord 공개 봇 고도화 설계

2026-12-04 사용자 결정으로 2단계는 서버 리더보드와 랭크 역할 동기화로 진행한다. 치킨·상위권 자동 게시 설계는 PUBG API 호출 한도 상향 승인 뒤에 다시 검토한다.

## 기존 명령과 실행 구조

- `/방금판`은 비공개 여부를 확인한 뒤 저장된 최신 경기와 리플레이를 보여준다. 검증된 사망 시각을 얻으면 사망 12초 전부터 재생한다.
- 서명된 Discord HTTP 상호작용을 확인한 뒤 즉시 지연 응답하고 Next.js `after()`에서 결과를 보낸다. 공개 조회는 성공 시 채널에 표시한다. 연동, 동의, 설정과 실패 안내는 호출자에게만 보인다. [Discord 상호작용 응답](https://docs.discord.com/developers/interactions/receiving-and-responding)
- 서버 기능의 Discord REST 호출에는 `DISCORD_COMMAND_BOT_TOKEN`을 사용한다. 명령 등록에는 `DISCORD_COMMAND_APPLICATION_ID`와 같은 앱의 토큰을 사용한다. [Discord 봇 인증](https://docs.discord.com/developers/reference#authentication)

## PR A · 서버 설정, 참여 동의, 리더보드

- `discord_guild_settings`에 서버별 리더보드 사용 여부와 경쟁전 모드, 설정 변경자와 변경 시각을 저장한다. 기본은 꺼짐과 스쿼드다. `/리더보드설정`은 서명된 서버 멤버 정보의 `MANAGE_GUILD` 또는 `ADMINISTRATOR` 권한을 검사한다.
- `/연동`은 닉네임과 플랫폼을 확인하고 PUBG 계정 ID를 함께 저장한다. 등록에는 PUBG 계정 소유 증명이 필요하지 않으며 닉네임 사칭 가능성을 감수한다. DB에서 플랫폼과 계정 ID 조합의 중복 연동을 막는다.
- 기존 연동은 플레이어 캐시에 닉네임과 플랫폼에 해당하는 계정 ID가 하나일 때 채운다. 여러 Discord 사용자가 같은 계정을 등록했다면 생성 시각이 가장 오래된 연동에 ID를 배정하고, 동률이면 Discord 사용자 ID 오름차순으로 정한다. 나머지와 캐시에서 식별되지 않는 연동은 수동 명령에 사용할 수 있다. 서버 기능 참여에는 `/연동` 재실행이 필요하며, 먼저 배정된 계정은 기존 연동이 해제된 뒤 등록할 수 있다.
- `/서버참여`와 `/서버철회`는 호출자의 사용자 ID만 사용한다. `discord_guild_participants`는 서버별 동의 시각과 현재 연동 버전을 보관한다. 서버당 50명으로 제한하며, 다른 계정으로 재연동하거나 해제하면 기존 동의가 사라진다. 같은 계정의 닉네임 변경은 기존 동의를 유지한다. 서버를 떠났다가 다시 가입하면 `/서버참여`를 다시 실행해야 한다.
- `/리더보드`는 플레이어 캐시의 가장 최근에 갱신된 시즌 목록에서 현재 시즌을 확인한다. 해당 시즌과 설정 모드의 경쟁전 통계가 성공적으로 갱신된 지 24시간이 지나면 제외한다. 경쟁전 RP 내림차순으로 10명을 표시하고, RP가 같으면 공동 순위를 표시하며 10명 경계에는 Discord 사용자 ID 오름차순을 적용한다. 시즌, 모드, 집계 시각을 표시한다.
- `/서버참여`와 `/리더보드`는 호출자의 연동 계정 경쟁전 기록만 갱신한다. 웹과 같은 시즌 응답 캐시, 경쟁전 요청, 비공개 차단과 부분 캐시 저장을 사용한다. 1시간 이내에 갱신한 계정은 건너뛰고, 명령당 PUBG 호출은 최대 1회다. 갱신 예산은 4초이며 실패하거나 호출 한도에 도달하면 저장된 기록으로 응답한다.
- 공개 전에 참가자별 Discord 서버 멤버십과 서버별 참여 상태, 비공개 설정을 확인한다. 비공개 판정은 연동 닉네임, 현재 캐시 닉네임, 플랫폼과 계정 ID를 사용한다. 현재 시즌·모드에서 표시할 수 있는 최근 기록이 없는 공개 참가자의 수를 리더보드 하단에 안내한다.
- 새 테이블은 RLS를 활성화하고 서비스 역할에만 접근 권한을 부여한다. 격리 DB에서 기존 데이터 이관, 중복 거부, 서버별 철회, 연동 해제, 익명 및 일반 사용자 차단을 검증한다. [Supabase RLS](https://supabase.com/docs/guides/database/postgres/row-level-security)

## PR B · 랭크 역할 동기화

- `MANAGE_ROLES` 또는 `ADMINISTRATOR`가 있는 서버 관리자가 티어별 표시용 역할을 설정한다. 관리 대상 역할은 Discord에서 봇 최고 역할보다 낮아야 하며 권한 비트가 없어야 한다. 역할을 적용하기 전에 현재 역할 설정과 멤버십을 다시 확인한다. [Discord 역할 계층](https://docs.discord.com/developers/topics/permissions#permission-hierarchy)
- 역할 동기화는 기존 GitHub Actions 일일 워크플로에서 실행한다. 적용 데이터는 `pubg_player_cache`에 저장된 현재 시즌 경쟁전 티어를 사용하며 PUBG API 호출량은 0회다. 시즌 전환 직후, 미측정, 오래된 캐시에서는 이전 역할을 유지한다.
- 동의 철회나 연동 해제 이후 남은 적용 이력을 사용해 봇이 추가한 역할을 회수한다. 승급과 강등은 새 역할 추가 후 이전 역할을 제거하고, 일부 작업이 실패한 경우 다음 실행에서 실제 멤버 역할과 저장된 적용 이력을 비교한다.

## 공개 봇 운영

- 명령 앱을 Guild Install로 설정한다. 기본 초대는 `permissions=0`으로 시작하고 역할 동기화를 쓰는 서버만 봇에 `MANAGE_ROLES`를 준다. 앱 인증이 필요한 서버 수에 도달하기 전에 Developer Portal에서 검토를 준비한다. [Discord 초대 OAuth2](https://docs.discord.com/developers/topics/oauth2) · [Discord 앱 인증](https://support-dev.discord.com/hc/en-us/articles/23926564536471-How-Do-I-Get-My-App-Verified)
- 운영 DB migration, 배포, 테스트 서버 초대 및 새 명령 등록은 구현 검토 뒤 별도로 진행한다. `/privacy`와 `/terms`에는 연동과 동의 정보, 서버 공개 범위, 철회·연동 해제 및 삭제 요청 방법을 안내해야 한다. 게시된 리더보드 메시지의 정정·삭제 기준과 테스트 서버 수는 출시 전에 정한다. [Discord 개발자 정책](https://support-dev.discord.com/hc/en-us/articles/8563934450327-Discord-Developer-Policy)
