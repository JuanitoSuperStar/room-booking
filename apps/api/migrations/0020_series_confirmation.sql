CREATE TABLE public.booking_series (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.employees(id),
  pattern jsonb NOT NULL,
  room_name text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  UNIQUE (id,employee_id)
);
--> statement-breakpoint
ALTER TABLE public.bookings ADD CONSTRAINT bookings_id_owner_unique UNIQUE (id,employee_id);
--> statement-breakpoint
CREATE TABLE public.series_occurrences (
  series_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  original_start timestamptz NOT NULL,
  booking_id uuid UNIQUE,
  PRIMARY KEY (series_id,original_start),
  FOREIGN KEY (series_id,employee_id) REFERENCES public.booking_series(id,employee_id),
  FOREIGN KEY (booking_id,employee_id) REFERENCES public.bookings(id,employee_id) DEFERRABLE INITIALLY DEFERRED
);
--> statement-breakpoint
CREATE TABLE public.series_confirmations (
  series_id uuid PRIMARY KEY REFERENCES public.booking_series(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  read_at timestamptz,
  recipient_revision integer,
  dates date[] NOT NULL,
  occurrence_count integer NOT NULL CHECK (occurrence_count BETWEEN 1 AND 12 AND occurrence_count=cardinality(dates))
);
--> statement-breakpoint
CREATE TABLE public.series_confirmation_events (
  series_id uuid NOT NULL REFERENCES public.series_confirmations(series_id),
  event_id uuid PRIMARY KEY REFERENCES public.booking_events(id),
  event_version integer NOT NULL CHECK (event_version=1)
);
--> statement-breakpoint
REVOKE ALL ON public.booking_series,public.series_occurrences,public.series_confirmations,public.series_confirmation_events FROM PUBLIC;
--> statement-breakpoint
-- Ordinary booking inserts still produce history. Redirect only series creation
-- notifications, keeping reminder bindings independent of confirmation preferences.
CREATE FUNCTION public.group_series_confirmation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_member public.series_occurrences%ROWTYPE;
  v_minutes integer;
BEGIN
  SELECT * INTO v_member FROM public.series_occurrences WHERE booking_id=NEW.booking_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  INSERT INTO public.series_confirmation_events(series_id,event_id,event_version)
  SELECT v_member.series_id,id,version FROM public.booking_events
  WHERE id=NEW.event_id AND booking_id=v_member.booking_id AND version=1;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invalid series confirmation event'; END IF;
  INSERT INTO public.booking_reminder_bindings(event_id,recipient_revision)
  SELECT NEW.event_id,CASE WHEN recipient_digest IS NOT NULL THEN recipient_revision END
  FROM public.employees WHERE id=v_member.employee_id;
  SELECT reminder_minutes INTO v_minutes FROM public.notification_preferences
  WHERE employee_id=v_member.employee_id AND reminder;
  IF FOUND THEN
    PERFORM public.schedule_booking_reminder(v_member.employee_id,NEW.event_id,v_minutes,clock_timestamp());
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.group_series_confirmation() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER group_series_confirmation BEFORE INSERT ON public.notifications
FOR EACH ROW WHEN (NEW.event_type='BOOKING_CONFIRMED') EXECUTE FUNCTION public.group_series_confirmation();
--> statement-breakpoint
CREATE TABLE public.expired_series_previews (
  id uuid PRIMARY KEY,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX expired_series_preview_expiry ON public.expired_series_previews(expires_at);
--> statement-breakpoint
REVOKE ALL ON public.expired_series_previews FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.purge_series_previews()
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_count integer;
  v_markers integer;
BEGIN
  WITH removed AS (
    DELETE FROM public.series_previews WHERE id IN (
      SELECT id FROM public.series_previews WHERE expires_at<=v_now
      ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    ) RETURNING id,employee_id,expires_at
  )
  INSERT INTO public.expired_series_previews(id,employee_id,expires_at)
  SELECT id,employee_id,expires_at FROM removed;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  DELETE FROM public.expired_series_previews WHERE id IN (
    SELECT id FROM public.expired_series_previews WHERE expires_at<=v_now-interval '24 hours'
    ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
  );
  GET DIAGNOSTICS v_markers = ROW_COUNT;
  RETURN greatest(v_count,v_markers);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.confirm_booking_series(p_actor jsonb,p_key uuid,p_preview uuid,p_excluded date[])
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='UTC' SET datestyle='ISO, YMD' AS $$
DECLARE
  v_owner uuid;
  v_command public.domain_commands%ROWTYPE;
  v_preview public.series_previews%ROWTYPE;
  v_room public.rooms%ROWTYPE;
  v_series uuid;
  v_booking uuid;
  v_date date;
  v_start timestamptz;
  v_first timestamptz;
  v_time time;
  v_duration integer;
  v_excluded date[];
  v_changes jsonb := '[]';
  v_reason text;
  v_bookings jsonb := '[]';
  v_result jsonb;
BEGIN
  v_owner := public.room_domain_actor(p_actor,false);
  IF p_key IS NULL OR p_preview IS NULL OR p_excluded IS NULL OR cardinality(p_excluded)>12
    OR array_ndims(p_excluded)>1 OR cardinality(p_excluded)<>(SELECT count(DISTINCT d) FROM unnest(p_excluded) d) THEN
    RAISE EXCEPTION 'INVALID_BOOKING' USING ERRCODE='P0001';
  END IF;
  SELECT ARRAY(SELECT d FROM unnest(p_excluded) d ORDER BY d) INTO v_excluded;
  INSERT INTO public.domain_commands(actor_id,operation_id,action,target_id,fingerprint)
  VALUES(v_owner,p_key,'series.confirm',p_preview::text,v_excluded::text)
  ON CONFLICT(actor_id,operation_id) DO NOTHING;
  IF NOT FOUND THEN
    SELECT * INTO v_command FROM public.domain_commands WHERE actor_id=v_owner AND operation_id=p_key;
    IF v_command.action<>'series.confirm' OR v_command.target_id IS DISTINCT FROM p_preview::text
      OR v_command.fingerprint IS DISTINCT FROM v_excluded::text THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001';
    END IF;
    RETURN v_command.receipt;
  END IF;
  SELECT * INTO v_preview FROM public.series_previews WHERE id=p_preview AND employee_id=v_owner FOR UPDATE;
  IF NOT FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM public.expired_series_previews WHERE id=p_preview AND employee_id=v_owner
      AND expires_at+interval '24 hours'>clock_timestamp()) THEN
      RAISE EXCEPTION 'PREVIEW_NOT_FOUND' USING ERRCODE='P0001';
    END IF;
    RAISE EXCEPTION 'PREVIEW_EXPIRED' USING ERRCODE='P0001';
  END IF;
  IF v_preview.expires_at+interval '24 hours'<=clock_timestamp() THEN
    RAISE EXCEPTION 'PREVIEW_NOT_FOUND' USING ERRCODE='P0001';
  END IF;
  IF v_preview.expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION 'PREVIEW_EXPIRED' USING ERRCODE='P0001';
  END IF;
  IF cardinality(v_excluded)>=jsonb_array_length(v_preview.dates)
    OR EXISTS (SELECT 1 FROM unnest(v_excluded) d WHERE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_preview.dates) entry WHERE (entry->>'date')::date=d))
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_preview.dates) entry
      WHERE entry->>'status'<>'available' AND NOT ((entry->>'date')::date=ANY(v_excluded))) THEN
    RAISE EXCEPTION 'INVALID_BOOKING' USING ERRCODE='P0001';
  END IF;
  SELECT * INTO v_room FROM public.rooms WHERE id=v_preview.pattern->>'roomId' FOR UPDATE;
  IF v_preview.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'PREVIEW_EXPIRED' USING ERRCODE='P0001'; END IF;
  v_time := (v_preview.pattern->>'startTime')::time;
  v_duration := (v_preview.pattern->>'durationMinutes')::integer;
  FOR v_date IN SELECT (entry->>'date')::date FROM jsonb_array_elements(v_preview.dates) entry LOOP
    CONTINUE WHEN v_date=ANY(v_excluded);
    v_start := (v_date+v_time) AT TIME ZONE 'America/La_Paz';
    v_first := least(v_first,v_start);
    v_reason := CASE
      WHEN v_room.id IS NULL OR NOT v_room.active THEN 'inactive'
      WHEN v_start<=clock_timestamp() THEN 'started'
      WHEN EXISTS (SELECT 1 FROM public.bookings b WHERE b.room_id=v_room.id AND b.canceled_at IS NULL
        AND b.starts_at < v_start + v_duration * interval '1 minute' AND b.ends_at > v_start) THEN 'occupied'
      WHEN NOT (SELECT effective @> int4range(public.room_minute(v_time),public.room_minute(v_time)+v_duration)
        FROM public.room_day_policy(v_room.id,v_date)) THEN 'closed'
      WHEN v_room.version<>v_preview.room_version THEN 'room_changed'
    END;
    IF v_reason IS NOT NULL THEN
      v_changes := v_changes || jsonb_build_object('date',v_date,'reason',v_reason);
    END IF;
  END LOOP;
  IF v_changes<>'[]'::jsonb THEN
    RAISE EXCEPTION 'PREVIEW_CHANGED' USING ERRCODE='P0001', DETAIL=v_changes::text;
  END IF;
  INSERT INTO public.booking_series(employee_id,pattern,room_name)
  VALUES(v_owner,v_preview.pattern,v_room.name) RETURNING id INTO v_series;
  INSERT INTO public.series_confirmations(series_id,recipient_revision,dates,occurrence_count)
  SELECT v_series,CASE WHEN recipient_digest IS NOT NULL AND public.booking_email_enabled(v_owner,'BOOKING_CONFIRMED')
    THEN recipient_revision END,
    ARRAY(SELECT (entry->>'date')::date FROM jsonb_array_elements(v_preview.dates) entry
      WHERE NOT ((entry->>'date')::date=ANY(v_excluded)) ORDER BY 1),
    jsonb_array_length(v_preview.dates)-cardinality(v_excluded)
  FROM public.employees WHERE id=v_owner;
  FOR v_date IN SELECT (entry->>'date')::date FROM jsonb_array_elements(v_preview.dates) entry LOOP
    v_start := (v_date+v_time) AT TIME ZONE 'America/La_Paz';
    v_booking := CASE WHEN v_date=ANY(v_excluded) THEN NULL ELSE gen_random_uuid() END;
    INSERT INTO public.series_occurrences(series_id,employee_id,original_start,booking_id)
    VALUES(v_series,v_owner,v_start,v_booking);
    CONTINUE WHEN v_booking IS NULL;
    INSERT INTO public.bookings(id,room_id,employee_id,starts_at,ends_at,title)
    VALUES(v_booking,v_room.id,v_owner,v_start,v_start+v_duration*interval '1 minute',v_preview.pattern->>'title');
    v_bookings := v_bookings || jsonb_build_object('bookingId',v_booking,'originalDate',v_date);
  END LOOP;
  v_result := jsonb_build_object('seriesId',v_series,'revision',1,'excludedDates',v_excluded,'bookings',v_bookings);
  UPDATE public.domain_commands SET receipt=v_result WHERE actor_id=v_owner AND operation_id=p_key;
  DELETE FROM public.series_previews WHERE id=p_preview;
  INSERT INTO public.expired_series_previews(id,employee_id,expires_at) VALUES(p_preview,v_owner,v_preview.expires_at);
  IF v_preview.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'PREVIEW_EXPIRED' USING ERRCODE='P0001'; END IF;
  IF v_first<=clock_timestamp() THEN
    RAISE EXCEPTION 'PREVIEW_CHANGED' USING ERRCODE='P0001',
      DETAIL=jsonb_build_array(jsonb_build_object('date',(v_first AT TIME ZONE 'America/La_Paz')::date,'reason','started'))::text;
  END IF;
  PERFORM public.room_domain_actor(p_actor,false);
  RETURN v_result;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.confirm_booking_series(jsonb,uuid,uuid,date[]) FROM PUBLIC;
