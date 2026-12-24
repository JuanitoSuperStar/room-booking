CREATE TABLE "booking_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"type" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"actor_id" uuid,
	"actor_kind" text NOT NULL,
	"previous_room_id" text,
	"previous_room_name" text,
	"previous_room_location" text,
	"previous_starts_at" timestamp with time zone,
	"previous_ends_at" timestamp with time zone,
	"room_id" text NOT NULL,
	"room_name" text NOT NULL,
	"room_location" text,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"canceled_by_administration" boolean DEFAULT false NOT NULL,
	CONSTRAINT "booking_events_version_unique" UNIQUE("booking_id","version"),
	CONSTRAINT "booking_events_notification_ref_unique" UNIQUE("id","booking_id","type"),
	CONSTRAINT "booking_events_version_positive" CHECK ("booking_events"."version" > 0),
	CONSTRAINT "booking_events_type_valid" CHECK ("booking_events"."type" IN ('BOOKING_CONFIRMED','BOOKING_CANCELED','BOOKING_RESCHEDULED')),
	CONSTRAINT "booking_events_actor_valid" CHECK ("booking_events"."actor_kind" IN ('legacy','employee','administrator'))
);
--> statement-breakpoint
CREATE TABLE "domain_audit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" text NOT NULL,
	"booking_owner_id" uuid,
	"action" text NOT NULL,
	"reason" text,
	"before" jsonb,
	"after" jsonb,
	"affected_count" integer,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "domain_audit_actor_operation_unique" UNIQUE("actor_id","operation_id"),
	CONSTRAINT "domain_audit_target_kind_valid" CHECK ("domain_audit"."target_kind" IN ('room','schedule','booking')),
	CONSTRAINT "domain_audit_affected_count_valid" CHECK ("domain_audit"."affected_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "domain_commands" (
	"actor_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"action" text NOT NULL,
	"target_id" text,
	"fingerprint" text NOT NULL,
	"receipt" jsonb,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "domain_commands_actor_operation_unique" UNIQUE("actor_id","operation_id")
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_booking_event_unique";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_valid_event";--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "room_name_snapshot" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "room_location_snapshot" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "event_id" uuid;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "location" text;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "capacity" integer;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "amenities" text[] DEFAULT ARRAY[]::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL;--> statement-breakpoint
ALTER TABLE "booking_events" ADD CONSTRAINT "booking_events_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "domain_audit_created_idx" ON "domain_audit" USING btree ("created_at","id");--> statement-breakpoint
-- Existing names and intervals must be captured before administrators may rename rooms.
UPDATE public.bookings AS b
SET room_name_snapshot = r.name, room_location_snapshot = r.location,
    version = CASE WHEN b.canceled_at IS NULL THEN 1 ELSE 2 END
FROM public.rooms AS r WHERE r.id = b.room_id;
--> statement-breakpoint
INSERT INTO public.booking_events (booking_id, version, type, occurred_at, actor_kind,
  room_id, room_name, room_location, starts_at, ends_at)
SELECT id, 1, 'BOOKING_CONFIRMED', created_at, 'legacy', room_id, room_name_snapshot,
       room_location_snapshot, starts_at, ends_at FROM public.bookings;
--> statement-breakpoint
INSERT INTO public.booking_events (booking_id, version, type, occurred_at, actor_kind,
  previous_room_id, previous_room_name, previous_room_location, previous_starts_at, previous_ends_at,
  room_id, room_name, room_location, starts_at, ends_at)
SELECT id, 2, 'BOOKING_CANCELED', canceled_at, 'legacy',
       room_id, room_name_snapshot, room_location_snapshot, starts_at, ends_at,
       room_id, room_name_snapshot, room_location_snapshot, starts_at, ends_at
FROM public.bookings WHERE canceled_at IS NOT NULL;
--> statement-breakpoint
UPDATE public.notifications AS n SET event_id = e.id FROM public.booking_events AS e
WHERE e.booking_id = n.booking_id AND e.type = n.event_type;
--> statement-breakpoint
ALTER TABLE public.bookings ALTER COLUMN room_name_snapshot SET NOT NULL;
--> statement-breakpoint
ALTER TABLE public.notifications ALTER COLUMN event_id SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_event_ref_fk" FOREIGN KEY ("event_id","booking_id","event_type") REFERENCES "public"."booking_events"("id","booking_id","type") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_event_unique" UNIQUE("event_id");--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_version_positive" CHECK ("bookings"."version" > 0);--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_valid_event" CHECK ("notifications"."event_type" IN ('BOOKING_CONFIRMED', 'BOOKING_CANCELED', 'BOOKING_RESCHEDULED'));--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_name_valid" CHECK (char_length("rooms"."name") BETWEEN 1 AND 80 AND btrim("rooms"."name") = "rooms"."name" AND "rooms"."name" !~ '[[:cntrl:]]');--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_location_valid" CHECK ("rooms"."location" IS NULL OR (char_length("rooms"."location") BETWEEN 1 AND 120 AND btrim("rooms"."location") = "rooms"."location" AND "rooms"."location" !~ '[[:cntrl:]]'));--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_capacity_valid" CHECK ("rooms"."capacity" BETWEEN 1 AND 1000);--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_amenities_valid" CHECK ("rooms"."amenities" <@ ARRAY['display','whiteboard','video_conferencing','wifi','accessible']::text[] AND array_position("rooms"."amenities", NULL) IS NULL AND cardinality("rooms"."amenities") <= 5);--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_version_positive" CHECK ("rooms"."version" > 0);
--> statement-breakpoint
-- All domain mutations use the same actor/session -> room -> booking lock order.
-- The runtime can execute the scoped commands, but cannot execute this helper directly.
CREATE FUNCTION public.room_domain_actor(p_actor jsonb, p_admin boolean)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_employee uuid;
BEGIN
  SELECT e.id INTO v_employee FROM public.employees e
  WHERE e.id = (p_actor->>'employeeId')::uuid AND e.access_generation = (p_actor->>'generation')::int
    AND NOT e.access_blocked AND e.access_role = p_actor->>'role'
    AND e.oidc_issuer = p_actor->>'issuer' AND e.oidc_subject = p_actor->>'subject'
    AND e.access_role IN ('employee','administrator')
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED' USING ERRCODE = 'P0001'; END IF;
  PERFORM 1 FROM public.app_sessions s
  WHERE s.sid = p_actor->>'sessionId' AND s.sess->>'employeeId' = v_employee::text
    AND s.sess->>'generation' = p_actor->>'generation' AND s.sess->>'expiresAt' = p_actor->>'expiresAt'
    AND s.sess->>'issuer' = p_actor->>'issuer' AND s.sess->>'subject' = p_actor->>'subject'
    AND s.sess->>'verified' = 'true' AND s.expire > clock_timestamp()::timestamp
    AND (p_actor->>'expiresAt')::bigint > extract(epoch FROM clock_timestamp()) * 1000
    AND (s.sess->'roles')::jsonb @> '["employee"]'::jsonb
    AND ((p_actor->>'role' = 'administrator' AND (s.sess->'roles')::jsonb @> '["administrator"]'::jsonb
          AND s.sess->>'assurance' = '2')
      OR (p_actor->>'role' = 'employee' AND NOT ((s.sess->'roles')::jsonb @> '["administrator"]'::jsonb)))
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'AUTHENTICATION_REQUIRED' USING ERRCODE = 'P0001'; END IF;
  IF p_admin AND p_actor->>'role' <> 'administrator' THEN
    RAISE EXCEPTION 'ADMIN_REQUIRED' USING ERRCODE = 'P0001';
  END IF;
  RETURN v_employee;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.room_domain_actor(jsonb, boolean) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.room_domain_dto(r public.rooms)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id',r.id,'name',r.name,'location',r.location,'capacity',r.capacity,
    'amenities',r.amenities,'active',r.active,'version',r.version)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.room_domain_dto(public.rooms) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.room_impact_data(p_room text, p_now timestamptz)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  WITH affected AS MATERIALIZED (
    SELECT id,version,starts_at,ends_at FROM public.bookings
    WHERE room_id = p_room AND canceled_at IS NULL AND ends_at > p_now
  )
  SELECT jsonb_build_object(
    'affectedCount', (SELECT count(*)::int FROM affected),
    'digest', encode(sha256(convert_to(coalesce((SELECT jsonb_agg(jsonb_build_array(id,version) ORDER BY id)::text FROM affected),'[]'),'UTF8')),'hex'),
    'affectedRanges', coalesce((SELECT jsonb_agg(jsonb_build_object(
      'date', to_char(starts_at AT TIME ZONE 'America/La_Paz','YYYY-MM-DD'),
      'startTime', to_char(starts_at AT TIME ZONE 'America/La_Paz','HH24:MI'),
      'endTime', CASE WHEN (ends_at AT TIME ZONE 'America/La_Paz')::date > (starts_at AT TIME ZONE 'America/La_Paz')::date
        AND (ends_at AT TIME ZONE 'America/La_Paz')::time = time '00:00' THEN '24:00'
        ELSE to_char(ends_at AT TIME ZONE 'America/La_Paz','HH24:MI') END
    ) ORDER BY starts_at,id) FROM (SELECT * FROM affected ORDER BY starts_at,id LIMIT 20) AS preview),'[]'::jsonb)
  )
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.room_impact_data(text,timestamptz) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.preview_room_deactivation(p_actor jsonb, p_room text, p_version integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_room public.rooms%ROWTYPE;
  v_now timestamptz;
BEGIN
  PERFORM public.room_domain_actor(p_actor,true);
  SELECT * INTO v_room FROM public.rooms WHERE id = p_room FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ROOM_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  IF v_room.version <> p_version THEN RAISE EXCEPTION 'STALE_ROOM' USING ERRCODE = 'P0001'; END IF;
  IF NOT v_room.active THEN RAISE EXCEPTION 'ACTION_UNAVAILABLE' USING ERRCODE = 'P0001'; END IF;
  v_now := clock_timestamp();
  RETURN public.room_impact_data(p_room,v_now) || jsonb_build_object('roomId',p_room,'version',v_room.version,
    'expiresAtMs',floor(extract(epoch FROM v_now + interval '5 minutes') * 1000)::bigint);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.preview_room_deactivation(jsonb,text,integer) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.apply_room_command(p_actor jsonb,p_key uuid,p_fingerprint text,p_action text,
  p_room text,p_data jsonb,p_impact_digest text,p_impact_expiry bigint)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_actor uuid;
  v_claimed uuid;
  v_command public.domain_commands%ROWTYPE;
  v_before public.rooms%ROWTYPE;
  v_after public.rooms%ROWTYPE;
  v_impact jsonb;
  v_reason text;
  v_affected integer;
  v_receipt jsonb;
BEGIN
  v_actor := public.room_domain_actor(p_actor,true);
  IF p_action NOT IN ('create','edit','status') OR p_key IS NULL OR p_fingerprint IS NULL
      OR p_fingerprint !~ '^[a-f0-9]{64}$' OR p_data IS NULL OR jsonb_typeof(p_data) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.domain_commands(actor_id,operation_id,action,target_id,fingerprint)
  VALUES(v_actor,p_key,'room.' || p_action,p_room,p_fingerprint)
  ON CONFLICT (actor_id,operation_id) DO NOTHING RETURNING operation_id INTO v_claimed;
  IF NOT FOUND THEN
    SELECT * INTO v_command FROM public.domain_commands WHERE actor_id=v_actor AND operation_id=p_key;
    IF v_command.fingerprint <> p_fingerprint OR v_command.action <> 'room.' || p_action
       OR v_command.target_id IS DISTINCT FROM p_room THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE = 'P0001';
    END IF;
    IF v_command.receipt IS NULL THEN RAISE EXCEPTION 'TEMPORARILY_UNAVAILABLE' USING ERRCODE = 'P0001'; END IF;
    RETURN v_command.receipt;
  END IF;
  IF p_action = 'create' THEN
    IF p_room IS NOT NULL OR p_data->>'location' IS NULL OR p_data->>'capacity' IS NULL THEN
      RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO public.rooms(id,name,location,capacity,amenities)
    VALUES('room-' || gen_random_uuid()::text,p_data->>'name',p_data->>'location',(p_data->>'capacity')::integer,
      ARRAY(SELECT DISTINCT value FROM jsonb_array_elements_text(p_data->'amenities') AS a(value) ORDER BY value))
    RETURNING * INTO v_after;
  ELSE
    SELECT * INTO v_before FROM public.rooms WHERE id = p_room FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'ROOM_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
    IF v_before.version IS DISTINCT FROM (p_data->>'version')::integer THEN
      RAISE EXCEPTION 'STALE_ROOM' USING ERRCODE = 'P0001';
    END IF;
    IF p_action = 'edit' THEN
      UPDATE public.rooms SET
        name=CASE WHEN p_data ? 'name' THEN p_data->>'name' ELSE name END,
        location=CASE WHEN p_data ? 'location' THEN p_data->>'location' ELSE location END,
        capacity=CASE WHEN p_data ? 'capacity' THEN (p_data->>'capacity')::integer ELSE capacity END,
        amenities=CASE WHEN p_data ? 'amenities' THEN
          ARRAY(SELECT DISTINCT value FROM jsonb_array_elements_text(p_data->'amenities') AS a(value) ORDER BY value) ELSE amenities END,
        version=version+1,updated_at=clock_timestamp()
      WHERE id = p_room RETURNING * INTO v_after;
      IF ROW(v_before.name,v_before.location,v_before.capacity,v_before.amenities) IS NOT DISTINCT FROM
         ROW(v_after.name,v_after.location,v_after.capacity,v_after.amenities) THEN
        RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE = 'P0001';
      END IF;
    ELSE
      v_reason := p_data->>'reason';
      IF v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 5 AND 200 OR v_reason ~ '[[:cntrl:]]' OR
         jsonb_typeof(p_data->'active') IS DISTINCT FROM 'boolean' THEN
        RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE = 'P0001';
      END IF;
      IF v_before.active = (p_data->>'active')::boolean THEN
        RAISE EXCEPTION 'ACTION_UNAVAILABLE' USING ERRCODE = 'P0001';
      END IF;
      IF v_before.active THEN
        v_impact := public.room_impact_data(p_room,clock_timestamp());
        IF p_impact_digest IS NULL OR p_impact_expiry IS NULL OR
           p_impact_expiry <= floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint OR
           p_impact_digest IS DISTINCT FROM v_impact->>'digest' THEN
          RAISE EXCEPTION 'IMPACT_CHANGED' USING ERRCODE = 'P0001';
        END IF;
        v_affected := (v_impact->>'affectedCount')::integer;
      END IF;
      UPDATE public.rooms SET active=(p_data->>'active')::boolean,version=version+1,updated_at=clock_timestamp()
      WHERE id=p_room RETURNING * INTO v_after;
    END IF;
  END IF;
  INSERT INTO public.domain_audit(actor_id,operation_id,target_kind,target_id,action,reason,"before","after",affected_count)
  VALUES(v_actor,p_key,'room',v_after.id,
    CASE WHEN p_action='status' THEN CASE WHEN v_after.active THEN 'activate' ELSE 'deactivate' END ELSE p_action END,
    v_reason,CASE WHEN p_action='create' THEN NULL ELSE public.room_domain_dto(v_before) END,
    public.room_domain_dto(v_after),v_affected);
  v_receipt := jsonb_build_object('status',CASE WHEN p_action='create' THEN 201 ELSE 200 END,'body',public.room_domain_dto(v_after));
  UPDATE public.domain_commands SET receipt=v_receipt WHERE actor_id=v_actor AND operation_id=p_key;
  RETURN v_receipt;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.apply_room_command(jsonb,uuid,text,text,text,jsonb,text,bigint) FROM PUBLIC;
--> statement-breakpoint
-- Replace the legacy live join and notification trigger with immutable event snapshots.
DROP TRIGGER bookings_record_notification ON public.bookings;
--> statement-breakpoint
CREATE FUNCTION public.capture_booking_snapshot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT name,location INTO NEW.room_name_snapshot,NEW.room_location_snapshot FROM public.rooms WHERE id=NEW.room_id;
    NEW.version := CASE WHEN NEW.canceled_at IS NULL THEN 1 ELSE 2 END;
  ELSIF OLD.canceled_at IS NULL AND NEW.canceled_at IS NOT NULL THEN
    NEW.version := OLD.version + 1;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.capture_booking_snapshot() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER bookings_capture_snapshot BEFORE INSERT OR UPDATE OF canceled_at ON public.bookings
FOR EACH ROW EXECUTE FUNCTION public.capture_booking_snapshot();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.record_booking_notification()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_event uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.booking_events(booking_id,version,type,occurred_at,actor_id,actor_kind,room_id,room_name,room_location,starts_at,ends_at)
    VALUES(NEW.id,1,'BOOKING_CONFIRMED',NEW.created_at,NEW.employee_id,'employee',NEW.room_id,NEW.room_name_snapshot,NEW.room_location_snapshot,NEW.starts_at,NEW.ends_at)
    RETURNING id INTO v_event;
    IF NEW.canceled_at IS NULL THEN
      INSERT INTO public.notifications(booking_id,event_type,event_id) VALUES(NEW.id,'BOOKING_CONFIRMED',v_event);
    ELSE
      -- Owner-only historical fixtures may be inserted already canceled. No retroactive inbox item.
      INSERT INTO public.booking_events(booking_id,version,type,occurred_at,actor_kind,
        previous_room_id,previous_room_name,previous_room_location,previous_starts_at,previous_ends_at,
        room_id,room_name,room_location,starts_at,ends_at)
      VALUES(NEW.id,2,'BOOKING_CANCELED',NEW.canceled_at,'legacy',NEW.room_id,NEW.room_name_snapshot,NEW.room_location_snapshot,NEW.starts_at,NEW.ends_at,
        NEW.room_id,NEW.room_name_snapshot,NEW.room_location_snapshot,NEW.starts_at,NEW.ends_at);
    END IF;
  ELSIF OLD.canceled_at IS NULL AND NEW.canceled_at IS NOT NULL THEN
    INSERT INTO public.booking_events(booking_id,version,type,occurred_at,actor_id,actor_kind,
      previous_room_id,previous_room_name,previous_room_location,previous_starts_at,previous_ends_at,
      room_id,room_name,room_location,starts_at,ends_at)
    VALUES(NEW.id,NEW.version,'BOOKING_CANCELED',NEW.canceled_at,NEW.employee_id,'employee',
      OLD.room_id,OLD.room_name_snapshot,OLD.room_location_snapshot,OLD.starts_at,OLD.ends_at,
      NEW.room_id,NEW.room_name_snapshot,NEW.room_location_snapshot,NEW.starts_at,NEW.ends_at) RETURNING id INTO v_event;
    INSERT INTO public.notifications(booking_id,event_type,event_id) VALUES(NEW.id,'BOOKING_CANCELED',v_event);
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.record_booking_notification() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER bookings_record_notification AFTER INSERT OR UPDATE OF canceled_at ON public.bookings
FOR EACH ROW EXECUTE FUNCTION public.record_booking_notification();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.employee_upcoming_bookings(p_employee_id uuid)
RETURNS TABLE(id uuid,room_id text,room_name text,starts_at timestamptz,ends_at timestamptz,title text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT b.id,b.room_id,b.room_name_snapshot,b.starts_at,b.ends_at,b.title FROM public.bookings b
  WHERE b.employee_id=p_employee_id AND b.canceled_at IS NULL AND b.starts_at > statement_timestamp()
  ORDER BY b.starts_at,b.id
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.employee_notifications(p_employee_id uuid)
RETURNS TABLE(id uuid,booking_id uuid,event_type text,created_at timestamptz,read_at timestamptz,room_name text,starts_at timestamptz,ends_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT n.id,n.booking_id,n.event_type,n.created_at,n.read_at,e.room_name,e.starts_at,e.ends_at
  FROM public.notifications n JOIN public.bookings b ON n.booking_id=b.id
  JOIN public.booking_events e ON e.id=n.event_id AND e.booking_id=n.booking_id AND e.type=n.event_type
  WHERE b.employee_id=p_employee_id
$$;
--> statement-breakpoint
DROP FUNCTION public.cancel_employee_booking(uuid,uuid);
--> statement-breakpoint
CREATE FUNCTION public.create_employee_booking(p_actor jsonb,p_room text,p_date date,p_start time,p_duration integer,p_title text)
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
     extract(isodow FROM p_date) NOT BETWEEN 1 AND 5 OR p_start < time '08:00' OR
     p_start + p_duration * interval '1 minute' > time '18:00' OR
     extract(minute FROM p_start) NOT IN (0,30) OR extract(second FROM p_start) <> 0 OR p_start >= time '18:00' THEN
    RAISE EXCEPTION 'INVALID_BOOKING' USING ERRCODE = 'P0001';
  END IF;
  v_start := (p_date + p_start) AT TIME ZONE 'America/La_Paz';
  v_end := v_start + p_duration * interval '1 minute';
  IF v_start <= clock_timestamp() THEN RAISE EXCEPTION 'INVALID_BOOKING' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO v_room FROM public.rooms WHERE id=p_room FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ROOM_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  IF NOT v_room.active THEN RAISE EXCEPTION 'ROOM_INACTIVE' USING ERRCODE = 'P0001'; END IF;
  IF v_start <= clock_timestamp() THEN RAISE EXCEPTION 'INVALID_BOOKING' USING ERRCODE = 'P0001'; END IF;
  INSERT INTO public.bookings(room_id,employee_id,starts_at,ends_at,title) VALUES(p_room,v_actor,v_start,v_end,p_title) RETURNING id INTO v_id;
  IF v_start <= clock_timestamp() THEN RAISE EXCEPTION 'INVALID_BOOKING' USING ERRCODE = 'P0001'; END IF;
  RETURN v_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.create_employee_booking(jsonb,text,date,time,integer,text) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.cancel_employee_booking(p_actor jsonb,p_booking_id uuid)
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
  SELECT * INTO v_booking FROM public.bookings b WHERE b.id=p_booking_id AND b.employee_id=v_actor FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_booking.room_id <> v_room THEN RAISE EXCEPTION 'retry booking room' USING ERRCODE='40001'; END IF;
  IF v_booking.canceled_at IS NOT NULL THEN RETURN 'canceled'; END IF;
  v_now := clock_timestamp();
  IF v_now >= v_booking.starts_at THEN RETURN 'started'; END IF;
  UPDATE public.bookings SET canceled_at=v_now WHERE id=p_booking_id;
  RETURN 'canceled';
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.cancel_employee_booking(jsonb,uuid) FROM PUBLIC;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='room_booking_app') THEN
    REVOKE INSERT ON public.bookings FROM room_booking_app;
    REVOKE INSERT (room_id,employee_id,starts_at,ends_at,title) ON public.bookings FROM room_booking_app;
    REVOKE SELECT (id) ON public.bookings FROM room_booking_app;
  END IF;
END $$;
