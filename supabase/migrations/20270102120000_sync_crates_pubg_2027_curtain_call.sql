-- PUBG #44.2: https://pubg.com/ko/game-info/probability/pc/11461
-- Images: https://pubgitems.info/ko (source URLs are recorded in data/crates/pubg-2027-curtain-call.json).
-- Upload the verified images with scripts/sync_crates.ts --catalog data/crates/pubg-2027-curtain-call.json --upload-images before applying.
BEGIN;
INSERT INTO public.crate_item_assets (asset_key, display_name, normalized_name, r2_key, image_url, rarity) VALUES
('pubgitems_12014052_x1', '옵스큐라 - Mk12 (블랙 옐로우)', '옵스큐라_mk12_블랙_옐로우', 'crates/pubgitems-12014052.webp', '/api/images/crates/pubgitems-12014052.webp', 'ULTIMATE'),
('pubgitems_12012040_x1', '옵스큐라 - Mk12', '옵스큐라_mk12', 'crates/pubgitems-12012040.webp', '/api/images/crates/pubgitems-12012040.webp', 'LEGENDARY'),
('pubgitems_12014039_x1', '옵스큐라 - Mk12 (실버 푸시아)', '옵스큐라_mk12_실버_푸시아', 'crates/pubgitems-12014039.webp', '/api/images/crates/pubgitems-12014039.webp', 'ULTIMATE'),
('pubgitems_12014040_x1', '타임 키퍼 - M416 (그레이 그린)', '타임_키퍼_m416_그레이_그린', 'crates/pubgitems-12014040.webp', '/api/images/crates/pubgitems-12014040.webp', 'ULTIMATE'),
('pubgitems_12014041_x1', '앱솔루트 제로 - 그로자 (옐로우 코랄)', '앱솔루트_제로_그로자_옐로우_코랄', 'crates/pubgitems-12014041.webp', '/api/images/crates/pubgitems-12014041.webp', 'ULTIMATE'),
('pubgitems_12014042_x1', '보이드 - 프라이팬 (옐로우 오렌지)', '보이드_프라이팬_옐로우_오렌지', 'crates/pubgitems-12014042.webp', '/api/images/crates/pubgitems-12014042.webp', 'ULTIMATE'),
('pubgitems_12012041_x1', '타임 키퍼 - M416', '타임_키퍼_m416', 'crates/pubgitems-12012041.webp', '/api/images/crates/pubgitems-12012041.webp', 'LEGENDARY'),
('pubgitems_12012042_x1', '앱솔루트 제로 - 그로자', '앱솔루트_제로_그로자', 'crates/pubgitems-12012042.webp', '/api/images/crates/pubgitems-12012042.webp', 'LEGENDARY'),
('pubgitems_12012043_x1', '보이드 - 프라이팬', '보이드_프라이팬', 'crates/pubgitems-12012043.webp', '/api/images/crates/pubgitems-12012043.webp', 'LEGENDARY'),
('pubgitems_12011096_x1', '옵스큐라 - 베릴 M762', '옵스큐라_베릴_m762', 'crates/pubgitems-12011096.webp', '/api/images/crates/pubgitems-12011096.webp', 'EPIC'),
('pubgitems_12011076_x1', '미노타우로스 - 미니14', '미노타우로스_미니14', 'crates/pubgitems-12011076.webp', '/api/images/crates/pubgitems-12011076.webp', 'EPIC'),
('pubgitems_12010930_x1', '미노타우로스 - DBS', '미노타우로스_dbs', 'crates/pubgitems-12010930.webp', '/api/images/crates/pubgitems-12010930.webp', 'EPIC'),
('pubgitems_12010931_x1', '케르베로스 - UMP', '케르베로스_ump', 'crates/pubgitems-12010931.webp', '/api/images/crates/pubgitems-12010931.webp', 'EPIC'),
('pubgitems_12015060_x1', '재난의 수단 - DBS', '재난의_수단_dbs', 'crates/pubgitems-12015060.webp', '/api/images/crates/pubgitems-12015060.webp', 'ELITE'),
('pubgitems_12015061_x1', '재난의 수단 - 벡터', '재난의_수단_벡터', 'crates/pubgitems-12015061.webp', '/api/images/crates/pubgitems-12015061.webp', 'ELITE'),
('pubgitems_12015062_x1', '재난의 수단 - SLR', '재난의_수단_slr', 'crates/pubgitems-12015062.webp', '/api/images/crates/pubgitems-12015062.webp', 'ELITE'),
('pubgitems_12015063_x1', '재난의 수단 - Kar98k', '재난의_수단_kar98k', 'crates/pubgitems-12015063.webp', '/api/images/crates/pubgitems-12015063.webp', 'ELITE'),
('pubgitems_12010723_x1', '헬파이어 - 벡터', '헬파이어_벡터', 'crates/pubgitems-12010723.webp', '/api/images/crates/pubgitems-12010723.webp', 'ELITE'),
('pubgitems_12010725_x1', '헬파이어 - M416', '헬파이어_m416', 'crates/pubgitems-12010725.webp', '/api/images/crates/pubgitems-12010725.webp', 'ELITE'),
('pubgitems_12010769_x1', '왕립 함대 - M16A4', '왕립_함대_m16a4', 'crates/pubgitems-12010769.webp', '/api/images/crates/pubgitems-12010769.webp', 'ELITE'),
('pubgitems_12010741_x1', '컨페티 케이크 - AUG', '컨페티_케이크_aug', 'crates/pubgitems-12010741.webp', '/api/images/crates/pubgitems-12010741.webp', 'ELITE'),
('pubgitems_12010770_x1', '왕립 함대 - 미니14', '왕립_함대_미니14', 'crates/pubgitems-12010770.webp', '/api/images/crates/pubgitems-12010770.webp', 'ELITE'),
('pubgitems_12010743_x1', '컨페티 케이크 - M416', '컨페티_케이크_m416', 'crates/pubgitems-12010743.webp', '/api/images/crates/pubgitems-12010743.webp', 'ELITE'),
('pubgitems_12010605_x1', '소울 섀클 - AKM', '소울_섀클_akm', 'crates/pubgitems-12010605.webp', '/api/images/crates/pubgitems-12010605.webp', 'ELITE'),
('pubgitems_12010606_x1', '소울 섀클 - 벡터', '소울_섀클_벡터', 'crates/pubgitems-12010606.webp', '/api/images/crates/pubgitems-12010606.webp', 'ELITE'),
('pubgitems_12010607_x1', '소울 섀클 - Mk47 뮤턴트', '소울_섀클_mk47_뮤턴트', 'crates/pubgitems-12010607.webp', '/api/images/crates/pubgitems-12010607.webp', 'ELITE'),
('pubgitems_12010617_x1', '골드 리프 - AKM', '골드_리프_akm', 'crates/pubgitems-12010617.webp', '/api/images/crates/pubgitems-12010617.webp', 'ELITE'),
('pubgitems_12010618_x1', '골드 리프 - SKS', '골드_리프_sks', 'crates/pubgitems-12010618.webp', '/api/images/crates/pubgitems-12010618.webp', 'ELITE'),
('pubgitems_12010619_x1', '골드 리프 - Mk47 뮤턴트', '골드_리프_mk47_뮤턴트', 'crates/pubgitems-12010619.webp', '/api/images/crates/pubgitems-12010619.webp', 'ELITE'),
('pubgitems_12010010_x1', '실버 - SCAR-L', '실버_scar_l', 'crates/pubgitems-12010010.webp', '/api/images/crates/pubgitems-12010010.webp', 'ELITE'),
('pubgitems_12010045_x1', '실버 - S12K', '실버_s12k', 'crates/pubgitems-12010045.webp', '/api/images/crates/pubgitems-12010045.webp', 'ELITE'),
('pubgitems_12010215_x1', '틱톡 - QBZ', '틱톡_qbz', 'crates/pubgitems-12010215.webp', '/api/images/crates/pubgitems-12010215.webp', 'ELITE'),
('pubgitems_12010738_x1', '앱스트랙트 - S1897', '앱스트랙트_s1897', 'crates/pubgitems-12010738.webp', '/api/images/crates/pubgitems-12010738.webp', 'RARE'),
('pubgitems_12010739_x1', '앱스트랙트 - 벡터', '앱스트랙트_벡터', 'crates/pubgitems-12010739.webp', '/api/images/crates/pubgitems-12010739.webp', 'RARE'),
('pubgitems_12010740_x1', '앱스트랙트 - MP9', '앱스트랙트_mp9', 'crates/pubgitems-12010740.webp', '/api/images/crates/pubgitems-12010740.webp', 'RARE'),
('pubgitems_12010595_x1', '덱핸드 - R1895', '덱핸드_r1895', 'crates/pubgitems-12010595.webp', '/api/images/crates/pubgitems-12010595.webp', 'RARE'),
('pubgitems_12010596_x1', '소용돌이 - S12K', '소용돌이_s12k', 'crates/pubgitems-12010596.webp', '/api/images/crates/pubgitems-12010596.webp', 'RARE'),
('pubgitems_12010610_x1', '소용돌이 - S686', '소용돌이_s686', 'crates/pubgitems-12010610.webp', '/api/images/crates/pubgitems-12010610.webp', 'RARE'),
('pubgitems_12010027_x1', '실버 - 벡터', '실버_벡터', 'crates/pubgitems-12010027.webp', '/api/images/crates/pubgitems-12010027.webp', 'RARE'),
('pubgitems_12010047_x1', '실버 - UMP', '실버_ump', 'crates/pubgitems-12010047.webp', '/api/images/crates/pubgitems-12010047.webp', 'RARE'),
('pubgitems_12010052_x1', '실버 - 토미 건', '실버_토미_건', 'crates/pubgitems-12010052.webp', '/api/images/crates/pubgitems-12010052.webp', 'RARE'),
('pubgitems_12010777_x1', '마린 매트 (파란색) - 낫', '마린_매트_파란색_낫', 'crates/pubgitems-12010777.webp', '/api/images/crates/pubgitems-12010777.webp', 'SPECIAL'),
('pubgitems_12010731_x1', '리사이클 - 토미 건', '리사이클_토미_건', 'crates/pubgitems-12010731.webp', '/api/images/crates/pubgitems-12010731.webp', 'SPECIAL'),
('pubgitems_12010733_x1', '리사이클 - 석궁', '리사이클_석궁', 'crates/pubgitems-12010733.webp', '/api/images/crates/pubgitems-12010733.webp', 'SPECIAL'),
('pubgitems_12010734_x1', '리사이클 - UMP', '리사이클_ump', 'crates/pubgitems-12010734.webp', '/api/images/crates/pubgitems-12010734.webp', 'SPECIAL'),
('pubgitems_12010692_x1', '파스텔 파워 - S686', '파스텔_파워_s686', 'crates/pubgitems-12010692.webp', '/api/images/crates/pubgitems-12010692.webp', 'SPECIAL'),
('pubgitems_12010736_x1', '핑거페인팅 - 마이크로 UZI', '핑거페인팅_마이크로_uzi', 'crates/pubgitems-12010736.webp', '/api/images/crates/pubgitems-12010736.webp', 'SPECIAL'),
('pubgitems_12010737_x1', '핑거페인팅 쇠지렛대', '핑거페인팅_쇠지렛대', 'crates/pubgitems-12010737.webp', '/api/images/crates/pubgitems-12010737.webp', 'SPECIAL'),
('pubgitems_12010597_x1', '덱핸드 - SLR', '덱핸드_slr', 'crates/pubgitems-12010597.webp', '/api/images/crates/pubgitems-12010597.webp', 'SPECIAL'),
('pubgitems_12010598_x1', '덱핸드 - G36C', '덱핸드_g36c', 'crates/pubgitems-12010598.webp', '/api/images/crates/pubgitems-12010598.webp', 'SPECIAL'),
('pubgitems_12010599_x1', '덱핸드 - P18C', '덱핸드_p18c', 'crates/pubgitems-12010599.webp', '/api/images/crates/pubgitems-12010599.webp', 'SPECIAL'),
('pubgitems_12010600_x1', '덱핸드 - K2', '덱핸드_k2', 'crates/pubgitems-12010600.webp', '/api/images/crates/pubgitems-12010600.webp', 'SPECIAL'),
('pubgitems_12010601_x1', '덱핸드 - S1897', '덱핸드_s1897', 'crates/pubgitems-12010601.webp', '/api/images/crates/pubgitems-12010601.webp', 'SPECIAL'),
('pubgitems_12010602_x1', '덱핸드 - 토미 건', '덱핸드_토미_건', 'crates/pubgitems-12010602.webp', '/api/images/crates/pubgitems-12010602.webp', 'SPECIAL'),
('pubgitems_12010603_x1', '덱핸드 - 마이크로 UZI', '덱핸드_마이크로_uzi', 'crates/pubgitems-12010603.webp', '/api/images/crates/pubgitems-12010603.webp', 'SPECIAL'),
('pubgitems_12010216_x1', '실버 - VSS', '실버_vss', 'crates/pubgitems-12010216.webp', '/api/images/crates/pubgitems-12010216.webp', 'SPECIAL'),
('pubgitems_12010029_x1', '실버 - S1897', '실버_s1897', 'crates/pubgitems-12010029.webp', '/api/images/crates/pubgitems-12010029.webp', 'SPECIAL'),
('pubgitems_12010204_x1', '정글 디지털 - M16A4', '정글_디지털_m16a4', 'crates/pubgitems-12010204.webp', '/api/images/crates/pubgitems-12010204.webp', 'SPECIAL'),
('pubgitems_schematics_x1', '도면', '도면', 'crates/pubgitems-schematics.webp', '/api/images/crates/pubgitems-schematics.webp', 'COMMON'),
('pubgitems_polymers_x200', '폴리머 x200', '폴리머_x200', 'crates/pubgitems-polymers.webp', '/api/images/crates/pubgitems-polymers.webp', 'COMMON'),
('pubgitems_polymers_x100', '폴리머 x100', '폴리머_x100', 'crates/pubgitems-polymers.webp', '/api/images/crates/pubgitems-polymers.webp', 'COMMON'),
('pubgitems_polymers_x50', '폴리머 x50', '폴리머_x50', 'crates/pubgitems-polymers.webp', '/api/images/crates/pubgitems-polymers.webp', 'COMMON')
ON CONFLICT (asset_key) DO UPDATE SET display_name=EXCLUDED.display_name, normalized_name=EXCLUDED.normalized_name,
  r2_key=EXCLUDED.r2_key, image_url=EXCLUDED.image_url, rarity=EXCLUDED.rarity;

INSERT INTO public.crate_templates (id, name, type, price_gcoin, bundle_price_gcoin, asset_key, normalized_name,
  r2_key, image_url, description, active, ticket_currency_code, ticket_price_single, ticket_price_bundle,
  bonus_currency_code, bonus_amount_single, bonus_amount_bundle, end_date) VALUES
('d2bb7863-17b5-43d3-bea8-215096ba1c38', '옵스큐라 - 밀수품 상자', 'contraband', 200, 1800, '14100083', '옵스큐라_밀수품_상자', 'crates/pubgitems-14100083.webp', '/api/images/crates/pubgitems-14100083.webp', 'PUBG #44.2 공식 확률표 기준 · 62종 · 개봉당 스크랩 10개', true, 'contraband_coupon', 10, 100, 'contraband_scrap', 10, 100, '2027-02-03T09:00:00+09:00')
ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, asset_key=EXCLUDED.asset_key,
  normalized_name=EXCLUDED.normalized_name, r2_key=EXCLUDED.r2_key, image_url=EXCLUDED.image_url,
  description=EXCLUDED.description, bonus_currency_code=EXCLUDED.bonus_currency_code,
  bonus_amount_single=EXCLUDED.bonus_amount_single, bonus_amount_bundle=EXCLUDED.bonus_amount_bundle;

-- Sales ended: hide the templates but keep their outcomes for history and statistics.
UPDATE public.crate_templates SET active=false
WHERE id IN ('34c78113-38af-41a6-b4ef-47ea96f58745'::uuid);

CREATE TEMP TABLE crate_catalog_outcomes (crate_id uuid, asset_key text, probability numeric) ON COMMIT DROP;
INSERT INTO crate_catalog_outcomes VALUES
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12014052_x1', 0.002000),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12012040_x1', 0.006000),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12014039_x1', 0.000500),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12014040_x1', 0.000500),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12014041_x1', 0.000500),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12014042_x1', 0.000500),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12012041_x1', 0.001000),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12012042_x1', 0.001000),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12012043_x1', 0.001000),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12011096_x1', 0.015000),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12011076_x1', 0.008000),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010930_x1', 0.008000),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010931_x1', 0.008000),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12015060_x1', 0.014200),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12015061_x1', 0.014200),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12015062_x1', 0.014200),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12015063_x1', 0.014200),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010723_x1', 0.014200),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010725_x1', 0.014200),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010769_x1', 0.014200),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010741_x1', 0.014200),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010770_x1', 0.014200),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010743_x1', 0.014200),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010605_x1', 0.014200),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010606_x1', 0.014200),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010607_x1', 0.014200),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010617_x1', 0.014200),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010618_x1', 0.014200),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010619_x1', 0.014200),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010010_x1', 0.014200),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010045_x1', 0.014200),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010215_x1', 0.014200),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010738_x1', 0.018900),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010739_x1', 0.018900),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010740_x1', 0.018900),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010595_x1', 0.018900),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010596_x1', 0.018900),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010610_x1', 0.018900),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010027_x1', 0.018900),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010047_x1', 0.018900),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010052_x1', 0.018900),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010777_x1', 0.022800),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010731_x1', 0.022800),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010733_x1', 0.022800),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010734_x1', 0.022800),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010692_x1', 0.022800),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010736_x1', 0.022800),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010737_x1', 0.022800),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010597_x1', 0.022800),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010598_x1', 0.022800),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010599_x1', 0.022800),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010600_x1', 0.022800),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010601_x1', 0.022800),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010602_x1', 0.022800),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010603_x1', 0.022800),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010216_x1', 0.022800),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010029_x1', 0.022800),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_12010204_x1', 0.022800),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_schematics_x1', 0.009000),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_polymers_x200', 0.010000),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_polymers_x100', 0.025000),
('d2bb7863-17b5-43d3-bea8-215096ba1c38'::uuid, 'pubgitems_polymers_x50', 0.076500);

-- Replace only obsolete BASE mappings of the listed templates; preserve other crates and bonus/prime pools.
DELETE FROM public.crate_item_relations r
WHERE r.drop_type='base' AND r.crate_template_id IN (SELECT crate_id FROM crate_catalog_outcomes)
AND NOT EXISTS (SELECT 1 FROM crate_catalog_outcomes o JOIN public.crate_item_assets a ON a.asset_key=o.asset_key
  WHERE o.crate_id=r.crate_template_id AND a.id=r.asset_id);

INSERT INTO public.crate_item_relations (crate_template_id, asset_id, drop_type, probability, token_count, is_prime_parcel, is_extra_crate)
SELECT o.crate_id, a.id, 'base', o.probability, 0, false, false
FROM crate_catalog_outcomes o JOIN public.crate_item_assets a ON a.asset_key=o.asset_key
ON CONFLICT (crate_template_id, asset_id, drop_type) DO UPDATE SET probability=EXCLUDED.probability,
  token_count=0, is_prime_parcel=false, is_extra_crate=false;

DO $$ BEGIN
  IF EXISTS (SELECT o.crate_id FROM (SELECT DISTINCT crate_id FROM crate_catalog_outcomes) o
    LEFT JOIN public.crate_item_relations r ON r.crate_template_id=o.crate_id AND r.drop_type='base'
    GROUP BY o.crate_id HAVING sum(r.probability) IS DISTINCT FROM 1::numeric
    OR count(r.id) <> (SELECT count(*) FROM crate_catalog_outcomes e WHERE e.crate_id=o.crate_id)) THEN
    RAISE EXCEPTION 'Crate import failed: invalid outcome count or probability total';
  END IF;
END $$;
COMMIT;
