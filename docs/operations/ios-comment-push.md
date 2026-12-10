# iOS 게시판 댓글 푸시

공개 게시글에 댓글이 저장되면 글 작성자에게, 답글이 저장되면 원댓글 작성자에게 푸시를 보낸다. 수신자가 본인이거나 대상에 회원 계정이 연결되어 있지 않으면 발송을 생략한다. 발송은 댓글 응답 이후 시도한다.

앱은 Bearer 인증으로 `POST /api/mobile/push-tokens`에 `{token, environment}`를 보내 등록하고, 로그아웃 전에 `DELETE /api/mobile/push-tokens`에 `{token}`을 보낸다. `environment`는 앱 서명의 APNs 환경에 맞는 `sandbox` 또는 `production`이다. 푸시의 최상위 `post_id`는 숫자이며 앱의 게시글 이동에 사용한다.

## 운영 적용 순서

1. 승인 후 운영 Supabase의 migration 이력과 대상을 확인하고 `20261210100000_push_tokens.sql`을 적용한다.
2. Apple Developer에서 APNs 권한과 키의 환경·앱 범위를 확인한다. Vercel Production에 `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID`, `APNS_PRIVATE_KEY`를 등록하고 개인 키는 Sensitive로 저장한다. 사용할 앱의 Bundle ID는 `kr.bgms.app`이다.
3. 운영 배포 후 iOS 실기기에서 앱을 종료한 상태로 다른 계정이 댓글과 답글을 작성한다. 알림 수신과 탭 이동을 확인한다.
