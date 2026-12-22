-- Additive, idempotent migration: ultra-lightweight daily aggregated usage tracking
-- Tuned for Supabase Free tier (Postgres HOT updates via fillfactor = 80 and zero secondary indexes).

CREATE TABLE IF NOT EXISTS public.user_daily_usage (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  usage_date date NOT NULL,
  module_key text NOT NULL,
  active_seconds integer NOT NULL DEFAULT 0 CHECK (active_seconds >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_daily_usage_pkey PRIMARY KEY (user_id, usage_date, module_key)
) WITH (fillfactor = 80);

-- Ensure fillfactor = 80 even if the table already existed
ALTER TABLE public.user_daily_usage SET (fillfactor = 80);

ALTER TABLE public.user_daily_usage ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.user_daily_usage FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.user_daily_usage TO authenticated;

DROP POLICY IF EXISTS "Users can read own daily usage" ON public.user_daily_usage;
CREATE POLICY "Users can read own daily usage"
  ON public.user_daily_usage
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

CREATE OR REPLACE FUNCTION public.increment_user_daily_usage(
  p_module_key text,
  p_seconds integer
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid;
  v_usage_date date;
  v_seconds integer;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF p_seconds IS NULL OR p_seconds < 1 OR p_seconds > 300 THEN
    RAISE EXCEPTION 'Invalid active seconds delta (must be between 1 and 300)';
  END IF;

  IF p_module_key IS NULL OR p_module_key NOT IN (
    'dashboard',
    'operations',
    'sales',
    'gate',
    'purchases',
    'expenses',
    'utilities',
    'profitability',
    'inventory',
    'sops',
    'people',
    'uniforms',
    'reports',
    'marketing',
    'settings'
  ) THEN
    RAISE EXCEPTION 'Invalid module key';
  END IF;

  v_usage_date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_seconds := p_seconds;

  INSERT INTO public.user_daily_usage (user_id, usage_date, module_key, active_seconds, updated_at)
  VALUES (v_uid, v_usage_date, p_module_key, v_seconds, now())
  ON CONFLICT (user_id, usage_date, module_key)
  DO UPDATE SET
    active_seconds = public.user_daily_usage.active_seconds + EXCLUDED.active_seconds,
    updated_at = now();
END;
$$;

REVOKE ALL ON FUNCTION public.increment_user_daily_usage(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.increment_user_daily_usage(text, integer) TO authenticated;
