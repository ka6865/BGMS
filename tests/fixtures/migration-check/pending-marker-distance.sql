BEGIN;
INSERT INTO public.profiles(id,nickname,role) VALUES ('99100000-0000-4000-8000-000000000001','distance tester','user');
INSERT INTO public.map_settings(map_id,categories)
SELECT id, ARRAY['Garage'] FROM unnest(ARRAY['Erangel','Miramar','Taego','Deston','Rondo','Vikendi']) AS id
ON CONFLICT (map_id) DO UPDATE SET categories = EXCLUDED.categories;
SET LOCAL ROLE service_role;
DO $$
DECLARE
  m text;
  scale float8;
  actor uuid := '99100000-0000-4000-8000-000000000001';
  d float8;
  result jsonb;
BEGIN
  FOREACH m IN ARRAY ARRAY['Erangel','Miramar','Taego','Deston','Rondo','Vikendi'] LOOP
    scale := CASE WHEN m='Erangel' THEN 1 ELSE 0.99609375 END;
    PERFORM public.create_pending_marker(actor,m,'Garage',6000,6000);
    FOREACH d IN ARRAY ARRAY[19.99,20,20.01] LOOP
      result := public.create_pending_marker(actor,m,'Garage',6000+d/scale,6000);
      IF (result->>'status') IS DISTINCT FROM (CASE WHEN d<=20 THEN 'nearby' ELSE 'ok' END) THEN
        RAISE EXCEPTION 'distance mismatch % % %',m,d,result;
      END IF;
    END LOOP;
  END LOOP;
END;
$$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','99100000-0000-4000-8000-000000000001',true);
SELECT set_config('request.jwt.claim.role','authenticated',true);
DO $$
DECLARE
  m text;
  scale float8;
  d float8;
BEGIN
  FOREACH m IN ARRAY ARRAY['Erangel','Miramar','Taego','Deston','Rondo','Vikendi'] LOOP
    scale := CASE WHEN m='Erangel' THEN 1 ELSE 0.99609375 END;
    FOREACH d IN ARRAY ARRAY[19.99,20,20.01] LOOP
      BEGIN
        INSERT INTO public.pending_markers(map_name,marker_type,x,y,weight,contributor_ids,is_notified)
        VALUES(m,'Garage',6000,6000+d/scale,1,ARRAY['99100000-0000-4000-8000-000000000001']::uuid[],false);
        IF d<=20 THEN RAISE EXCEPTION 'missed duplicate % %',m,d; END IF;
      EXCEPTION WHEN unique_violation THEN
        IF d>20 THEN RAISE; END IF;
      END;
    END LOOP;
  END LOOP;
END;
$$;
ROLLBACK;
