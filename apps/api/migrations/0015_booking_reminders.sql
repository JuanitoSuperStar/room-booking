-- Keep the retry floor independent of changes to the preferred lead.
ALTER TABLE public.booking_email_jobs ADD COLUMN retry_after timestamptz;
--> statement-breakpoint
-- Absence means a pre-upgrade revision. A present row with a null revision
-- records that there was no eligible mailbox when the booking was committed.
CREATE TABLE public.booking_reminder_bindings (
  event_id uuid PRIMARY KEY REFERENCES public.booking_events(id) ON DELETE CASCADE,
  recipient_revision integer
);
--> statement-breakpoint
-- Event jobs from the previous release already prove the original mailbox.
-- Preserve the recorded revision even if the employee has since changed address.
INSERT INTO public.booking_reminder_bindings(event_id,recipient_revision)
SELECT ev.id,j.recipient_revision FROM public.booking_events ev
JOIN public.booking_email_jobs j ON j.event_id=ev.id AND j.channel='email'
WHERE ev.type IN ('BOOKING_CONFIRMED','BOOKING_RESCHEDULED');
--> statement-breakpoint
CREATE FUNCTION public.booking_email_deadline(p_channel text,p_occurred timestamptz,p_start timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE WHEN p_channel='reminder' THEN p_start ELSE p_occurred+interval '24 hours' END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.booking_email_deadline(text,timestamptz,timestamptz) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.suppress_booking_reminders(p_employee uuid,p_booking uuid,p_opt_out boolean)
RETURNS void LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
  UPDATE public.booking_email_jobs j
  SET retry_suppressed=j.retry_suppressed OR NOT p_opt_out OR j.state IN ('sending','uncertain'),
      state=CASE WHEN j.state IN ('pending','claimed') THEN 'suppressed' ELSE j.state END,
      claim_token=CASE WHEN j.state IN ('pending','claimed') THEN NULL ELSE j.claim_token END,
      lease_until=CASE WHEN j.state IN ('pending','claimed') THEN NULL ELSE j.lease_until END,
      attempts=CASE WHEN j.state='claimed' THEN j.attempts-1 ELSE j.attempts END
  FROM public.booking_events ev
  WHERE j.employee_id=p_employee AND j.channel='reminder' AND ev.id=j.event_id
    AND (p_booking IS NULL OR ev.booking_id=p_booking)
    AND j.state IN ('pending','claimed','sending','uncertain')
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.suppress_booking_reminders(uuid,uuid,boolean) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.schedule_booking_reminder(p_employee uuid,p_event uuid,p_minutes integer,p_now timestamptz)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_due timestamptz;
  v_revision integer;
BEGIN
  SELECT b.starts_at-make_interval(mins=>p_minutes),r.recipient_revision INTO v_due,v_revision
  FROM public.bookings b JOIN public.booking_events ev ON ev.booking_id=b.id AND ev.version=b.version
  JOIN public.employees e ON e.id=b.employee_id
  JOIN public.booking_reminder_bindings r ON r.event_id=ev.id AND r.recipient_revision=e.recipient_revision
  WHERE ev.id=p_event AND b.employee_id=p_employee AND b.canceled_at IS NULL
    AND e.recipient_digest IS NOT NULL AND b.starts_at>p_now;
  IF NOT FOUND OR v_due<p_now THEN
    UPDATE public.booking_email_jobs SET state='suppressed',claim_token=NULL,lease_until=NULL,
      attempts=CASE WHEN state='claimed' THEN attempts-1 ELSE attempts END
    WHERE event_id=p_event AND channel='reminder' AND state IN ('pending','claimed');
    UPDATE public.booking_email_jobs SET retry_suppressed=true
    WHERE event_id=p_event AND channel='reminder' AND state IN ('sending','uncertain');
    RETURN;
  END IF;
  INSERT INTO public.booking_email_jobs AS j(event_id,employee_id,recipient_revision,channel,due_at)
  VALUES(p_event,p_employee,v_revision,'reminder',v_due)
  ON CONFLICT(event_id,channel) DO UPDATE SET
    due_at=greatest(excluded.due_at,j.retry_after),
    state=CASE WHEN j.state IN ('sending','uncertain') THEN j.state ELSE 'pending' END,
    claim_token=CASE WHEN j.state IN ('sending','uncertain') THEN j.claim_token END,
    lease_until=CASE WHEN j.state IN ('sending','uncertain') THEN j.lease_until END,
    attempts=CASE WHEN j.state='claimed' THEN j.attempts-1 ELSE j.attempts END
  WHERE j.recipient_revision=excluded.recipient_revision AND NOT j.retry_suppressed
    AND (j.state IN ('sending','uncertain') OR
         (j.state IN ('pending','claimed','suppressed') AND j.attempts<4));
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.schedule_booking_reminder(uuid,uuid,integer,timestamptz) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.reconcile_booking_reminders() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_event uuid;
BEGIN
  IF OLD.reminder=NEW.reminder AND OLD.reminder_minutes=NEW.reminder_minutes THEN RETURN NEW; END IF;
  IF NOT NEW.reminder THEN
    PERFORM public.suppress_booking_reminders(NEW.employee_id,NULL,true);
    RETURN NEW;
  END IF;
  IF NOT OLD.reminder THEN
    -- Only an explicit opt-in can establish a binding for a legacy revision.
    INSERT INTO public.booking_reminder_bindings(event_id,recipient_revision)
    SELECT ev.id,e.recipient_revision FROM public.bookings b
    JOIN public.booking_events ev ON ev.booking_id=b.id AND ev.version=b.version
    JOIN public.employees e ON e.id=b.employee_id
    WHERE e.id=NEW.employee_id AND b.canceled_at IS NULL AND b.starts_at>v_now
      AND e.recipient_digest IS NOT NULL
    ON CONFLICT(event_id) DO NOTHING;
  END IF;
  FOR v_event IN SELECT ev.id FROM public.bookings b
    JOIN public.booking_events ev ON ev.booking_id=b.id AND ev.version=b.version
    WHERE b.employee_id=NEW.employee_id AND b.canceled_at IS NULL AND b.starts_at>v_now
  LOOP
    PERFORM public.schedule_booking_reminder(NEW.employee_id,v_event,NEW.reminder_minutes,v_now);
  END LOOP;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.reconcile_booking_reminders() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER reconcile_booking_reminders AFTER UPDATE OF reminder,reminder_minutes ON public.notification_preferences
FOR EACH ROW EXECUTE FUNCTION public.reconcile_booking_reminders();
--> statement-breakpoint
CREATE FUNCTION public.invalidate_booking_reminders() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM public.suppress_booking_reminders(NEW.id,NULL,false);
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.invalidate_booking_reminders() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER invalidate_booking_reminders AFTER UPDATE ON public.employees
FOR EACH ROW WHEN (OLD.recipient_revision IS DISTINCT FROM NEW.recipient_revision)
EXECUTE FUNCTION public.invalidate_booking_reminders();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.enqueue_booking_email() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_employee public.employees%ROWTYPE;
  v_minutes integer;
BEGIN
  SELECT e.* INTO v_employee FROM public.bookings b JOIN public.employees e ON e.id=b.employee_id
  WHERE b.id=NEW.booking_id FOR SHARE OF e;
  IF v_employee.recipient_digest IS NOT NULL AND public.booking_email_enabled(v_employee.id,NEW.event_type) THEN
    INSERT INTO public.booking_email_jobs(event_id,employee_id,recipient_revision)
    VALUES(NEW.event_id,v_employee.id,v_employee.recipient_revision);
  END IF;
  IF NEW.event_type IN ('BOOKING_CANCELED','BOOKING_RESCHEDULED') THEN
    PERFORM public.suppress_booking_reminders(v_employee.id,NEW.booking_id,false);
  END IF;
  IF NEW.event_type<>'BOOKING_CANCELED' THEN
    INSERT INTO public.booking_reminder_bindings(event_id,recipient_revision)
    VALUES(NEW.event_id,CASE WHEN v_employee.recipient_digest IS NOT NULL THEN v_employee.recipient_revision END);
    SELECT reminder_minutes INTO v_minutes FROM public.notification_preferences
    WHERE employee_id=v_employee.id AND reminder;
    IF FOUND THEN
      PERFORM public.schedule_booking_reminder(v_employee.id,NEW.event_id,v_minutes,clock_timestamp());
    END IF;
  END IF;
  RETURN NEW;
END $$;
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
    AND public.booking_email_deadline(j.channel,ev.occurred_at,ev.starts_at)<=clock_timestamp();
  UPDATE public.booking_email_jobs SET state='failed',claim_token=NULL,lease_until=NULL
  WHERE state='claimed' AND lease_until<=clock_timestamp() AND attempts>=4;

  SELECT j.* INTO claimed FROM public.booking_email_jobs j
  JOIN public.booking_events ev ON ev.id=j.event_id
  WHERE j.channel IN ('email','reminder') AND j.attempts<4 AND j.due_at<=clock_timestamp()
    AND (j.state='pending' OR (j.state='claimed' AND j.lease_until<=clock_timestamp()))
    AND (j.channel='reminder' OR NOT EXISTS (
      SELECT FROM public.booking_events earlier JOIN public.booking_email_jobs prior ON prior.event_id=earlier.id
      WHERE earlier.booking_id=ev.booking_id AND earlier.version<ev.version AND prior.channel=j.channel
        AND prior.state IN ('pending','claimed','sending','uncertain')
        AND earlier.occurred_at+interval '24 hours'>clock_timestamp()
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
  IF public.booking_email_deadline(job.channel,ev.occurred_at,ev.starts_at)<=clock_timestamp() THEN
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
  RETURN jsonb_build_object('type',CASE WHEN job.channel='reminder' THEN 'BOOKING_REMINDER' ELSE ev.type END,'admin',ev.canceled_by_administration,
    'current',public.booking_snapshot(ev.room_id,ev.room_name,ev.room_location,ev.starts_at,ev.ends_at)-'roomId'-'roomLocation',
    'previous',CASE WHEN job.channel='email' AND ev.type='BOOKING_RESCHEDULED' THEN
      public.booking_snapshot(ev.previous_room_id,ev.previous_room_name,ev.previous_room_location,
        ev.previous_starts_at,ev.previous_ends_at)-'roomId'-'roomLocation' END);
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.finish_booking_email(p_id uuid,p_token uuid,p_outcome text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  job public.booking_email_jobs%ROWTYPE;
  retry_at timestamptz;
  next_attempt timestamptz;
BEGIN
  SELECT * INTO job FROM public.booking_email_jobs WHERE id=p_id AND claim_token=p_token
    AND (state='sending' OR (state='claimed' AND lease_until>clock_timestamp() AND p_outcome='retry'))
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_outcome='retry' THEN
    retry_at := clock_timestamp() + (ARRAY[interval '1 minute',interval '5 minutes',interval '15 minutes'])[job.attempts];
    next_attempt := greatest(retry_at,job.due_at);
    IF job.retry_suppressed THEN p_outcome := 'suppressed';
    ELSIF job.attempts>=4 THEN p_outcome := 'failed';
    ELSIF next_attempt >= (SELECT public.booking_email_deadline(job.channel,occurred_at,starts_at) FROM public.booking_events WHERE id=job.event_id) THEN
      p_outcome := 'expired';
    ELSE p_outcome := 'pending';
    END IF;
  ELSIF p_outcome IS NULL OR p_outcome NOT IN ('accepted','uncertain','failed') THEN
    RAISE EXCEPTION 'Invalid delivery outcome';
  END IF;
  UPDATE public.booking_email_jobs SET state=p_outcome,claim_token=NULL,lease_until=NULL,
    retry_after=COALESCE(retry_at,retry_after),due_at=COALESCE(next_attempt,due_at) WHERE id=p_id;
  RETURN true;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.finish_booking_email(uuid,uuid,text) FROM PUBLIC;
--> statement-breakpoint
-- Owner-only recovery. The operator must stop the previous worker and confirm
-- the relay's disposition using the opaque Message-ID before invoking this.
CREATE OR REPLACE FUNCTION public.reconcile_booking_email(p_id uuid,p_outcome text) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  job public.booking_email_jobs%ROWTYPE;
BEGIN
  SELECT * INTO job FROM public.booking_email_jobs WHERE id=p_id AND state='uncertain' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_outcome='not_accepted' THEN
    IF job.retry_suppressed THEN p_outcome := 'suppressed';
    ELSIF job.attempts>=4 THEN p_outcome := 'failed';
    ELSIF greatest(clock_timestamp(),job.due_at)>=(SELECT public.booking_email_deadline(job.channel,occurred_at,starts_at) FROM public.booking_events WHERE id=job.event_id) THEN
      p_outcome := 'expired';
    ELSE p_outcome := 'pending';
    END IF;
  ELSIF p_outcome IS DISTINCT FROM 'accepted' THEN
    RAISE EXCEPTION 'Unconfirmed relay outcome';
  END IF;
  UPDATE public.booking_email_jobs SET state=p_outcome,claim_token=NULL,lease_until=NULL,
    due_at=greatest(clock_timestamp(),job.due_at) WHERE id=p_id;
  RETURN true;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.reconcile_booking_email(uuid,text) FROM PUBLIC;
