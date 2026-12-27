ALTER TABLE public.booking_email_jobs ADD COLUMN retry_suppressed boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE TABLE public.notification_preferences (
  employee_id uuid PRIMARY KEY REFERENCES public.employees(id) ON DELETE CASCADE,
  version integer NOT NULL DEFAULT 1,
  confirmation boolean NOT NULL DEFAULT true,
  cancellation boolean NOT NULL DEFAULT true,
  reschedule boolean NOT NULL DEFAULT true,
  reminder boolean NOT NULL DEFAULT false,
  reminder_minutes integer NOT NULL DEFAULT 30,
  CONSTRAINT notification_preferences_version_positive CHECK (version>0),
  CONSTRAINT notification_preferences_lead CHECK (reminder_minutes IN (15,30,60))
);
--> statement-breakpoint
CREATE FUNCTION public.employee_notification_preferences(p_actor jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_employee uuid := public.room_domain_actor(p_actor,false);
  v_result jsonb;
BEGIN
  -- An absent row has the same defaults as a newly created row.
  SELECT jsonb_build_object('version',coalesce(p.version,1),
    'confirmation',coalesce(p.confirmation,true),'cancellation',coalesce(p.cancellation,true),
    'reschedule',coalesce(p.reschedule,true),'reminder',coalesce(p.reminder,false),
    'reminderMinutes',coalesce(p.reminder_minutes,30)) INTO v_result
  FROM public.employees e LEFT JOIN public.notification_preferences p ON p.employee_id=e.id
  WHERE e.id=v_employee;
  RETURN v_result;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.employee_notification_preferences(jsonb) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.booking_email_enabled(p_owner uuid,p_event text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce((SELECT CASE p_event
    WHEN 'BOOKING_CONFIRMED' THEN confirmation
    WHEN 'BOOKING_CANCELED' THEN cancellation
    WHEN 'BOOKING_RESCHEDULED' THEN reschedule
    ELSE false END
  FROM public.notification_preferences WHERE employee_id=p_owner),true)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.booking_email_enabled(uuid,text) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.save_notification_preferences(p_actor jsonb,p_version integer,
    p_confirmation boolean,p_cancellation boolean,p_reschedule boolean,p_reminder boolean,p_minutes integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_employee uuid;
  v_current public.notification_preferences%ROWTYPE;
BEGIN
  -- Lock the employee before session verification, preferences and jobs. This
  -- serializes saves with inbox inserts and the worker's last dispatch check.
  PERFORM 1 FROM public.employees WHERE id=(p_actor->>'employeeId')::uuid FOR UPDATE;
  v_employee := public.room_domain_actor(p_actor,false);
  IF p_version IS NULL OR p_version<1 OR p_confirmation IS NULL OR p_cancellation IS NULL
    OR p_reschedule IS NULL OR p_reminder IS NULL OR p_minutes IS NULL OR p_minutes NOT IN (15,30,60) THEN
    RAISE EXCEPTION 'INVALID_PREFERENCES' USING ERRCODE='P0001';
  END IF;
  INSERT INTO public.notification_preferences(employee_id) VALUES(v_employee) ON CONFLICT DO NOTHING;
  SELECT * INTO v_current FROM public.notification_preferences WHERE employee_id=v_employee;
  IF p_version IN (v_current.version,v_current.version-1) AND
     (v_current.confirmation,v_current.cancellation,v_current.reschedule,v_current.reminder,v_current.reminder_minutes)
     = (p_confirmation,p_cancellation,p_reschedule,p_reminder,p_minutes) THEN
    RETURN public.employee_notification_preferences(p_actor);
  END IF;
  IF p_version<>v_current.version THEN RAISE EXCEPTION 'STALE_PREFERENCES' USING ERRCODE='P0001'; END IF;
  UPDATE public.notification_preferences SET version=version+1,confirmation=p_confirmation,
    cancellation=p_cancellation,reschedule=p_reschedule,reminder=p_reminder,reminder_minutes=p_minutes
  WHERE employee_id=v_employee;
  -- In-flight and ambiguous attempts retain their delivery evidence, but
  -- opting back in must never revive a retry of this event.
  UPDATE public.booking_email_jobs j SET retry_suppressed=true,
    state=CASE WHEN j.state IN ('pending','claimed') THEN 'suppressed' ELSE j.state END,
    claim_token=CASE WHEN j.state IN ('pending','claimed') THEN NULL ELSE j.claim_token END,
    lease_until=CASE WHEN j.state IN ('pending','claimed') THEN NULL ELSE j.lease_until END
  FROM public.booking_events ev
  WHERE j.employee_id=v_employee AND j.event_id=ev.id AND j.channel='email'
    AND j.state IN ('pending','claimed','sending','uncertain') AND NOT j.retry_suppressed
    AND NOT public.booking_email_enabled(v_employee,ev.type);
  RETURN public.employee_notification_preferences(p_actor);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.save_notification_preferences(jsonb,integer,boolean,boolean,boolean,boolean,integer) FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.enqueue_booking_email() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_employee public.employees%ROWTYPE;
BEGIN
  SELECT e.* INTO v_employee FROM public.bookings b JOIN public.employees e ON e.id=b.employee_id
  WHERE b.id=NEW.booking_id FOR SHARE OF e;
  IF v_employee.recipient_digest IS NOT NULL AND public.booking_email_enabled(v_employee.id,NEW.event_type) THEN
    INSERT INTO public.booking_email_jobs(event_id,employee_id,recipient_revision)
    VALUES(NEW.event_id,v_employee.id,v_employee.recipient_revision);
  END IF;
  RETURN NEW;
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
  IF ev.occurred_at+interval '24 hours'<=clock_timestamp() THEN
    UPDATE public.booking_email_jobs SET state='expired',claim_token=NULL,lease_until=NULL WHERE id=p_id;
    RETURN NULL;
  END IF;
  IF owner.recipient_revision=job.recipient_revision AND
     (owner.recipient_digest IS DISTINCT FROM p_digest OR owner.access_role IS DISTINCT FROM p_role) THEN
    UPDATE public.employees SET recipient_digest=NULL WHERE id=owner.id;
    owner.recipient_digest := NULL;
  END IF;
  IF job.retry_suppressed OR NOT public.booking_email_enabled(owner.id,ev.type)
     OR owner.recipient_revision<>job.recipient_revision OR owner.recipient_digest IS NULL
     OR owner.access_blocked OR owner.setup_pending OR owner.email_reverification_pending
     OR owner.last_verified_sign_in_at IS NULL OR owner.access_role IS NULL THEN
    UPDATE public.booking_email_jobs SET state='suppressed',claim_token=NULL,lease_until=NULL WHERE id=p_id;
    RETURN NULL;
  END IF;
  UPDATE public.booking_email_jobs SET state='sending',lease_until=clock_timestamp()+interval '2 minutes'
  WHERE id=p_id;
  RETURN jsonb_build_object('type',ev.type,'admin',ev.canceled_by_administration,
    'current',public.booking_snapshot(ev.room_id,ev.room_name,ev.room_location,ev.starts_at,ev.ends_at)-'roomId'-'roomLocation',
    'previous',CASE WHEN ev.type='BOOKING_RESCHEDULED' THEN
      public.booking_snapshot(ev.previous_room_id,ev.previous_room_name,ev.previous_room_location,
        ev.previous_starts_at,ev.previous_ends_at)-'roomId'-'roomLocation' END);
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.finish_booking_email(p_id uuid,p_token uuid,p_outcome text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  job public.booking_email_jobs%ROWTYPE;
  retry_at timestamptz;
BEGIN
  SELECT * INTO job FROM public.booking_email_jobs WHERE id=p_id AND claim_token=p_token
    AND (state='sending' OR (state='claimed' AND lease_until>clock_timestamp() AND p_outcome='retry'))
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_outcome='retry' THEN
    retry_at := clock_timestamp() + (ARRAY[interval '1 minute',interval '5 minutes',interval '15 minutes'])[job.attempts];
    IF job.retry_suppressed THEN p_outcome := 'suppressed';
    ELSIF job.attempts>=4 THEN p_outcome := 'failed';
    ELSIF retry_at >= (SELECT occurred_at+interval '24 hours' FROM public.booking_events WHERE id=job.event_id) THEN
      p_outcome := 'expired';
    ELSE p_outcome := 'pending';
    END IF;
  ELSIF p_outcome IS NULL OR p_outcome NOT IN ('accepted','uncertain','failed') THEN
    RAISE EXCEPTION 'Invalid delivery outcome';
  END IF;
  UPDATE public.booking_email_jobs SET state=p_outcome,claim_token=NULL,lease_until=NULL,
    due_at=COALESCE(retry_at,due_at) WHERE id=p_id;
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
    ELSIF clock_timestamp()>=(SELECT occurred_at+interval '24 hours' FROM public.booking_events WHERE id=job.event_id) THEN
      p_outcome := 'expired';
    ELSE p_outcome := 'pending';
    END IF;
  ELSIF p_outcome IS DISTINCT FROM 'accepted' THEN
    RAISE EXCEPTION 'Unconfirmed relay outcome';
  END IF;
  UPDATE public.booking_email_jobs SET state=p_outcome,claim_token=NULL,lease_until=NULL,
    due_at=clock_timestamp() WHERE id=p_id;
  RETURN true;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.reconcile_booking_email(uuid,text) FROM PUBLIC;
