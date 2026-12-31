BEGIN;
-- 제보 좌표는 남서 원점 이미지 칸이다. 20m 경계의 부동소수점 반올림만 허용한다.
-- pending_marker_category_allowed가 허용하는 대형 6개 맵에 적용한다.
CREATE OR REPLACE FUNCTION public.validate_legacy_pending_marker_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF current_user <> 'authenticated' THEN RETURN NEW; END IF;
  IF NOT coalesce(public.pending_marker_category_allowed(NEW.map_name,NEW.marker_type),false) THEN
    RAISE EXCEPTION 'Inactive report category' USING ERRCODE='23514';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('pending-marker:' || NEW.map_name || ':' || NEW.marker_type,0));
  IF EXISTS(SELECT 1 FROM public.pending_markers WHERE map_name=NEW.map_name AND marker_type=NEW.marker_type
    AND (x-NEW.x)^2 + (y-NEW.y)^2 <= (20.0 / CASE WHEN NEW.map_name='Erangel' THEN 1.0 ELSE 8160.0/8192 END + 1e-9)^2) THEN
    RAISE EXCEPTION 'Nearby report already exists' USING ERRCODE='23505';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.validate_legacy_pending_marker_insert() FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.create_pending_marker(
  p_actor_user_id uuid, p_map_name text, p_marker_type text, p_x double precision, p_y double precision
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE marker_id uuid;
BEGIN
  IF p_actor_user_id IS NULL OR p_map_name IS NULL OR p_marker_type IS NULL
     OR length(p_map_name) NOT BETWEEN 1 AND 128 OR length(p_marker_type) NOT BETWEEN 1 AND 128
     OR p_x IS NULL OR p_y IS NULL OR NOT(p_x BETWEEN 0 AND 8192) OR NOT(p_y BETWEEN 0 AND 8192) THEN
    RAISE EXCEPTION 'Invalid report' USING ERRCODE='22023';
  END IF;
  IF NOT coalesce(public.pending_marker_category_allowed(p_map_name,p_marker_type),false) THEN
    RAISE EXCEPTION 'Inactive report category' USING ERRCODE='22023';
  END IF;
  -- 같은 지도/종류의 근접 확인과 등록을 직렬화한다.
  PERFORM pg_advisory_xact_lock(hashtextextended('pending-marker:' || p_map_name || ':' || p_marker_type,0));
  SELECT id INTO marker_id FROM public.pending_markers
  WHERE map_name=p_map_name AND marker_type=p_marker_type
    AND (x-p_x)^2 + (y-p_y)^2 <= (20.0 / CASE WHEN p_map_name='Erangel' THEN 1.0 ELSE 8160.0/8192 END + 1e-9)^2
  ORDER BY (x-p_x)^2 + (y-p_y)^2 LIMIT 1;
  IF FOUND THEN RETURN jsonb_build_object('status','nearby','id',marker_id); END IF;
  INSERT INTO public.pending_markers(map_name,marker_type,x,y,weight,contributor_ids,is_notified,down_weight,downvoter_ids,is_down_notified)
  VALUES(p_map_name,p_marker_type,p_x,p_y,1,ARRAY[p_actor_user_id],false,0,'{}'::uuid[],false)
  RETURNING id INTO marker_id;
  RETURN jsonb_build_object('status','ok','id',marker_id);
END;
$$;
REVOKE ALL ON FUNCTION public.create_pending_marker(uuid,text,text,double precision,double precision) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_pending_marker(uuid,text,text,double precision,double precision) TO service_role;
COMMIT;
