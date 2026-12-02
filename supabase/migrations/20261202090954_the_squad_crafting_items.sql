-- 특수 제작: https://pubg.com/ko/news/11404
-- Images: source URLs are recorded in data/crates/pubg-44-2.json.
BEGIN;
INSERT INTO public.crate_item_assets (asset_key, display_name, normalized_name, r2_key, image_url, rarity) VALUES
('pubgitems_13001708_imprint_x1', 'THE SQUAD 안유진 세트 도안', 'the_squad_안유진_세트_도안', 'crates/pubgitems-13001708.webp', '/api/images/crates/pubgitems-13001708.webp', 'LEGENDARY'),
('pubgitems_13001709_imprint_x1', 'THE SQUAD 가을 세트 도안', 'the_squad_가을_세트_도안', 'crates/pubgitems-13001709.webp', '/api/images/crates/pubgitems-13001709.webp', 'LEGENDARY'),
('pubgitems_13001710_imprint_x1', 'THE SQUAD 레이 세트 도안', 'the_squad_레이_세트_도안', 'crates/pubgitems-13001710.webp', '/api/images/crates/pubgitems-13001710.webp', 'LEGENDARY'),
('pubgitems_13001711_imprint_x1', 'THE SQUAD 장원영 세트 도안', 'the_squad_장원영_세트_도안', 'crates/pubgitems-13001711.webp', '/api/images/crates/pubgitems-13001711.webp', 'LEGENDARY'),
('pubgitems_13001712_imprint_x1', 'THE SQUAD 리즈 세트 도안', 'the_squad_리즈_세트_도안', 'crates/pubgitems-13001712.webp', '/api/images/crates/pubgitems-13001712.webp', 'LEGENDARY'),
('pubgitems_13001713_imprint_x1', 'THE SQUAD 이서 세트 도안', 'the_squad_이서_세트_도안', 'crates/pubgitems-13001713.webp', '/api/images/crates/pubgitems-13001713.webp', 'LEGENDARY'),
('pubgitems_13001714_imprint_x1', 'THE SQUAD RENEGADE 이모트 세트 도안', 'the_squad_renegade_이모트_세트_도안', 'crates/pubgitems-13001714.webp', '/api/images/crates/pubgitems-13001714.webp', 'EPIC'),
('pubgitems_12011107_imprint_x1', 'THE SQUAD - ACE32 도안', 'the_squad_ace32_도안', 'crates/pubgitems-12011107.webp', '/api/images/crates/pubgitems-12011107.webp', 'EPIC'),
('pubgitems_13001715_imprint_x1', 'THE SQUAD 헬멧 세트 도안', 'the_squad_헬멧_세트_도안', 'crates/pubgitems-13001715.webp', '/api/images/crates/pubgitems-13001715.webp', 'LEGENDARY'),
('pubgitems_13001716_imprint_x1', 'THE SQUAD 배낭 세트 도안', 'the_squad_배낭_세트_도안', 'crates/pubgitems-13001716.webp', '/api/images/crates/pubgitems-13001716.webp', 'LEGENDARY'),
('pubgitems_credit_x6000', '크레딧 x6000', '크레딧_x6000', 'crates/pubgitems-credit.webp', '/api/images/crates/pubgitems-credit.webp', 'COMMON')
ON CONFLICT (asset_key) DO UPDATE SET display_name=EXCLUDED.display_name, normalized_name=EXCLUDED.normalized_name,
  r2_key=EXCLUDED.r2_key, image_url=EXCLUDED.image_url, rarity=EXCLUDED.rarity;

DELETE FROM public.craftable_items WHERE season_key='2026_the_squad';

INSERT INTO public.craftable_items (season_key, display_name, token_cost, category, asset_id)
SELECT '2026_the_squad', v.display_name, v.token_cost, v.category, a.id
FROM (VALUES
('THE SQUAD 안유진 세트 도안', 2000, '세트', 'pubgitems_13001708_imprint_x1'),
('THE SQUAD 가을 세트 도안', 2000, '세트', 'pubgitems_13001709_imprint_x1'),
('THE SQUAD 레이 세트 도안', 2000, '세트', 'pubgitems_13001710_imprint_x1'),
('THE SQUAD 장원영 세트 도안', 2000, '세트', 'pubgitems_13001711_imprint_x1'),
('THE SQUAD 리즈 세트 도안', 2000, '세트', 'pubgitems_13001712_imprint_x1'),
('THE SQUAD 이서 세트 도안', 2000, '세트', 'pubgitems_13001713_imprint_x1'),
('THE SQUAD RENEGADE 이모트 세트 도안', 750, '이모트', 'pubgitems_13001714_imprint_x1'),
('THE SQUAD - ACE32 도안', 500, '무기', 'pubgitems_12011107_imprint_x1'),
('THE SQUAD 헬멧 세트 도안', 500, '세트', 'pubgitems_13001715_imprint_x1'),
('THE SQUAD 배낭 세트 도안', 500, '세트', 'pubgitems_13001716_imprint_x1'),
('THE SQUAD 화물 티켓', 200, '재화', NULL),
('크레딧 x6000', 200, '재화', 'pubgitems_credit_x6000'),
('장인 토큰 x100', 750, '재화', NULL),
('열쇠 x3', 180, '재화', NULL),
('열쇠', 60, '재화', NULL),
('열쇠 조각', 20, '재화', NULL)
) AS v(display_name, token_cost, category, asset_key)
LEFT JOIN public.crate_item_assets a ON a.asset_key=v.asset_key;

DO $$ BEGIN
  IF (SELECT count(*) FROM public.craftable_items WHERE season_key='2026_the_squad') <> 16
    OR EXISTS (SELECT 1 FROM public.craftable_items WHERE season_key='2026_the_squad'
      AND asset_id IS NULL AND display_name NOT IN ('THE SQUAD 화물 티켓', '장인 토큰 x100', '열쇠 x3', '열쇠', '열쇠 조각')) THEN
    RAISE EXCEPTION 'Crafting import failed: invalid item count or missing asset';
  END IF;
END $$;
COMMIT;
