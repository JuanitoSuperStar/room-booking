CREATE FUNCTION public.employee_upcoming_bookings(p_employee_id uuid)
RETURNS TABLE (
  id uuid,
  room_id text,
  room_name text,
  starts_at timestamptz,
  ends_at timestamptz,
  title text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT b.id, b.room_id, r.name, b.starts_at, b.ends_at, b.title
  FROM public.bookings AS b
  JOIN public.rooms AS r ON r.id = b.room_id
  WHERE b.employee_id = p_employee_id
    AND b.canceled_at IS NULL
    AND b.starts_at > statement_timestamp()
  ORDER BY b.starts_at, b.id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.employee_upcoming_bookings(uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.cancel_employee_booking(p_employee_id uuid, p_booking_id uuid)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_starts_at timestamptz;
  v_canceled_at timestamptz;
  v_now timestamptz;
BEGIN
  SELECT b.starts_at, b.canceled_at INTO v_starts_at, v_canceled_at
  FROM public.bookings AS b
  WHERE b.id = p_booking_id AND b.employee_id = p_employee_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  IF v_canceled_at IS NOT NULL THEN
    RETURN 'canceled';
  END IF;

  -- The row may have been locked by another transaction. Check after waiting.
  v_now := clock_timestamp();
  IF v_now >= v_starts_at THEN
    RETURN 'started';
  END IF;

  UPDATE public.bookings
  SET canceled_at = v_now
  WHERE id = p_booking_id AND employee_id = p_employee_id;

  RETURN 'canceled';
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.cancel_employee_booking(uuid, uuid) FROM PUBLIC;
