CREATE TABLE public.series_cancel_previews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  series_id uuid NOT NULL REFERENCES public.booking_series(id),
  revision integer NOT NULL,
  targets jsonb,
  expires_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX series_cancel_previews_expiry ON public.series_cancel_previews(expires_at);
--> statement-breakpoint
CREATE TABLE public.series_cancellations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  series_id uuid NOT NULL REFERENCES public.booking_series(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  read_at timestamptz,
  email_event_id uuid UNIQUE REFERENCES public.booking_events(id)
);
--> statement-breakpoint
CREATE TABLE public.series_cancellation_events (
  cancellation_id uuid NOT NULL REFERENCES public.series_cancellations(id),
  booking_id uuid PRIMARY KEY REFERENCES public.bookings(id),
  event_version integer NOT NULL,
  event_id uuid UNIQUE REFERENCES public.booking_events(id)
);
--> statement-breakpoint
CREATE INDEX series_cancel_events_group ON public.series_cancellation_events(cancellation_id);
--> statement-breakpoint
REVOKE ALL ON public.series_cancel_previews,public.series_cancellations,public.series_cancellation_events FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.series_cancellation_snapshot(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('count',count(*),'occurrences',jsonb_agg(
    public.booking_snapshot(e.room_id,e.room_name,e.room_location,e.starts_at,e.ends_at)
      -'roomId'-'roomLocation'-'durationMinutes' ORDER BY e.starts_at,e.booking_id))
  FROM public.series_cancellation_events link
  JOIN public.booking_events e ON e.id=link.event_id AND e.version=link.event_version
  WHERE link.cancellation_id=p_id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.series_cancellation_snapshot(uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.group_series_cancellation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_owner uuid;
BEGIN
  UPDATE public.series_cancellation_events link SET event_id=NEW.event_id
  FROM public.booking_events e,public.series_cancellations c,public.booking_series s,public.series_occurrences m
  WHERE link.booking_id=NEW.booking_id AND link.event_id IS NULL AND e.id=NEW.event_id
    AND e.booking_id=link.booking_id AND e.version=link.event_version AND e.type='BOOKING_CANCELED'
    AND e.actor_kind='employee' AND c.id=link.cancellation_id AND s.id=c.series_id
    AND m.series_id=s.id AND m.booking_id=e.booking_id AND m.employee_id=s.employee_id
  RETURNING s.employee_id INTO v_owner;
  IF NOT FOUND THEN RETURN NEW; END IF;
  PERFORM public.suppress_booking_reminders(v_owner,NEW.booking_id,false);
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.group_series_cancellation() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER group_series_cancellation BEFORE INSERT ON public.notifications
FOR EACH ROW WHEN (NEW.event_type='BOOKING_CANCELED') EXECUTE FUNCTION public.group_series_cancellation();
--> statement-breakpoint
CREATE FUNCTION public.lock_booking_series(p_booking uuid) RETURNS uuid
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
  SELECT s.id FROM public.booking_series s JOIN public.series_occurrences m ON m.series_id=s.id
  WHERE m.booking_id=p_booking FOR UPDATE OF s
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.lock_booking_series(uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.employee_series_detail(p_actor jsonb,p_series uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $$
DECLARE
  v_owner uuid;
  v_result jsonb;
BEGIN
  v_owner := public.room_domain_actor(p_actor,false);
  SELECT jsonb_build_object('seriesId',s.id,'revision',s.revision,'pattern',s.pattern,'roomName',s.room_name,
    'entries',jsonb_agg(jsonb_build_object('originalStart',m.original_start,'originalDate',
      (m.original_start AT TIME ZONE 'America/La_Paz')::date,'excluded',m.booking_id IS NULL,'booking',b.item)
      ORDER BY m.original_start)) INTO v_result
  FROM public.booking_series s JOIN public.series_occurrences m ON m.series_id=s.id
  LEFT JOIN public.booking_history_rows(v_owner,clock_timestamp()) b ON b.id=m.booking_id
  WHERE s.id=p_series AND s.employee_id=v_owner GROUP BY s.id;
  RETURN v_result;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.employee_series_detail(jsonb,uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.series_cancel_targets(p_series uuid,p_now timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('bookingId',b.id,'version',b.version,
    'roomId',b.room_id,'roomName',b.room_name_snapshot,'startsAt',b.starts_at,'endsAt',b.ends_at)
    ORDER BY b.starts_at,b.id),'[]'::jsonb)
  FROM public.series_occurrences m JOIN public.bookings b ON b.id=m.booking_id
  WHERE m.series_id=p_series AND b.canceled_at IS NULL AND b.starts_at>p_now
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.series_cancel_targets(uuid,timestamptz) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.preview_series_cancellation(p_actor jsonb,p_series uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $$
DECLARE
  v_owner uuid;
  v_revision integer;
  v_targets jsonb;
  v_preview uuid;
  v_expires timestamptz;
BEGIN
  v_owner := public.room_domain_actor(p_actor,false);
  SELECT revision,public.series_cancel_targets(id,clock_timestamp()) INTO v_revision,v_targets
  FROM public.booking_series WHERE id=p_series AND employee_id=v_owner;
  IF NOT FOUND THEN RAISE EXCEPTION 'SERIES_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  IF v_targets='[]'::jsonb THEN RAISE EXCEPTION 'ACTION_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
  INSERT INTO public.series_cancel_previews(series_id,revision,targets,expires_at)
  VALUES(p_series,v_revision,v_targets,clock_timestamp()+interval '5 minutes')
  RETURNING id,expires_at INTO v_preview,v_expires;
  RETURN jsonb_build_object('previewId',v_preview,'expiresAt',v_expires,'revision',v_revision,'targets',v_targets);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.preview_series_cancellation(jsonb,uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.cancel_booking_series(p_actor jsonb,p_key uuid,p_series uuid,p_preview uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $$
DECLARE
  v_owner uuid;
  v_command public.domain_commands%ROWTYPE;
  v_preview public.series_cancel_previews%ROWTYPE;
  v_revision integer;
  v_rooms text[];
  v_current text[];
  v_now timestamptz;
  v_group uuid;
  v_anchor uuid;
  v_ids uuid[];
  v_result jsonb;
BEGIN
  v_owner := public.room_domain_actor(p_actor,false);
  IF p_key IS NULL OR p_series IS NULL OR p_preview IS NULL THEN RAISE EXCEPTION 'INVALID_BOOKING' USING ERRCODE='P0001'; END IF;
  INSERT INTO public.domain_commands(actor_id,operation_id,action,target_id,fingerprint)
  VALUES(v_owner,p_key,'series.cancel',p_series::text,p_preview::text) ON CONFLICT(actor_id,operation_id) DO NOTHING;
  IF NOT FOUND THEN
    SELECT * INTO v_command FROM public.domain_commands WHERE actor_id=v_owner AND operation_id=p_key;
    IF v_command.action<>'series.cancel' OR v_command.target_id IS DISTINCT FROM p_series::text
      OR v_command.fingerprint IS DISTINCT FROM p_preview::text THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001';
    END IF;
    RETURN v_command.receipt;
  END IF;
  PERFORM 1 FROM public.booking_series WHERE id=p_series AND employee_id=v_owner;
  IF NOT FOUND THEN RAISE EXCEPTION 'SERIES_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  SELECT * INTO v_preview FROM public.series_cancel_previews WHERE id=p_preview AND series_id=p_series FOR UPDATE;
  IF NOT FOUND OR v_preview.expires_at+interval '24 hours'<=clock_timestamp() THEN
    RAISE EXCEPTION 'PREVIEW_NOT_FOUND' USING ERRCODE='P0001';
  END IF;
  IF v_preview.targets IS NULL OR v_preview.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'PREVIEW_EXPIRED' USING ERRCODE='P0001'; END IF;
  SELECT array_agg(DISTINCT b.room_id ORDER BY b.room_id) INTO v_rooms
  FROM public.series_occurrences m JOIN public.bookings b ON b.id=m.booking_id WHERE m.series_id=p_series;
  PERFORM id FROM public.rooms WHERE id=ANY(v_rooms) ORDER BY id FOR UPDATE;
  SELECT revision INTO v_revision FROM public.booking_series WHERE id=p_series AND employee_id=v_owner FOR UPDATE;
  PERFORM b.id FROM public.series_occurrences m JOIN public.bookings b ON b.id=m.booking_id
  WHERE m.series_id=p_series ORDER BY b.id FOR UPDATE OF b;
  SELECT array_agg(DISTINCT b.room_id ORDER BY b.room_id) INTO v_current
  FROM public.series_occurrences m JOIN public.bookings b ON b.id=m.booking_id WHERE m.series_id=p_series;
  v_now := clock_timestamp();
  IF v_preview.expires_at<=v_now THEN RAISE EXCEPTION 'PREVIEW_EXPIRED' USING ERRCODE='P0001'; END IF;
  IF v_current IS DISTINCT FROM v_rooms OR v_revision<>v_preview.revision
    OR public.series_cancel_targets(p_series,v_now) IS DISTINCT FROM v_preview.targets THEN
    RAISE EXCEPTION 'PREVIEW_CHANGED' USING ERRCODE='P0001';
  END IF;
  INSERT INTO public.series_cancellations(series_id,created_at) VALUES(p_series,v_now) RETURNING id INTO v_group;
  INSERT INTO public.series_cancellation_events(cancellation_id,booking_id,event_version)
  SELECT v_group,(target->>'bookingId')::uuid,(target->>'version')::int+1 FROM jsonb_array_elements(v_preview.targets) target;
  SELECT array_agg(booking_id ORDER BY booking_id) INTO v_ids FROM public.series_cancellation_events WHERE cancellation_id=v_group;
  UPDATE public.bookings SET canceled_at=v_now WHERE id=ANY(v_ids);
  IF EXISTS (SELECT 1 FROM public.series_cancellation_events WHERE cancellation_id=v_group AND event_id IS NULL) THEN
    RAISE EXCEPTION 'Incomplete cancellation group';
  END IF;
  SELECT event_id INTO v_anchor FROM public.series_cancellation_events WHERE cancellation_id=v_group ORDER BY booking_id LIMIT 1;
  IF public.booking_email_enabled(v_owner,'BOOKING_CANCELED') THEN
    INSERT INTO public.booking_email_jobs(event_id,employee_id,recipient_revision,due_at)
    SELECT v_anchor,v_owner,recipient_revision,v_now FROM public.employees WHERE id=v_owner AND recipient_digest IS NOT NULL;
    IF FOUND THEN UPDATE public.series_cancellations SET email_event_id=v_anchor WHERE id=v_group; END IF;
  END IF;
  UPDATE public.booking_series SET revision=revision+1 WHERE id=p_series RETURNING revision INTO v_revision;
  v_result := jsonb_build_object('seriesId',p_series,'revision',v_revision,'canceledIds',v_ids);
  UPDATE public.domain_commands SET receipt=v_result WHERE actor_id=v_owner AND operation_id=p_key;
  UPDATE public.series_cancel_previews SET targets=NULL WHERE id=p_preview;
  IF v_preview.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'PREVIEW_EXPIRED' USING ERRCODE='P0001'; END IF;
  IF EXISTS (SELECT 1 FROM public.bookings WHERE id=ANY(v_ids) AND starts_at<=clock_timestamp()) THEN
    RAISE EXCEPTION 'PREVIEW_CHANGED' USING ERRCODE='P0001';
  END IF;
  PERFORM public.room_domain_actor(p_actor,false);
  RETURN v_result;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.cancel_booking_series(jsonb,uuid,uuid,uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.purge_series_previews()
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_count integer;
  v_markers integer;
  v_cancel integer;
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
  v_cancel := greatest(v_count,v_markers);
  UPDATE public.series_cancel_previews SET targets=NULL WHERE id IN (
    SELECT id FROM public.series_cancel_previews WHERE expires_at<=v_now AND targets IS NOT NULL
    ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
  );
  GET DIAGNOSTICS v_count = ROW_COUNT;
  DELETE FROM public.series_cancel_previews WHERE id IN (
    SELECT id FROM public.series_cancel_previews WHERE expires_at<=v_now-interval '24 hours'
    ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
  );
  GET DIAGNOSTICS v_markers = ROW_COUNT;
  RETURN greatest(v_count,v_markers,v_cancel);
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.reschedule_employee_booking(p_actor jsonb,p_key uuid,p_fingerprint text,
  p_id uuid,p_version integer,p_room text,p_date date,p_start time,p_duration integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_owner uuid;
  v_command public.domain_commands%ROWTYPE;
  v_source text;
  v_locked_rooms integer;
  v_old public.bookings%ROWTYPE;
  v_room public.rooms%ROWTYPE;
  v_start timestamptz;
  v_end timestamptz;
  v_event uuid;
  v_result jsonb;
BEGIN
  v_owner := public.room_domain_actor(p_actor,false);
  INSERT INTO public.domain_commands(actor_id,operation_id,action,target_id,fingerprint)
  VALUES(v_owner,p_key,'booking.reschedule',p_id::text,p_fingerprint)
  ON CONFLICT (actor_id,operation_id) DO NOTHING;
  IF NOT FOUND THEN
    SELECT * INTO v_command FROM public.domain_commands WHERE actor_id=v_owner AND operation_id=p_key;
    IF v_command.action <> 'booking.reschedule' OR v_command.target_id IS DISTINCT FROM p_id::text
       OR v_command.fingerprint IS DISTINCT FROM p_fingerprint THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001';
    END IF;
    SELECT v_command.receipt || jsonb_build_object('title',title) INTO v_result
    FROM public.bookings WHERE id=p_id AND employee_id=v_owner;
    IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_NOT_FOUND' USING ERRCODE='P0001'; END IF;
    RETURN v_result;
  END IF;
  SELECT room_id INTO v_source FROM public.bookings WHERE id=p_id AND employee_id=v_owner;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  PERFORM id FROM public.rooms WHERE id IN (v_source,p_room) ORDER BY id FOR UPDATE;
  GET DIAGNOSTICS v_locked_rooms = ROW_COUNT;
  PERFORM public.lock_booking_series(p_id);
  SELECT * INTO v_old FROM public.bookings WHERE id=p_id AND employee_id=v_owner FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  IF v_old.room_id <> v_source THEN RAISE EXCEPTION 'retry source room' USING ERRCODE='40001'; END IF;
  IF v_old.version IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'STALE_BOOKING' USING ERRCODE='P0001'; END IF;
  IF v_old.canceled_at IS NOT NULL THEN RAISE EXCEPTION 'ACTION_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
  IF v_old.starts_at <= clock_timestamp() THEN RAISE EXCEPTION 'BOOKING_STARTED' USING ERRCODE='P0001'; END IF;
  IF p_date IS NULL OR p_date NOT BETWEEN DATE '0001-01-01' AND DATE '9999-12-31' OR p_start IS NULL
     OR p_duration IS NULL OR p_duration NOT IN (30,60,90) OR extract(minute FROM p_start) NOT IN (0,30)
     OR extract(second FROM p_start) <> 0 OR public.room_minute(p_start)+p_duration > 1440
     OR (p_date=DATE '9999-12-31' AND public.room_minute(p_start)+p_duration=1440) THEN
    RAISE EXCEPTION 'INVALID_BOOKING' USING ERRCODE='P0001';
  END IF;
  v_start := (p_date+p_start) AT TIME ZONE 'America/La_Paz';
  v_end := v_start + p_duration*interval '1 minute';
  IF v_start <= clock_timestamp() OR (v_source=p_room AND v_start=v_old.starts_at AND v_end=v_old.ends_at) THEN
    RAISE EXCEPTION 'INVALID_BOOKING' USING ERRCODE='P0001';
  END IF;
  -- A room created while the lock statement waited is visible to this
  -- later statement, but was absent from the original locking snapshot.
  IF p_room IS NULL OR v_locked_rooms <> (CASE WHEN v_source=p_room THEN 1 ELSE 2 END) THEN
    RAISE EXCEPTION 'ROOM_NOT_FOUND' USING ERRCODE='P0001';
  END IF;
  SELECT * INTO v_room FROM public.rooms WHERE id=p_room;
  IF NOT FOUND THEN RAISE EXCEPTION 'ROOM_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  IF NOT v_room.active THEN RAISE EXCEPTION 'ROOM_INACTIVE' USING ERRCODE='P0001'; END IF;
  IF NOT (SELECT effective @> int4range(public.room_minute(p_start),public.room_minute(p_start)+p_duration)
          FROM public.room_day_policy(p_room,p_date)) THEN
    RAISE EXCEPTION 'ROOM_CLOSED' USING ERRCODE='P0001';
  END IF;
  UPDATE public.bookings SET room_id=p_room,room_name_snapshot=v_room.name,room_location_snapshot=v_room.location,
    starts_at=v_start,ends_at=v_end,version=version+1 WHERE id=p_id;
  UPDATE public.booking_series SET revision=revision+1
  WHERE id=(SELECT series_id FROM public.series_occurrences WHERE booking_id=p_id);
  INSERT INTO public.booking_events(booking_id,version,type,occurred_at,actor_id,actor_kind,
    previous_room_id,previous_room_name,previous_room_location,previous_starts_at,previous_ends_at,
    room_id,room_name,room_location,starts_at,ends_at)
  VALUES(p_id,v_old.version+1,'BOOKING_RESCHEDULED',clock_timestamp(),v_owner,'employee',
    v_source,v_old.room_name_snapshot,v_old.room_location_snapshot,v_old.starts_at,v_old.ends_at,
    p_room,v_room.name,v_room.location,v_start,v_end) RETURNING id INTO v_event;
  INSERT INTO public.notifications(booking_id,event_type,event_id) VALUES(p_id,'BOOKING_RESCHEDULED',v_event);
  SELECT item INTO v_result FROM public.booking_history_rows(v_owner,clock_timestamp()) WHERE id=p_id;
  UPDATE public.domain_commands SET receipt=v_result-'title' WHERE actor_id=v_owner AND operation_id=p_key;
  IF v_old.starts_at <= clock_timestamp() THEN RAISE EXCEPTION 'BOOKING_STARTED' USING ERRCODE='P0001'; END IF;
  IF v_start <= clock_timestamp() THEN RAISE EXCEPTION 'INVALID_BOOKING' USING ERRCODE='P0001'; END IF;
  RETURN v_result;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.admin_cancel_booking(p_actor jsonb,p_key uuid,p_fingerprint text,p_id uuid,p_version integer,p_reason text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_actor uuid;
  v_command public.domain_commands%ROWTYPE;
  v_owner uuid;
  v_room text;
  v_booking public.bookings%ROWTYPE;
  v_before jsonb;
  v_after jsonb;
  v_now timestamptz;
BEGIN
  v_actor := public.room_domain_actor(p_actor,true);
  IF p_id IS NULL OR p_key IS NULL OR p_version IS NULL OR p_version<1 OR p_fingerprint IS NULL
     OR p_fingerprint !~ '^[a-f0-9]{64}$' OR p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 5 AND 200
     OR p_reason ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE='P0001';
  END IF;
  INSERT INTO public.domain_commands(actor_id,operation_id,action,target_id,fingerprint)
  VALUES(v_actor,p_key,'booking.cancel',p_id::text,p_fingerprint)
  ON CONFLICT (actor_id,operation_id) DO NOTHING;
  IF NOT FOUND THEN
    SELECT * INTO v_command FROM public.domain_commands WHERE actor_id=v_actor AND operation_id=p_key;
    IF v_command.action <> 'booking.cancel' OR v_command.target_id IS DISTINCT FROM p_id::text
       OR v_command.fingerprint IS DISTINCT FROM p_fingerprint THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001';
    END IF;
    IF v_command.receipt IS NULL THEN RAISE EXCEPTION 'TEMPORARILY_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
    RETURN v_command.receipt;
  END IF;
  SELECT employee_id,room_id INTO v_owner,v_room FROM public.bookings WHERE id=p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  IF v_owner<>v_actor THEN PERFORM 1 FROM public.employees WHERE id=v_owner FOR SHARE; END IF;
  PERFORM 1 FROM public.rooms WHERE id=v_room FOR UPDATE;
  PERFORM public.lock_booking_series(p_id);
  SELECT * INTO v_booking FROM public.bookings WHERE id=p_id AND employee_id=v_owner FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  IF v_booking.canceled_at IS NOT NULL THEN RAISE EXCEPTION 'ACTION_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
  IF v_booking.room_id<>v_room THEN RAISE EXCEPTION 'retry booking room' USING ERRCODE='40001'; END IF;
  IF v_booking.version<>p_version THEN RAISE EXCEPTION 'STALE_BOOKING' USING ERRCODE='P0001'; END IF;
  v_now := clock_timestamp();
  IF v_booking.starts_at<=v_now THEN RAISE EXCEPTION 'BOOKING_STARTED' USING ERRCODE='P0001'; END IF;
  SELECT item INTO v_before FROM public.admin_booking_rows(v_now) WHERE id=p_id;
  UPDATE public.bookings SET canceled_at=v_now WHERE id=p_id;
  UPDATE public.booking_series SET revision=revision+1
  WHERE id=(SELECT series_id FROM public.series_occurrences WHERE booking_id=p_id);
  SELECT item INTO v_after FROM public.admin_booking_rows(v_now) WHERE id=p_id;
  INSERT INTO public.domain_audit(actor_id,operation_id,target_kind,target_id,booking_owner_id,action,reason,"before","after")
  VALUES(v_actor,p_key,'booking',p_id::text,v_owner,'cancel',btrim(p_reason),v_before,v_after);
  UPDATE public.domain_commands SET receipt=v_after WHERE actor_id=v_actor AND operation_id=p_key;
  IF v_booking.starts_at<=clock_timestamp() THEN RAISE EXCEPTION 'BOOKING_STARTED' USING ERRCODE='P0001'; END IF;
  RETURN v_after;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.cancel_employee_booking(p_actor jsonb,p_booking_id uuid)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_actor uuid;
  v_room text;
  v_booking public.bookings%ROWTYPE;
  v_now timestamptz;
BEGIN
  v_actor := public.room_domain_actor(p_actor,false);
  SELECT b.room_id INTO v_room FROM public.bookings b WHERE b.id=p_booking_id AND b.employee_id=v_actor;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  PERFORM 1 FROM public.rooms WHERE id=v_room FOR UPDATE;
  PERFORM public.lock_booking_series(p_booking_id);
  SELECT * INTO v_booking FROM public.bookings b WHERE b.id=p_booking_id AND b.employee_id=v_actor FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_booking.room_id <> v_room THEN RAISE EXCEPTION 'retry booking room' USING ERRCODE='40001'; END IF;
  IF v_booking.canceled_at IS NOT NULL THEN RETURN 'canceled'; END IF;
  v_now := clock_timestamp();
  IF v_now >= v_booking.starts_at THEN RETURN 'started'; END IF;
  UPDATE public.bookings SET canceled_at=v_now WHERE id=p_booking_id;
  UPDATE public.booking_series SET revision=revision+1
  WHERE id=(SELECT series_id FROM public.series_occurrences WHERE booking_id=p_booking_id);
  IF v_booking.starts_at<=clock_timestamp() THEN RAISE EXCEPTION 'BOOKING_STARTED' USING ERRCODE='P0001'; END IF;
  RETURN 'canceled';
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.employee_booking_detail(p_actor jsonb,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_owner uuid;
  v_result jsonb;
BEGIN
  v_owner := public.room_domain_actor(p_actor,false);
  SELECT b.item || coalesce((SELECT jsonb_build_object('seriesId',m.series_id,'originalStart',m.original_start)
    FROM public.series_occurrences m WHERE m.booking_id=b.id),'{}'::jsonb) || jsonb_build_object('currentRoomName',b.current_name,'events',coalesce((
    SELECT jsonb_agg(jsonb_build_object('version',e.version,'type',e.type,'actorKind',e.actor_kind,
      'occurredAt',to_char(e.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'previous',CASE WHEN e.previous_room_id IS NOT NULL THEN public.booking_snapshot(
        e.previous_room_id,e.previous_room_name,e.previous_room_location,e.previous_starts_at,e.previous_ends_at) END,
      'current',public.booking_snapshot(e.room_id,e.room_name,e.room_location,e.starts_at,e.ends_at))
      ORDER BY e.version) FROM public.booking_events e WHERE e.booking_id=b.id
  ),'[]'::jsonb)) INTO v_result FROM public.booking_history_rows(v_owner,statement_timestamp()) b WHERE b.id=p_id;
  RETURN v_result;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.employee_notifications(p_employee_id uuid)
RETURNS TABLE(id uuid,booking_id uuid,event_type text,created_at timestamptz,read_at timestamptz,snapshot jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT n.id,n.booking_id,n.event_type,n.created_at,n.read_at,
    (public.booking_snapshot(e.room_id,e.room_name,e.room_location,e.starts_at,e.ends_at)-'durationMinutes') ||
    CASE e.type WHEN 'BOOKING_RESCHEDULED' THEN jsonb_build_object('previous',
      public.booking_snapshot(e.previous_room_id,e.previous_room_name,e.previous_room_location,
        e.previous_starts_at,e.previous_ends_at)-'durationMinutes')
    WHEN 'BOOKING_CANCELED' THEN jsonb_build_object('canceledByAdministration',e.canceled_by_administration)
    ELSE '{}'::jsonb END
  FROM public.notifications n JOIN public.bookings b ON n.booking_id=b.id
  JOIN public.booking_events e ON e.id=n.event_id AND e.booking_id=n.booking_id AND e.type=n.event_type
  WHERE b.employee_id=p_employee_id
  UNION ALL
  SELECT c.series_id,NULL::uuid,'SERIES_CONFIRMED',c.created_at,c.read_at,
    public.series_confirmation_snapshot(c.series_id) || jsonb_build_object('seriesId',c.series_id)
  FROM public.series_confirmations c JOIN public.booking_series s ON s.id=c.series_id
  WHERE s.employee_id=p_employee_id
  UNION ALL
  SELECT c.id,NULL::uuid,'SERIES_CANCELED',c.created_at,c.read_at,
    public.series_cancellation_snapshot(c.id) || jsonb_build_object('seriesId',c.series_id)
  FROM public.series_cancellations c JOIN public.booking_series s ON s.id=c.series_id
  WHERE s.employee_id=p_employee_id
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.read_employee_notification(p_employee_id uuid,p_notification_id uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  WITH updated AS (
    UPDATE public.notifications n SET read_at=coalesce(n.read_at,clock_timestamp())
    FROM public.bookings b WHERE n.id=p_notification_id AND b.id=n.booking_id AND b.employee_id=p_employee_id
    RETURNING n.id
  ), grouped AS (
    UPDATE public.series_confirmations c SET read_at=coalesce(c.read_at,clock_timestamp())
    FROM public.booking_series s WHERE c.series_id=p_notification_id AND s.id=c.series_id AND s.employee_id=p_employee_id
    RETURNING c.series_id
  ), canceled AS (
    UPDATE public.series_cancellations c SET read_at=coalesce(c.read_at,clock_timestamp())
    FROM public.booking_series s WHERE c.id=p_notification_id AND s.id=c.series_id AND s.employee_id=p_employee_id
    RETURNING c.id
  )
  SELECT EXISTS(SELECT 1 FROM updated) OR EXISTS(SELECT 1 FROM grouped) OR EXISTS(SELECT 1 FROM canceled)
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.read_all_employee_notifications(p_employee_id uuid)
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  UPDATE public.notifications n SET read_at=clock_timestamp()
  FROM public.bookings b WHERE b.id=n.booking_id AND b.employee_id=p_employee_id AND n.read_at IS NULL;
  UPDATE public.series_confirmations c SET read_at=clock_timestamp()
  FROM public.booking_series s WHERE s.id=c.series_id AND s.employee_id=p_employee_id AND c.read_at IS NULL;
  UPDATE public.series_cancellations c SET read_at=clock_timestamp()
  FROM public.booking_series s WHERE s.id=c.series_id AND s.employee_id=p_employee_id AND c.read_at IS NULL
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.booking_job_deadline(p_channel text,p_event uuid) RETURNS timestamptz
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.booking_email_deadline(p_channel,coalesce(c.created_at,x.created_at,e.occurred_at),e.starts_at)
  FROM public.booking_events e LEFT JOIN public.series_confirmations c ON c.email_event_id=e.id
  LEFT JOIN public.series_cancellations x ON x.email_event_id=e.id WHERE e.id=p_event
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.claim_booking_email() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  claimed public.booking_email_jobs%ROWTYPE;
  result jsonb;
BEGIN
  DELETE FROM public.booking_email_attempts WHERE recorded_at < clock_timestamp()-interval '30 days';
  -- A lost sending lease is ambiguous even if the relay never received the message.
  UPDATE public.booking_email_jobs SET state='uncertain',lease_until=NULL
  WHERE state='sending' AND lease_until<=clock_timestamp();
  UPDATE public.booking_email_jobs j SET state='expired',claim_token=NULL,lease_until=NULL
  FROM public.booking_events ev WHERE ev.id=j.event_id AND j.state IN ('pending','claimed')
    AND public.booking_job_deadline(j.channel,ev.id)<=clock_timestamp();
  UPDATE public.booking_email_jobs SET state='failed',claim_token=NULL,lease_until=NULL
  WHERE state='claimed' AND lease_until<=clock_timestamp() AND attempts>=4;

  SELECT j.* INTO claimed FROM public.booking_email_jobs j
  JOIN public.booking_events ev ON ev.id=j.event_id
  WHERE j.channel IN ('email','reminder') AND j.attempts<4 AND j.due_at<=clock_timestamp()
    AND (j.state='pending' OR (j.state='claimed' AND j.lease_until<=clock_timestamp()))
    AND (j.channel='reminder' OR NOT EXISTS (
      SELECT FROM public.booking_events target
      JOIN public.booking_events earlier ON earlier.booking_id=target.booking_id AND earlier.version<target.version
      LEFT JOIN public.series_confirmation_events member ON member.event_id=earlier.id
      LEFT JOIN public.series_confirmations summary ON summary.series_id=member.series_id
      JOIN public.booking_email_jobs prior ON prior.event_id=coalesce(summary.email_event_id,earlier.id)
      WHERE (target.id=ev.id OR EXISTS (
          SELECT FROM public.series_cancellations c JOIN public.series_cancellation_events link ON link.cancellation_id=c.id
          WHERE c.email_event_id=ev.id AND link.event_id=target.id AND link.event_version=target.version
        )) AND prior.channel=j.channel
        AND prior.state IN ('pending','claimed','sending','uncertain')
        AND public.booking_job_deadline(prior.channel,prior.event_id)>clock_timestamp()
    ))
  ORDER BY j.due_at, j.id LIMIT 1 FOR UPDATE OF j SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.booking_email_jobs SET state='claimed',attempts=attempts+1,
    claim_token=gen_random_uuid(),lease_until=clock_timestamp()+interval '2 minutes'
  WHERE id=claimed.id RETURNING * INTO claimed;
  SELECT jsonb_build_object('id',claimed.id,'token',claimed.claim_token,
    'issuer',oidc_issuer,'subject',oidc_subject,'clientId',recipient_client_id) INTO result
  FROM public.employees WHERE id=claimed.employee_id;
  RETURN result;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.authorize_booking_email(p_id uuid,p_token uuid,p_digest text,p_role text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  owner public.employees%ROWTYPE;
  job public.booking_email_jobs%ROWTYPE;
  ev public.booking_events%ROWTYPE;
BEGIN
  -- Match the employee-before-job lock order of booking and management writes.
  SELECT e.* INTO owner FROM public.employees e JOIN public.booking_email_jobs j ON j.employee_id=e.id
  WHERE j.id=p_id FOR UPDATE OF e;
  SELECT * INTO job FROM public.booking_email_jobs WHERE id=p_id AND claim_token=p_token
    AND state='claimed' AND lease_until>clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO ev FROM public.booking_events WHERE id=job.event_id;
  IF public.booking_job_deadline(job.channel,ev.id)<=clock_timestamp() THEN
    UPDATE public.booking_email_jobs SET state='expired',claim_token=NULL,lease_until=NULL WHERE id=p_id;
    RETURN NULL;
  END IF;
  IF owner.recipient_revision=job.recipient_revision AND
     (owner.recipient_digest IS DISTINCT FROM p_digest OR owner.access_role IS DISTINCT FROM p_role) THEN
    UPDATE public.employees SET recipient_digest=NULL WHERE id=owner.id;
    owner.recipient_digest := NULL;
  END IF;
  IF job.retry_suppressed OR (job.channel='email' AND NOT public.booking_email_enabled(owner.id,ev.type))
     OR (job.channel='reminder' AND NOT EXISTS (
       SELECT FROM public.bookings b JOIN public.notification_preferences p ON p.employee_id=b.employee_id
       JOIN public.booking_reminder_bindings r ON r.event_id=ev.id
       WHERE b.id=ev.booking_id AND b.employee_id=owner.id AND b.version=ev.version AND b.canceled_at IS NULL
         AND b.starts_at=ev.starts_at AND p.reminder AND r.recipient_revision=job.recipient_revision
     ))
     OR owner.recipient_revision<>job.recipient_revision OR owner.recipient_digest IS NULL
     OR owner.access_blocked OR owner.setup_pending OR owner.email_reverification_pending
     OR owner.last_verified_sign_in_at IS NULL OR owner.access_role IS NULL THEN
    UPDATE public.booking_email_jobs SET state='suppressed',claim_token=NULL,lease_until=NULL WHERE id=p_id;
    RETURN NULL;
  END IF;
  IF job.due_at>clock_timestamp() THEN
    UPDATE public.booking_email_jobs SET state='pending',claim_token=NULL,lease_until=NULL,attempts=attempts-1
    WHERE id=p_id;
    RETURN NULL;
  END IF;
  UPDATE public.booking_email_jobs SET state='sending',lease_until=clock_timestamp()+interval '2 minutes'
  WHERE id=p_id;
  IF job.channel='email' AND EXISTS (SELECT 1 FROM public.series_confirmations WHERE email_event_id=ev.id) THEN
    RETURN (SELECT public.series_confirmation_snapshot(series_id) || jsonb_build_object('type','SERIES_CONFIRMED')
      FROM public.series_confirmations WHERE email_event_id=ev.id);
  END IF;
  IF job.channel='email' AND EXISTS (SELECT 1 FROM public.series_cancellations WHERE email_event_id=ev.id) THEN
    RETURN (SELECT public.series_cancellation_snapshot(id) || jsonb_build_object('type','SERIES_CANCELED')
      FROM public.series_cancellations WHERE email_event_id=ev.id);
  END IF;
  RETURN jsonb_build_object('type',CASE WHEN job.channel='reminder' THEN 'BOOKING_REMINDER' ELSE ev.type END,'admin',ev.canceled_by_administration,
    'current',public.booking_snapshot(ev.room_id,ev.room_name,ev.room_location,ev.starts_at,ev.ends_at)-'roomId'-'roomLocation',
    'previous',CASE WHEN job.channel='email' AND ev.type='BOOKING_RESCHEDULED' THEN
      public.booking_snapshot(ev.previous_room_id,ev.previous_room_name,ev.previous_room_location,
        ev.previous_starts_at,ev.previous_ends_at)-'roomId'-'roomLocation' END);
END $$;
