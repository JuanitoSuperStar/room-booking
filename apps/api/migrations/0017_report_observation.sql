CREATE OR REPLACE FUNCTION public.create_employee_booking(p_actor jsonb,p_room text,p_date date,p_start time,p_duration integer,p_title text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_actor uuid;
  v_room public.rooms%ROWTYPE;
  v_start timestamptz;
  v_end timestamptz;
  v_id uuid;
BEGIN
  v_actor := public.room_domain_actor(p_actor,false);
  IF p_date IS NULL OR p_start IS NULL OR p_duration NOT IN (30,60,90) OR p_duration IS NULL OR
     public.room_minute(p_start)+p_duration > 1440 OR
     (p_date=DATE '9999-12-31' AND public.room_minute(p_start)+p_duration=1440) OR
     extract(minute FROM p_start) NOT IN (0,30) OR extract(second FROM p_start) <> 0 THEN
    RAISE EXCEPTION 'INVALID_BOOKING' USING ERRCODE = 'P0001';
  END IF;
  v_start := (p_date + p_start) AT TIME ZONE 'America/La_Paz';
  v_end := v_start + p_duration * interval '1 minute';
  SELECT * INTO v_room FROM public.rooms WHERE id=p_room FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ROOM_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  IF NOT v_room.active THEN RAISE EXCEPTION 'ROOM_INACTIVE' USING ERRCODE = 'P0001'; END IF;
  IF v_start <= clock_timestamp() THEN RAISE EXCEPTION 'INVALID_BOOKING' USING ERRCODE = 'P0001'; END IF;
  IF NOT (SELECT effective @> int4range(public.room_minute(p_start),public.room_minute(p_start)+p_duration)
          FROM public.room_day_policy(p_room,p_date)) THEN
    RAISE EXCEPTION 'ROOM_CLOSED' USING ERRCODE='P0001';
  END IF;
  INSERT INTO public.bookings(room_id,employee_id,starts_at,ends_at,title) VALUES(p_room,v_actor,v_start,v_end,p_title) RETURNING id INTO v_id;
  IF v_start <= clock_timestamp() THEN RAISE EXCEPTION 'INVALID_BOOKING' USING ERRCODE = 'P0001'; END IF;
  RETURN v_id;
END;
$$;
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
  SELECT * INTO v_booking FROM public.bookings WHERE id=p_id AND employee_id=v_owner FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  IF v_booking.canceled_at IS NOT NULL THEN RAISE EXCEPTION 'ACTION_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
  IF v_booking.room_id<>v_room THEN RAISE EXCEPTION 'retry booking room' USING ERRCODE='40001'; END IF;
  IF v_booking.version<>p_version THEN RAISE EXCEPTION 'STALE_BOOKING' USING ERRCODE='P0001'; END IF;
  v_now := clock_timestamp();
  IF v_booking.starts_at<=v_now THEN RAISE EXCEPTION 'BOOKING_STARTED' USING ERRCODE='P0001'; END IF;
  SELECT item INTO v_before FROM public.admin_booking_rows(v_now) WHERE id=p_id;
  UPDATE public.bookings SET canceled_at=v_now WHERE id=p_id;
  SELECT item INTO v_after FROM public.admin_booking_rows(v_now) WHERE id=p_id;
  INSERT INTO public.domain_audit(actor_id,operation_id,target_kind,target_id,booking_owner_id,action,reason,"before","after")
  VALUES(v_actor,p_key,'booking',p_id::text,v_owner,'cancel',btrim(p_reason),v_before,v_after);
  UPDATE public.domain_commands SET receipt=v_after WHERE actor_id=v_actor AND operation_id=p_key;
  IF v_booking.starts_at<=clock_timestamp() THEN RAISE EXCEPTION 'BOOKING_STARTED' USING ERRCODE='P0001'; END IF;
  RETURN v_after;
END $$;
--> statement-breakpoint
-- Owner-only input capture. Call in a short Read Committed transaction and
-- commit before aggregating. VOLATILE gives each SQL statement a fresh snapshot.
CREATE FUNCTION public.capture_report_input(p_rooms text[], p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_rooms text[] := p_rooms;
  v_count integer;
  v_result jsonb;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed'
    OR p_from IS NULL OR p_to IS NULL OR p_from < DATE '0001-01-01'
    OR p_to > DATE '9999-12-31' OR p_to < p_from OR p_to - p_from >= 366 THEN
    RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE='P0001';
  END IF;
  PERFORM set_config('lock_timeout','3s',true);
  IF v_rooms IS NULL THEN
    PERFORM pg_advisory_xact_lock_shared(7316,1);
    SELECT ARRAY(SELECT id FROM public.rooms ORDER BY id LIMIT 101) INTO v_rooms;
  ELSIF cardinality(v_rooms)=0 OR array_ndims(v_rooms)<>1 THEN
    RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE='P0001';
  END IF;
  IF cardinality(v_rooms)>100 THEN
    RAISE EXCEPTION 'REPORT_TOO_LARGE' USING ERRCODE='P0001';
  END IF;
  PERFORM id FROM public.rooms WHERE id=ANY(v_rooms) ORDER BY id FOR SHARE;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count<>cardinality(v_rooms) THEN
    RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE='P0001';
  END IF;

  -- This must be a separate statement from the lock acquisition above.
  WITH bounds AS MATERIALIZED (
    SELECT clock_timestamp() AS observed,
      p_from::timestamp AT TIME ZONE 'America/La_Paz' AS lo,
      (p_to+1)::timestamp AT TIME ZONE 'America/La_Paz' AS hi
  ), coverage AS MATERIALIZED (
    SELECT c.* FROM public.room_policy_coverage c, bounds b
    WHERE c.room_id=ANY(v_rooms) AND c.started_at<b.hi
      AND (c.ended_at IS NULL OR c.ended_at>b.lo)
    LIMIT 10001
  ), policies AS MATERIALIZED (
    SELECT h.* FROM public.room_policy_history h JOIN coverage c
      ON c.room_id=h.room_id AND c.started_at=h.coverage_start
    CROSS JOIN bounds b
    WHERE h.effective_at<b.hi AND (h.effective_at>=b.lo OR h.version=(
      SELECT max(prev.version) FROM public.room_policy_history prev
      WHERE prev.room_id=h.room_id AND prev.coverage_start=h.coverage_start AND prev.effective_at<b.lo))
    LIMIT 10001
  ), reservations AS MATERIALIZED (
    SELECT r.room_id,r.starts_at,r.ends_at,r.canceled_at IS NOT NULL AS canceled
    FROM public.bookings r, bounds b
    WHERE r.room_id=ANY(v_rooms) AND r.starts_at<b.hi AND r.ends_at>b.lo
    LIMIT 10001
  )
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM public.room_policy_history h WHERE h.room_id=ANY(v_rooms) AND h.effective_at>b.observed)
      THEN NULL
    WHEN (SELECT count(*) FROM coverage)+(SELECT count(*) FROM policies)+(SELECT count(*) FROM reservations)>10000
      THEN '{}'::jsonb
    ELSE jsonb_build_object('observedAt',b.observed,'rooms',v_rooms,
      'coverage',COALESCE((SELECT jsonb_agg(c ORDER BY room_id,started_at) FROM coverage c),'[]'),
      'policies',COALESCE((SELECT jsonb_agg(h ORDER BY room_id,coverage_start,version) FROM policies h),'[]'),
      'bookings',COALESCE((SELECT jsonb_agg(r ORDER BY room_id,starts_at) FROM reservations r),'[]'))
    END INTO v_result FROM bounds b;
  IF v_result IS NULL THEN RAISE EXCEPTION 'Room policy clock regression'; END IF;
  IF v_result='{}' THEN RAISE EXCEPTION 'REPORT_TOO_LARGE' USING ERRCODE='P0001'; END IF;
  RETURN v_result;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.capture_report_input(text[],date,date) FROM PUBLIC;
