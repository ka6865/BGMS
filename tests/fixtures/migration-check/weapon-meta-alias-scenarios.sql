-- 가장 이른 실제 패치인 42.3의 14일 비교 구간보다 앞선 날짜를 사용한다.
insert into public.weapon_meta_patches values ('alias-test','2026-07-20T00:00:00Z','2026-07-21T00:00:00Z','confirmed');
insert into public.weapon_meta_match_samples (match_id,platform,player_id,played_at,match_type,weapon_name,weapon_category,active_pick,total_damage,total_kills,total_dbnos,first_sec_hits,sustained_hits,sustained_burst_count,patch_version) values
 ('m1','steam','player','2026-07-22T00:00:00Z','official','FamasG2','AR',true,100,1,0,1,2,1,'alias-test'),
 ('m1','steam','player','2026-07-22T00:00:00Z','official','파마스','AR',true,50,0,1,1,3,1,'alias-test'),
 ('m2','steam','player','2026-07-22T00:00:00Z','official','DuncansHK416','AR',true,150,1,0,1,2,1,'alias-test'),
 ('m3','steam','player','2026-07-22T00:00:00Z','official','LunchmeatsAK47','AR',true,200,0,1,1,2,1,'alias-test'),
 ('m4','steam','player','2026-07-22T00:00:00Z','official','JuliesKar98k','SR',true,40,0,1,1,0,0,'alias-test'),
 ('m4','steam','player','2026-07-22T00:00:00Z','official','Kar98k','SR',true,60,1,0,1,0,0,'alias-test'),
 ('crossbow-pre','steam','player','2026-12-01T23:59:59Z','official','석궁','CROSSBOW',true,35,0,0,1,0,0,'44.2'),
 ('revo7-maintenance','steam','player','2026-12-02T07:15:59Z','official','연발 석궁','CROSSBOW',true,900,0,0,1,0,0,'44.2'),
 ('revo7-post','steam','player','2026-12-02T07:16:00Z','official','연발 석궁','CROSSBOW',true,55,0,1,1,0,0,'44.2');
do $$
declare report jsonb; famas jsonb; kar98k jsonb;
begin
 report := public.get_weapon_meta_patch_report('alias-test','all');
 select x into famas from jsonb_array_elements(report->'comparison') x where x->>'weapon_name'='파마스';
 if (famas->>'active_pick_count')::int <> 1 or (famas->>'total_damage')::numeric <> 150 then raise exception 'alias match dedup failed: %',famas; end if;
 if exists(select 1 from jsonb_array_elements(report->'comparison') x where x->>'weapon_name' in ('FamasG2','DuncansHK416','LunchmeatsAK47','JuliesKar98k')) then raise exception 'alias remains'; end if;
 select x into kar98k from jsonb_array_elements(report->'comparison') x where x->>'weapon_name'='Kar98k';
 if kar98k is null or (kar98k->>'active_pick_count')::int <> 1 or (kar98k->>'total_damage')::numeric <> 100 then raise exception 'Kar98k alias aggregation failed: %',kar98k; end if;
 if not exists(select 1 from jsonb_array_elements(report->'comparison') x where x->>'weapon_name'='M416') or not exists(select 1 from jsonb_array_elements(report->'comparison') x where x->>'weapon_name'='AKM') then raise exception 'canonical names missing'; end if;
 if not exists(select 1 from jsonb_array_elements(report->'dailyWeaponTrend') x where x->>'weapon_name'='파마스' and (x->>'weapon_pick_count')::int=1) then raise exception 'daily trend mismatch'; end if;
 if not exists(select 1 from jsonb_array_elements(report->'dailyWeaponTrend') x where x->>'weapon_name'='Kar98k' and (x->>'weapon_pick_count')::int=1) then raise exception 'Kar98k trend mismatch'; end if;
 report := public.get_weapon_meta_patch_report('44.2','official');
 if report->>'timingStatus' <> 'confirmed' or (report->>'patchStartedAt')::timestamptz <> '2026-12-02T07:16:00Z' then raise exception '44.2 PC boundary mismatch'; end if;
 if not exists(select 1 from jsonb_array_elements(report->'comparison') x where x->>'weapon_name'='석궁' and x->>'period'='pre' and x->>'weapon_category'='CROSSBOW' and (x->>'total_damage')::numeric=35) then raise exception 'Crossbow pre sample missing'; end if;
 if not exists(select 1 from jsonb_array_elements(report->'comparison') x where x->>'weapon_name'='연발 석궁' and x->>'period'='post' and x->>'weapon_category'='CROSSBOW' and (x->>'total_damage')::numeric=55) then raise exception 'Repeating Crossbow post sample mismatch'; end if;
end $$;
