ALTER TABLE public.employees ADD COLUMN recipient_digest text,
  ADD COLUMN recipient_revision integer NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE public.booking_email_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES public.booking_events(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id),
  recipient_revision integer NOT NULL,
  channel text NOT NULL DEFAULT 'email',
  state text NOT NULL DEFAULT 'pending',
  due_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT booking_email_jobs_event_channel UNIQUE(event_id, channel)
);
--> statement-breakpoint
CREATE INDEX booking_email_jobs_due ON public.booking_email_jobs(state, due_at);
--> statement-breakpoint
CREATE FUNCTION public.update_recipient_binding() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  -- Management blocks precede provider changes, including interrupted operations.
  IF NEW.access_blocked OR NEW.setup_pending OR NEW.email_reverification_pending
     OR NEW.access_role IS NULL OR NEW.last_verified_sign_in_at IS NULL THEN
    NEW.recipient_digest := NULL;
  END IF;
  IF NEW.recipient_digest IS DISTINCT FROM OLD.recipient_digest THEN
    NEW.recipient_revision := OLD.recipient_revision + 1;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.update_recipient_binding() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER update_recipient_binding BEFORE UPDATE ON public.employees
FOR EACH ROW EXECUTE FUNCTION public.update_recipient_binding();
--> statement-breakpoint
CREATE FUNCTION public.enqueue_booking_email() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  -- Only new inbox entries enqueue work. Historical rows survive the upgrade untouched.
  INSERT INTO public.booking_email_jobs(event_id, employee_id, recipient_revision)
  SELECT NEW.event_id, e.id, e.recipient_revision
  FROM public.bookings b JOIN public.employees e ON e.id = b.employee_id
  WHERE b.id = NEW.booking_id AND e.recipient_digest IS NOT NULL
  FOR SHARE OF e;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.enqueue_booking_email() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER enqueue_booking_email AFTER INSERT ON public.notifications
FOR EACH ROW EXECUTE FUNCTION public.enqueue_booking_email();
