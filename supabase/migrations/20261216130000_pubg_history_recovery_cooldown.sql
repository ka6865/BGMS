CREATE OR REPLACE FUNCTION public.claim_pubg_force_refresh(
  p_lock_key text,
  p_cooldown_seconds integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  cooldown integer;
  updated_rows integer;
BEGIN
  IF p_lock_key IS NULL OR length(p_lock_key) = 0 OR length(p_lock_key) > 300 THEN
    RETURN false;
  END IF;

  cooldown := least(greatest(coalesce(p_cooldown_seconds, 60), 1), 21600);

  INSERT INTO public.pubg_refresh_locks (lock_key, claimed_at)
  VALUES (p_lock_key, now())
  ON CONFLICT (lock_key) DO UPDATE
  SET claimed_at = now()
  WHERE public.pubg_refresh_locks.claimed_at < now() - make_interval(secs => cooldown);

  GET DIAGNOSTICS updated_rows = ROW_COUNT;
  RETURN updated_rows > 0;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_pubg_force_refresh(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_pubg_force_refresh(text, integer) TO service_role;
