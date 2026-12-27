# 리플레이 위치와 사건 근거

## 보관 자료 대조

public/learn/replays/2026-09-22-solo.json과 같은 날짜의 squad.json은 변환 후 v62 full 경기다. events에서 필드가 null 또는 undefined가 아닌 행을 세었다. 원본 로그의 제공률과 현행 v63 수집률은 두 자료로 알 수 없다. tests/fixtures의 축약·합성 자료는 계약 검증에만 쓴다.

| 사건 | 미라마 솔로 | 에란겔 스쿼드 | 확인된 범위 |
|---|---:|---:|---|
| position | 4699 | 4969 | 전체 z 존재, 차량 고유 ID 없음 |
| ride / leave | 323 / 323 | 289 / 289 | ride 좌석·고유 ID 없음 |
| shot | 2594 | 4317 | z·attackId 없음 |
| damage | 270 | 1648 | 전체 z·attackerZ 존재, attackId 없음 |
| groggy / revive / kill | 0 / 0 / 60 | 63 / 15 / 62 | victimZ·dBNOId·reviveType 없음 |
| create | 0 | 3 | 복귀 원인 미상 |

## 변환 원칙

- telemetryContract의 기존 필터로 전달되는 값만 사용한다. 원본에 없는 고도와 좌석은 미상으로 남긴다. 좌표는 기존 지도 단위, 고도는 m다. 차량 파괴와 최상위 좌석 정보는 필터 확장 전 원본 검증이 필요하다.
- 기절 별칭 LogPlayerMakeDBNO와 LogPlayerMakeGroggy는 같은 상태다. 일반 소생은 현재 생명을 유지한다. Recall·RecallShip 요청만으로 사망을 해제하지 않는다. 재배치와 생성은 복귀 후보이며 다음 유효 위치부터 재표시한다. 요청자가 대상 선수로 바뀌지 않게 한다.
- 새 계정 식별자를 공개하지 않는다. 공격·기절 번호는 경기 내부 연결용이다. 공개 학습용 파일 재생성 시 기존 가명 처리와 새 필드 검사를 거친다.
- 구버전은 선택 필드 없이 읽고 이미 합쳐진 create의 원인은 복원하지 않는다. 신규 변환은 보존 원본이 있을 때만 가능하다. 운영 재수집·캐시 삭제는 수행하지 않는다.

v64는 리플레이 변환 버전만 올린다. 공유 원본 필터 v1과 기존 위치·피해 열은 유지한다. 기존 정규화에서 누락 고도도 0이 되므로 신규 사건 고도는 실제 0m와 구분할 수 없는 0을 생략한다. recall_pending과 landing은 상태를 바꾸지 않는다. BR·redeploy·recall·bluechip으로 명시된 소생은 create로 분류한다.
기존 경기는 readOldMap이 이전 캐시를 반환할 수 있어 버전 증가만으로 새 필드가 채워지지 않는다.
