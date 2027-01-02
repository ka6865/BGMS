# 2026 커튼콜 옵스큐라 밀수품 상자

- 공식 확률표: https://pubg.com/ko/game-info/probability/pc/11461
- 옵스큐라: https://pubg.com/ko/news/11512 (PC·콘솔 판매 2027-01-01 09:00 ~ 2027-02-03 09:00 KST, 10회 첫 구매 50% 할인)
- 아이브 화물 판매 종료: https://pubg.com/ko/news/11414 (PC 2026-12-16 09:00 KST)

`data/crates/pubg-2027-curtain-call.json`은 옵스큐라 62행을 담고 아이브 화물을 비활성화한다. 아이브 화물의 구성과 기록은 보존한다. 공식 확률표에는 아이브 화물이 아직 남아 있어 `saleEndedSourceUrl`에 종료 공지를 적었다. 이 값이 없으면 `--verify-official`이 실패한다.

가격 200/1,800 G코인은 공지에 글자로 적혀 있지 않아 기존 밀수품 상자 값을 따른다. 스크랩 브로커 교환은 시뮬레이터에 없는 기능이라 포함하지 않는다.

## 운영 순서

1. `npx tsx scripts/sync_crates.ts --catalog data/crates/pubg-2027-curtain-call.json --verify-official <공식 HTML>`
2. PR 병합 후 `Upload crate catalog images` 수동 workflow의 `upload`를 실행하고 이미지 응답을 확인한다.
3. `20270102120000_sync_crates_pubg_2027_curtain_call.sql`만 단독으로 적용한다.
4. 배포한다. 캐시 키가 바뀌므로 migration 적용보다 먼저 배포하지 않는다. 배포 전에 반영하려면 같은 workflow의 `revalidate`를 실행한다.
5. 상자 목록, 확률 합계, 이미지, 10회 첫 구매 할인을 확인한다.

THE SQUAD 화물은 2027-01-06 09:00 KST에 끝나므로 그 이후 따로 내린다.
