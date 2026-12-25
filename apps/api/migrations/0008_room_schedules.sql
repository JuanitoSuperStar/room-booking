CREATE TABLE "room_closures" (
	"room_id" text NOT NULL,
	"start_minute" integer NOT NULL,
	"end_minute" integer NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"date" date NOT NULL,
	"kind" text NOT NULL,
	"reason" text NOT NULL,
	CONSTRAINT "closure_grid" CHECK ("room_closures"."start_minute" >= 0 AND "room_closures"."start_minute" < "room_closures"."end_minute" AND "room_closures"."end_minute" <= 1440 AND "room_closures"."start_minute" % 30 = 0 AND "room_closures"."end_minute" % 30 = 0),
	CONSTRAINT "closure_kind" CHECK ("room_closures"."kind" IN ('holiday','maintenance','other')),
	CONSTRAINT "closure_reason" CHECK (char_length("room_closures"."reason") BETWEEN 5 AND 200 AND "room_closures"."reason" !~ '[[:cntrl:]]'),
	CONSTRAINT "closure_date" CHECK ("room_closures"."date" BETWEEN DATE '0001-01-01' AND DATE '9999-12-31')
);
--> statement-breakpoint
CREATE TABLE "room_weekly_windows" (
	"room_id" text NOT NULL,
	"start_minute" integer NOT NULL,
	"end_minute" integer NOT NULL,
	"weekday" integer NOT NULL,
	CONSTRAINT "room_weekly_windows_room_id_weekday_start_minute_pk" PRIMARY KEY("room_id","weekday","start_minute"),
	CONSTRAINT "weekly_day" CHECK ("room_weekly_windows"."weekday" BETWEEN 1 AND 7),
	CONSTRAINT "weekly_grid" CHECK ("room_weekly_windows"."start_minute" >= 0 AND "room_weekly_windows"."start_minute" < "room_weekly_windows"."end_minute" AND "room_weekly_windows"."end_minute" <= 1440 AND "room_weekly_windows"."start_minute" % 30 = 0 AND "room_weekly_windows"."end_minute" % 30 = 0)
);
--> statement-breakpoint
ALTER TABLE "room_closures" ADD CONSTRAINT "room_closures_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_weekly_windows" ADD CONSTRAINT "room_weekly_windows_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE public.room_weekly_windows ADD CONSTRAINT weekly_no_overlap
  EXCLUDE USING gist (room_id WITH =, weekday WITH =, int4range(start_minute,end_minute) WITH &&);
--> statement-breakpoint
ALTER TABLE public.room_closures ADD CONSTRAINT closures_no_overlap
  EXCLUDE USING gist (room_id WITH =, date WITH =, int4range(start_minute,end_minute) WITH &&);
--> statement-breakpoint
-- Only backfill at upgrade. Empty schedules are intentional after this point.
INSERT INTO public.room_weekly_windows(room_id,weekday,start_minute,end_minute)
SELECT id,d,480,1080 FROM public.rooms CROSS JOIN generate_series(1,5) d;
--> statement-breakpoint
CREATE FUNCTION public.initialize_room_hours() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO public.room_weekly_windows(room_id,weekday,start_minute,end_minute)
  SELECT NEW.id,d,480,1080 FROM generate_series(1,5) d;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.initialize_room_hours() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER room_initial_hours AFTER INSERT ON public.rooms
FOR EACH ROW EXECUTE FUNCTION public.initialize_room_hours();
--> statement-breakpoint
CREATE FUNCTION public.room_minute(t time) RETURNS integer
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp AS $$
  SELECT (extract(epoch FROM t)/60)::integer
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.room_minute(time) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.room_time(m integer) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp AS $$
  SELECT lpad((m/60)::text,2,'0') || ':' || lpad((m%60)::text,2,'0')
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.room_time(integer) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.room_window(a integer,b integer) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object('startTime',public.room_time(a),'endTime',public.room_time(b))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.room_window(integer,integer) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.proposed_week(p_change jsonb)
RETURNS TABLE(weekday integer, start_minute integer, end_minute integer)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT (day->>'weekday')::integer, public.room_minute((w->>'startTime')::time), public.room_minute((w->>'endTime')::time)
  FROM jsonb_array_elements(p_change->'weekly') day CROSS JOIN LATERAL jsonb_array_elements(day->'windows') w
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.proposed_week(jsonb) FROM PUBLIC;
--> statement-breakpoint
-- The same half-open ranges drive employee slots, creation and before/after previews.
CREATE FUNCTION public.room_day_policy(p_room text,p_date date,p_change jsonb DEFAULT NULL)
RETURNS TABLE(nominal int4multirange, effective int4multirange)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  WITH hours AS (
    SELECT weekday,start_minute,end_minute FROM public.room_weekly_windows
    WHERE room_id=p_room AND p_change->>'action' IS DISTINCT FROM 'weekly'
    UNION ALL
    SELECT * FROM public.proposed_week(p_change) WHERE p_change->>'action'='weekly'
  ), closed AS (
    -- Midnight after the last supported date would require a five-digit year.
    SELECT int4range(1410,1440) AS span WHERE p_date=DATE '9999-12-31'
    UNION ALL
    SELECT int4range(start_minute,end_minute) AS span FROM public.room_closures
    WHERE room_id=p_room AND date=p_date AND id::text IS DISTINCT FROM p_change->>'closureId'
    UNION ALL
    SELECT int4range(public.room_minute((p_change->>'startTime')::time),public.room_minute((p_change->>'endTime')::time))
    WHERE p_change->>'action' IN ('closure_create','closure_update') AND (p_change->>'date')::date=p_date
  ), opening AS (
    SELECT coalesce(range_agg(int4range(start_minute,end_minute)),int4multirange()) AS spans
    FROM hours WHERE weekday=extract(isodow FROM p_date)
  )
  SELECT spans,spans-coalesce((SELECT range_agg(span) FROM closed),int4multirange()) FROM opening
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.room_day_policy(text,date,jsonb) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.room_availability(p_actor jsonb,p_room text,p_date date)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_now timestamptz;
  v_result jsonb;
BEGIN
  PERFORM public.room_domain_actor(p_actor,false);
  v_now := clock_timestamp();
  WITH policy AS (
    SELECT d.* FROM public.rooms r CROSS JOIN LATERAL public.room_day_policy(r.id,p_date) d
    WHERE r.id=p_room AND r.active
  ), occupied AS MATERIALIZED (
    SELECT int4range(
      floor(extract(epoch FROM (starts_at AT TIME ZONE 'America/La_Paz'-p_date::timestamp))/60)::int,
      ceil(extract(epoch FROM (ends_at AT TIME ZONE 'America/La_Paz'-p_date::timestamp))/60)::int
    ) AS span FROM public.bookings
    WHERE room_id=p_room AND canceled_at IS NULL
      AND starts_at < ((p_date+1)::timestamp AT TIME ZONE 'America/La_Paz')
      AND ends_at > (p_date::timestamp AT TIME ZONE 'America/La_Paz')
  ), bounds AS (
    SELECT effective, greatest(0,least(lower(nominal),(SELECT min(lower(span)) FROM occupied))) AS first,
      least(1440,greatest(upper(nominal),(SELECT max(upper(span)) FROM occupied))) AS last
    FROM policy WHERE NOT isempty(effective) OR EXISTS (SELECT 1 FROM occupied)
  )
  SELECT jsonb_build_object('roomId',p_room,'date',to_char(p_date,'YYYY-MM-DD'),'timeZone','America/La_Paz',
    'openingHours',public.room_window(lower(effective),upper(effective)),
    'openWindows',coalesce((SELECT jsonb_agg(public.room_window(lower(w),upper(w)) ORDER BY w) FROM unnest(effective) w),'[]'::jsonb),
    'slots',coalesce((SELECT jsonb_agg(public.room_window(m,m+30) || jsonb_build_object('status',CASE
      WHEN (p_date::timestamp + m*interval '1 minute') AT TIME ZONE 'America/La_Paz' <= v_now THEN 'past'
      WHEN EXISTS (SELECT 1 FROM occupied WHERE span && int4range(m,m+30)) THEN 'occupied'
      WHEN NOT effective @> int4range(m,m+30) THEN 'closed' ELSE 'available' END) ORDER BY m)
      FROM bounds CROSS JOIN LATERAL generate_series(first/30*30,last-1,30) m),'[]'::jsonb))
  INTO v_result FROM policy;
  IF NOT FOUND THEN RAISE EXCEPTION 'ROOM_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  RETURN v_result;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.room_availability(jsonb,text,date) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.room_week(p_room text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_agg(jsonb_build_object('weekday',d,'windows',coalesce((
    SELECT jsonb_agg(public.room_window(start_minute,end_minute) ORDER BY start_minute)
    FROM public.room_weekly_windows WHERE room_id=p_room AND weekday=d
  ),'[]'::jsonb)) ORDER BY d) FROM generate_series(1,7) d
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.room_week(text) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.room_closure_dto(c public.room_closures) RETURNS jsonb
LANGUAGE sql STABLE STRICT SET search_path = pg_catalog, pg_temp AS $$
  SELECT public.room_window(c.start_minute,c.end_minute) ||
    jsonb_build_object('id',c.id,'date',to_char(c.date,'YYYY-MM-DD'),'kind',c.kind,'reason',c.reason)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.room_closure_dto(public.room_closures) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.read_room_schedule(p_actor jsonb,p_room text,p_from date,p_to date,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_version integer;
  v_data jsonb;
BEGIN
  PERFORM public.room_domain_actor(p_actor,true);
  SELECT version INTO v_version FROM public.rooms WHERE id=p_room FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ROOM_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  IF p_id IS NOT NULL THEN
    SELECT jsonb_build_object('closure',public.room_closure_dto(c)) INTO v_data
    FROM public.room_closures c WHERE c.room_id=p_room AND c.id=p_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'CLOSURE_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  ELSE
    IF p_from IS NULL OR p_to IS NULL OR p_to-p_from NOT BETWEEN 0 AND 365 THEN
      RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE='P0001';
    END IF;
    SELECT jsonb_build_object('timeZone','America/La_Paz','weekly',public.room_week(p_room),
      'closures',coalesce(jsonb_agg(public.room_closure_dto(c) ORDER BY c.date,c.start_minute),'[]'::jsonb))
    INTO v_data FROM public.room_closures c WHERE c.room_id=p_room AND c.date BETWEEN p_from AND p_to;
  END IF;
  RETURN v_data || jsonb_build_object('roomId',p_room,'version',v_version);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.read_room_schedule(jsonb,text,date,date,uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.room_schedule_impact(p_room text,p_change jsonb,p_now timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_action text := p_change->>'action';
  v_id uuid := (p_change->>'closureId')::uuid;
  v_result jsonb;
BEGIN
  IF v_action IS NULL OR v_action NOT IN ('weekly','closure_create','closure_update','closure_delete')
     OR coalesce(char_length(p_change->>'reason'),0) NOT BETWEEN 5 AND 200 OR p_change->>'reason' ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE='P0001';
  END IF;
  IF v_action IN ('closure_update','closure_delete') AND NOT EXISTS (
    SELECT 1 FROM public.room_closures WHERE room_id=p_room AND id=v_id
  ) THEN RAISE EXCEPTION 'CLOSURE_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  IF v_action IN ('closure_create','closure_update') AND EXISTS (
    SELECT 1 FROM public.room_closures WHERE room_id=p_room AND date=(p_change->>'date')::date AND id IS DISTINCT FROM v_id
      AND int4range(start_minute,end_minute) && int4range(public.room_minute((p_change->>'startTime')::time),public.room_minute((p_change->>'endTime')::time))
  ) THEN RAISE EXCEPTION 'CLOSURE_CONFLICT' USING ERRCODE='P0001'; END IF;
  WITH candidates AS (
    SELECT id,version,starts_at,ends_at,(starts_at AT TIME ZONE 'America/La_Paz')::date AS day,
      public.room_minute((starts_at AT TIME ZONE 'America/La_Paz')::time) AS first,
      (extract(epoch FROM ends_at-starts_at)/60)::integer AS duration
    FROM public.bookings WHERE room_id=p_room AND canceled_at IS NULL AND ends_at>p_now
      AND (v_action='weekly' OR (starts_at AT TIME ZONE 'America/La_Paz')::date=(p_change->>'date')::date)
  ), affected AS MATERIALIZED (
    SELECT b.* FROM candidates b
    CROSS JOIN LATERAL public.room_day_policy(p_room,b.day) old
    CROSS JOIN LATERAL public.room_day_policy(p_room,b.day,p_change) proposed
    WHERE old.effective @> int4range(first,first+duration) AND NOT proposed.effective @> int4range(first,first+duration)
  )
  SELECT jsonb_build_object(
    'affectedCount',(SELECT count(*)::int FROM affected),
    'digest',encode(sha256(convert_to(coalesce((SELECT jsonb_agg(jsonb_build_array(id,version) ORDER BY id)::text FROM affected),'[]'),'UTF8')),'hex'),
    'affectedRanges',coalesce((SELECT jsonb_agg(public.room_window(first,first+duration) ||
      jsonb_build_object('date',to_char(day,'YYYY-MM-DD')) ORDER BY starts_at,id)
      FROM (SELECT * FROM affected ORDER BY starts_at,id LIMIT 20) preview),'[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.room_schedule_impact(text,jsonb,timestamptz) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.preview_room_schedule(p_actor jsonb,p_room text,p_change jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_version integer;
  v_now timestamptz;
BEGIN
  PERFORM public.room_domain_actor(p_actor,true);
  SELECT version INTO v_version FROM public.rooms WHERE id=p_room FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ROOM_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  IF v_version IS DISTINCT FROM (p_change->>'version')::integer THEN RAISE EXCEPTION 'STALE_ROOM' USING ERRCODE='P0001'; END IF;
  v_now := clock_timestamp();
  RETURN public.room_schedule_impact(p_room,p_change,v_now) || jsonb_build_object('roomId',p_room,'version',v_version,
    'expiresAtMs',floor(extract(epoch FROM v_now + interval '5 minutes') * 1000)::bigint);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.preview_room_schedule(jsonb,text,jsonb) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.apply_room_schedule(p_actor jsonb,p_key uuid,p_fingerprint text,p_room text,
  p_change jsonb,p_digest text,p_expiry bigint)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_actor uuid;
  v_action text := p_change->>'action';
  v_command public.domain_commands%ROWTYPE;
  v_version integer;
  v_impact jsonb;
  v_before jsonb;
  v_after jsonb;
  v_body jsonb;
  v_receipt jsonb;
  v_id uuid := (p_change->>'closureId')::uuid;
BEGIN
  v_actor := public.room_domain_actor(p_actor,true);
  INSERT INTO public.domain_commands(actor_id,operation_id,action,target_id,fingerprint)
  VALUES(v_actor,p_key,'schedule.' || v_action,p_room,p_fingerprint)
  ON CONFLICT (actor_id,operation_id) DO NOTHING;
  IF NOT FOUND THEN
    SELECT * INTO v_command FROM public.domain_commands WHERE actor_id=v_actor AND operation_id=p_key;
    IF v_command.fingerprint IS DISTINCT FROM p_fingerprint OR v_command.action IS DISTINCT FROM 'schedule.' || v_action
       OR v_command.target_id IS DISTINCT FROM p_room THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001';
    END IF;
    IF v_command.receipt IS NULL THEN RAISE EXCEPTION 'TEMPORARILY_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
    RETURN v_command.receipt;
  END IF;
  SELECT version INTO v_version FROM public.rooms WHERE id=p_room FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ROOM_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  IF v_version IS DISTINCT FROM (p_change->>'version')::integer THEN RAISE EXCEPTION 'STALE_ROOM' USING ERRCODE='P0001'; END IF;
  v_impact := public.room_schedule_impact(p_room,p_change,clock_timestamp());
  IF p_expiry IS NULL OR p_expiry <= floor(extract(epoch FROM clock_timestamp())*1000)::bigint
     OR p_digest IS DISTINCT FROM v_impact->>'digest' THEN
    RAISE EXCEPTION 'IMPACT_CHANGED' USING ERRCODE='P0001';
  END IF;
  IF v_action='weekly' THEN
    v_before := public.room_week(p_room);
    DELETE FROM public.room_weekly_windows WHERE room_id=p_room;
    INSERT INTO public.room_weekly_windows(room_id,weekday,start_minute,end_minute)
    SELECT p_room,weekday,start_minute,end_minute FROM public.proposed_week(p_change);
    v_after := public.room_week(p_room);
    v_body := jsonb_build_object('weekly',v_after);
  ELSE
    IF v_id IS NOT NULL THEN
      SELECT public.room_closure_dto(c) INTO v_before FROM public.room_closures c WHERE c.room_id=p_room AND c.id=v_id;
    END IF;
    IF v_action='closure_delete' THEN
      DELETE FROM public.room_closures WHERE room_id=p_room AND id=v_id;
      v_body := jsonb_build_object('closureId',v_id);
    ELSE
      IF v_action='closure_create' THEN v_id := gen_random_uuid(); END IF;
      INSERT INTO public.room_closures AS c(id,room_id,date,start_minute,end_minute,kind,reason)
      VALUES(v_id,p_room,(p_change->>'date')::date,public.room_minute((p_change->>'startTime')::time),
        public.room_minute((p_change->>'endTime')::time),p_change->>'kind',p_change->>'reason')
      ON CONFLICT (id) DO UPDATE SET date=excluded.date,start_minute=excluded.start_minute,
        end_minute=excluded.end_minute,kind=excluded.kind,reason=excluded.reason
      WHERE c.room_id=p_room AND v_action='closure_update'
      RETURNING public.room_closure_dto(c) INTO v_after;
      IF NOT FOUND THEN RAISE EXCEPTION 'CLOSURE_NOT_FOUND' USING ERRCODE='P0001'; END IF;
      v_body := jsonb_build_object('closure',v_after);
    END IF;
  END IF;
  UPDATE public.rooms SET version=version+1,updated_at=clock_timestamp() WHERE id=p_room RETURNING version INTO v_version;
  INSERT INTO public.domain_audit(actor_id,operation_id,target_kind,target_id,action,reason,"before","after",affected_count)
  VALUES(v_actor,p_key,'schedule',p_room,v_action,p_change->>'reason',v_before,v_after,(v_impact->>'affectedCount')::integer);
  v_receipt := jsonb_build_object('status',CASE WHEN v_action='closure_create' THEN 201 ELSE 200 END,
    'body',v_body || jsonb_build_object('roomId',p_room,'version',v_version));
  UPDATE public.domain_commands SET receipt=v_receipt WHERE actor_id=v_actor AND operation_id=p_key;
  RETURN v_receipt;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.apply_room_schedule(jsonb,uuid,text,text,jsonb,text,bigint) FROM PUBLIC;
--> statement-breakpoint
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
  IF v_start <= clock_timestamp() THEN RAISE EXCEPTION 'INVALID_BOOKING' USING ERRCODE = 'P0001'; END IF;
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
