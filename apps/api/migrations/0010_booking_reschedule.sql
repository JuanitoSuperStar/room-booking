CREATE OR REPLACE FUNCTION public.booking_history_rows(p_owner uuid,p_now timestamptz)
RETURNS TABLE(id uuid,starts_at timestamptz,room_id text,current_name text,status text,item jsonb)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT b.id,b.starts_at,b.room_id,r.name,state.status,
    public.booking_snapshot(b.room_id,b.room_name_snapshot,b.room_location_snapshot,b.starts_at,b.ends_at) ||
    jsonb_build_object('id',b.id,'roomActive',r.active,'title',b.title,'status',state.status,'version',b.version,
      'canceledAt',to_char(b.canceled_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'allowedActions',CASE WHEN state.status='upcoming' THEN '["cancel","reschedule"]'::jsonb ELSE '[]'::jsonb END)
  FROM public.bookings b JOIN public.rooms r ON r.id=b.room_id
  CROSS JOIN LATERAL (SELECT CASE WHEN b.canceled_at IS NOT NULL THEN 'canceled'
    WHEN p_now<b.starts_at THEN 'upcoming' WHEN p_now<b.ends_at THEN 'in_progress' ELSE 'completed' END AS status) state
  WHERE b.employee_id=p_owner
$$;
--> statement-breakpoint
CREATE FUNCTION public.reschedule_employee_booking(p_actor jsonb,p_key uuid,p_fingerprint text,
  p_id uuid,p_version integer,p_room text,p_date date,p_start time,p_duration integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_owner uuid;
  v_command public.domain_commands%ROWTYPE;
  v_source text;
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
  SELECT * INTO v_old FROM public.bookings WHERE id=p_id AND employee_id=v_owner FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  IF v_old.version IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'STALE_BOOKING' USING ERRCODE='P0001'; END IF;
  IF v_old.room_id <> v_source THEN RAISE EXCEPTION 'retry source room' USING ERRCODE='40001'; END IF;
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
REVOKE ALL ON FUNCTION public.reschedule_employee_booking(jsonb,uuid,text,uuid,integer,text,date,time,integer) FROM PUBLIC;
--> statement-breakpoint
DROP FUNCTION public.employee_notifications(uuid);
--> statement-breakpoint
CREATE FUNCTION public.employee_notifications(p_employee_id uuid)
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
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.employee_notifications(uuid) FROM PUBLIC;
