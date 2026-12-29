ALTER TABLE public.series_confirmations
  ADD COLUMN email_event_id uuid UNIQUE REFERENCES public.booking_events(id);
--> statement-breakpoint
CREATE INDEX series_confirmation_events_series ON public.series_confirmation_events(series_id);
--> statement-breakpoint
-- The anchor is the earliest original occurrence, not the first current booking.
-- Preserve original intent and deadline for groups already committed under 0020.
CREATE FUNCTION public.enqueue_series_confirmation(p_series uuid,p_migrating boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_summary public.series_confirmations%ROWTYPE;
  v_owner uuid;
  v_anchor uuid;
BEGIN
  SELECT * INTO v_summary FROM public.series_confirmations WHERE series_id=p_series FOR UPDATE;
  IF NOT FOUND OR v_summary.recipient_revision IS NULL OR v_summary.email_event_id IS NOT NULL THEN RETURN; END IF;
  SELECT employee_id INTO v_owner FROM public.booking_series WHERE id=p_series;
  SELECT e.id INTO v_anchor FROM public.series_confirmation_events link
    JOIN public.booking_events e ON e.id=link.event_id AND e.version=link.event_version
    JOIN public.series_occurrences member ON member.series_id=link.series_id AND member.booking_id=e.booking_id
    WHERE link.series_id=p_series AND member.employee_id=v_owner
    ORDER BY member.original_start LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing series confirmation event'; END IF;
  UPDATE public.series_confirmations SET email_event_id=v_anchor WHERE series_id=p_series;
  INSERT INTO public.booking_email_jobs(event_id,employee_id,recipient_revision,due_at,state)
  SELECT v_anchor,v_owner,v_summary.recipient_revision,v_summary.created_at,
    CASE WHEN v_summary.created_at+interval '24 hours'<=clock_timestamp() THEN 'expired'
         -- 0020 stored no job to fence a subsequent opt-out. An explicit
         -- preference row cannot establish continuous consent through upgrade.
         WHEN p_migrating AND EXISTS (SELECT 1 FROM public.notification_preferences WHERE employee_id=v_owner)
           THEN 'suppressed'
         WHEN e.recipient_revision<>v_summary.recipient_revision OR e.recipient_digest IS NULL
           OR NOT public.booking_email_enabled(v_owner,'BOOKING_CONFIRMED') THEN 'suppressed'
         ELSE 'pending' END
  FROM public.employees e WHERE e.id=v_owner;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.enqueue_series_confirmation(uuid,boolean) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.queue_completed_series() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF (SELECT count(*) FROM public.series_confirmation_events WHERE series_id=NEW.series_id)=
     (SELECT occurrence_count FROM public.series_confirmations WHERE series_id=NEW.series_id) THEN
    PERFORM public.enqueue_series_confirmation(NEW.series_id,false);
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.queue_completed_series() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER queue_completed_series AFTER INSERT ON public.series_confirmation_events
FOR EACH ROW EXECUTE FUNCTION public.queue_completed_series();
--> statement-breakpoint
SELECT public.enqueue_series_confirmation(series_id,true) FROM public.series_confirmations
WHERE recipient_revision IS NOT NULL AND email_event_id IS NULL;
--> statement-breakpoint
CREATE FUNCTION public.series_confirmation_snapshot(p_series uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('roomName',s.room_name,'dates',c.dates,'count',c.occurrence_count,
    'startTime',s.pattern->>'startTime','endTime',
    CASE WHEN (s.pattern->>'startTime')::time + make_interval(mins=>(s.pattern->>'durationMinutes')::integer)=time '00:00'
      THEN '24:00' ELSE to_char(date '2000-01-01'+(s.pattern->>'startTime')::time +
        make_interval(mins=>(s.pattern->>'durationMinutes')::integer),'HH24:MI') END)
  FROM public.booking_series s JOIN public.series_confirmations c ON c.series_id=s.id WHERE s.id=p_series
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.series_confirmation_snapshot(uuid) FROM PUBLIC;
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
  )
  SELECT EXISTS(SELECT 1 FROM updated) OR EXISTS(SELECT 1 FROM grouped)
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.read_all_employee_notifications(p_employee_id uuid)
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  UPDATE public.notifications n SET read_at=clock_timestamp()
  FROM public.bookings b WHERE b.id=n.booking_id AND b.employee_id=p_employee_id AND n.read_at IS NULL;
  UPDATE public.series_confirmations c SET read_at=clock_timestamp()
  FROM public.booking_series s WHERE s.id=c.series_id AND s.employee_id=p_employee_id AND c.read_at IS NULL
$$;
--> statement-breakpoint
CREATE FUNCTION public.booking_job_deadline(p_channel text,p_event uuid) RETURNS timestamptz
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT public.booking_email_deadline(p_channel,coalesce(c.created_at,e.occurred_at),e.starts_at)
  FROM public.booking_events e LEFT JOIN public.series_confirmations c ON c.email_event_id=e.id WHERE e.id=p_event
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.booking_job_deadline(text,uuid) FROM PUBLIC;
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
      SELECT FROM public.booking_events earlier
      LEFT JOIN public.series_confirmation_events member ON member.event_id=earlier.id
      LEFT JOIN public.series_confirmations summary ON summary.series_id=member.series_id
      JOIN public.booking_email_jobs prior ON prior.event_id=coalesce(summary.email_event_id,earlier.id)
      WHERE earlier.booking_id=ev.booking_id AND earlier.version<ev.version AND prior.channel=j.channel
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
    ELSIF next_attempt >= public.booking_job_deadline(job.channel,job.event_id) THEN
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
    ELSIF greatest(clock_timestamp(),job.due_at)>=public.booking_job_deadline(job.channel,job.event_id) THEN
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
