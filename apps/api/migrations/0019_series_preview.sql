CREATE TABLE public.series_previews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  pattern jsonb NOT NULL,
  room_version integer NOT NULL,
  dates jsonb NOT NULL,
  expires_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX series_preview_expiry ON public.series_previews(expires_at);
--> statement-breakpoint
REVOKE ALL ON public.series_previews FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.purge_series_previews()
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_count integer;
BEGIN
  DELETE FROM public.series_previews WHERE id IN (
    SELECT id FROM public.series_previews WHERE expires_at <= v_now
    ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
  );
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.purge_series_previews() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.preview_booking_series(p_actor jsonb, p_room text, p_first date, p_end date,
  p_time time, p_duration integer, p_title text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $$
DECLARE
  v_owner uuid;
  v_version integer;
  v_start timestamptz;
  v_dates jsonb;
  v_id uuid;
  v_expiry timestamptz;
BEGIN
  v_owner := public.room_domain_actor(p_actor,false);
  IF p_first IS NULL OR p_end IS NULL OR p_first < DATE '0001-01-01' OR p_end > DATE '9999-12-31'
    OR p_end < p_first OR p_end - p_first >= 84 OR p_time IS NULL
    OR extract(hour FROM p_time) >= 24 OR extract(minute FROM p_time) NOT IN (0,30)
    OR extract(second FROM p_time) <> 0 OR p_duration IS NULL OR p_duration NOT IN (30,60,90)
    OR public.room_minute(p_time) + p_duration > 1440
    OR (p_end=DATE '9999-12-31' AND (p_end-p_first)%7=0 AND public.room_minute(p_time)+p_duration=1440) THEN
    RAISE EXCEPTION 'INVALID_BOOKING' USING ERRCODE='P0001';
  END IF;
  SELECT version INTO v_version FROM public.rooms WHERE id=p_room AND active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ROOM_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  v_start := (p_first+p_time) AT TIME ZONE 'America/La_Paz';
  IF v_start <= clock_timestamp() THEN RAISE EXCEPTION 'INVALID_BOOKING' USING ERRCODE='P0001'; END IF;

  SELECT jsonb_agg(jsonb_build_object('date',to_char(day,'YYYY-MM-DD'),'status',
    CASE WHEN EXISTS (SELECT 1 FROM public.bookings b WHERE b.room_id=p_room AND b.canceled_at IS NULL
      AND b.starts_at < starts + p_duration * interval '1 minute' AND b.ends_at > starts) THEN 'occupied'
    WHEN policy.effective @> int4range(public.room_minute(p_time),public.room_minute(p_time)+p_duration)
      THEN 'available' ELSE 'closed' END) ORDER BY day)
  INTO v_dates
  FROM generate_series(0,p_end-p_first,7) AS n
  CROSS JOIN LATERAL (SELECT p_first+n AS day, (p_first+n+p_time) AT TIME ZONE 'America/La_Paz' AS starts) candidate
  CROSS JOIN LATERAL public.room_day_policy(p_room,day) policy;

  PERFORM public.purge_series_previews();
  INSERT INTO public.series_previews(employee_id,pattern,room_version,dates,expires_at)
  VALUES (v_owner,jsonb_build_object('roomId',p_room,'firstDate',to_char(p_first,'YYYY-MM-DD'),
    'endDate',to_char(p_end,'YYYY-MM-DD'),'startTime',to_char(p_time,'HH24:MI'),
    'durationMinutes',p_duration,'title',p_title),v_version,v_dates,clock_timestamp()+interval '5 minutes')
  RETURNING id,expires_at INTO v_id,v_expiry;
  IF v_start <= clock_timestamp() THEN RAISE EXCEPTION 'INVALID_BOOKING' USING ERRCODE='P0001'; END IF;
  PERFORM public.room_domain_actor(p_actor,false);
  RETURN jsonb_build_object('previewId',v_id,'expiresAt',v_expiry,'dates',v_dates);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.preview_booking_series(jsonb,text,date,date,time,integer,text) FROM PUBLIC;
