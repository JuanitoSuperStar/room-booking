CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"read_at" timestamp with time zone,
	CONSTRAINT "notifications_booking_event_unique" UNIQUE("booking_id","event_type"),
	CONSTRAINT "notifications_valid_event" CHECK ("notifications"."event_type" IN ('BOOKING_CONFIRMED', 'BOOKING_CANCELED'))
);
--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE FUNCTION public.record_booking_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_event text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.canceled_at IS NULL THEN
      v_event := 'BOOKING_CONFIRMED';
    END IF;
  ELSIF OLD.canceled_at IS NULL AND NEW.canceled_at IS NOT NULL THEN
    v_event := 'BOOKING_CANCELED';
  END IF;

  IF v_event IS NOT NULL THEN
    INSERT INTO public.notifications (booking_id, event_type)
    VALUES (NEW.id, v_event)
    ON CONFLICT (booking_id, event_type) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.record_booking_notification() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER bookings_record_notification
AFTER INSERT OR UPDATE OF canceled_at ON public.bookings
FOR EACH ROW EXECUTE FUNCTION public.record_booking_notification();
--> statement-breakpoint
CREATE FUNCTION public.employee_notifications(p_employee_id uuid)
RETURNS TABLE (
  id uuid,
  booking_id uuid,
  event_type text,
  created_at timestamptz,
  read_at timestamptz,
  room_name text,
  starts_at timestamptz,
  ends_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT n.id, n.booking_id, n.event_type, n.created_at, n.read_at,
         r.name, b.starts_at, b.ends_at
  FROM public.notifications AS n
  JOIN public.bookings AS b ON b.id = n.booking_id
  JOIN public.rooms AS r ON r.id = b.room_id
  WHERE b.employee_id = p_employee_id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.employee_notifications(uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.read_employee_notification(p_employee_id uuid, p_notification_id uuid)
RETURNS boolean
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH updated AS (
    UPDATE public.notifications AS n
    SET read_at = COALESCE(n.read_at, clock_timestamp())
    FROM public.bookings AS b
    WHERE n.id = p_notification_id
      AND b.id = n.booking_id
      AND b.employee_id = p_employee_id
    RETURNING n.id
  )
  SELECT EXISTS (SELECT 1 FROM updated)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.read_employee_notification(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.read_all_employee_notifications(p_employee_id uuid)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE public.notifications AS n
  SET read_at = clock_timestamp()
  FROM public.bookings AS b
  WHERE b.id = n.booking_id
    AND b.employee_id = p_employee_id
    AND n.read_at IS NULL
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.read_all_employee_notifications(uuid) FROM PUBLIC;
