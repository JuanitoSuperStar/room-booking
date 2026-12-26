ALTER TABLE public.employees ADD COLUMN recipient_client_id text;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.update_recipient_binding() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  -- Management blocks precede provider changes, including interrupted operations.
  IF NEW.access_blocked OR NEW.setup_pending OR NEW.email_reverification_pending
     OR NEW.access_role IS NULL OR NEW.last_verified_sign_in_at IS NULL THEN
    NEW.recipient_digest := NULL;
  END IF;
  IF NEW.recipient_digest IS NULL THEN NEW.recipient_client_id := NULL; END IF;
  IF NEW.recipient_digest IS DISTINCT FROM OLD.recipient_digest OR
     NEW.recipient_client_id IS DISTINCT FROM OLD.recipient_client_id THEN
    NEW.recipient_revision := OLD.recipient_revision + 1;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- An earlier binding cannot prove the client used at sign-in. Require a fresh login.
UPDATE public.employees SET recipient_digest=NULL WHERE recipient_digest IS NOT NULL;
--> statement-breakpoint
ALTER TABLE public.booking_email_jobs
  ADD COLUMN attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN claim_token uuid,
  ADD COLUMN lease_until timestamptz,
  ADD CONSTRAINT booking_email_attempt_limit CHECK (attempts BETWEEN 0 AND 4),
  ADD CONSTRAINT booking_email_state CHECK (state IN
    ('pending','claimed','sending','accepted','suppressed','failed','uncertain','expired'));
--> statement-breakpoint
CREATE TABLE public.booking_email_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.booking_email_jobs(id) ON DELETE CASCADE,
  attempt integer NOT NULL,
  state text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
--> statement-breakpoint
CREATE FUNCTION public.record_booking_email_state() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NEW.state IS DISTINCT FROM OLD.state OR NEW.attempts <> OLD.attempts THEN
    INSERT INTO public.booking_email_attempts(job_id,attempt,state)
    VALUES(NEW.id,NEW.attempts,NEW.state);
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.record_booking_email_state() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER record_booking_email_state AFTER UPDATE ON public.booking_email_jobs
FOR EACH ROW EXECUTE FUNCTION public.record_booking_email_state();
--> statement-breakpoint
CREATE FUNCTION public.claim_booking_email() RETURNS jsonb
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
    AND ev.occurred_at+interval '24 hours'<=clock_timestamp();
  UPDATE public.booking_email_jobs SET state='failed',claim_token=NULL,lease_until=NULL
  WHERE state='claimed' AND lease_until<=clock_timestamp() AND attempts>=4;

  SELECT j.* INTO claimed FROM public.booking_email_jobs j
  JOIN public.booking_events ev ON ev.id=j.event_id
  WHERE j.channel='email' AND j.attempts<4 AND j.due_at<=clock_timestamp()
    AND (j.state='pending' OR (j.state='claimed' AND j.lease_until<=clock_timestamp()))
    AND NOT EXISTS (
      SELECT FROM public.booking_events earlier JOIN public.booking_email_jobs prior ON prior.event_id=earlier.id
      WHERE earlier.booking_id=ev.booking_id AND earlier.version<ev.version AND prior.channel=j.channel
        AND prior.state IN ('pending','claimed','sending','uncertain')
        AND earlier.occurred_at+interval '24 hours'>clock_timestamp()
    )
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
REVOKE ALL ON FUNCTION public.claim_booking_email() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.authorize_booking_email(p_id uuid,p_token uuid,p_digest text,p_role text)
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
  IF owner.recipient_revision<>job.recipient_revision OR owner.recipient_digest IS NULL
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
REVOKE ALL ON FUNCTION public.authorize_booking_email(uuid,uuid,text,text) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.finish_booking_email(p_id uuid,p_token uuid,p_outcome text) RETURNS boolean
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
    IF job.attempts>=4 THEN p_outcome := 'failed';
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
CREATE FUNCTION public.reconcile_booking_email(p_id uuid,p_outcome text) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  job public.booking_email_jobs%ROWTYPE;
BEGIN
  SELECT * INTO job FROM public.booking_email_jobs WHERE id=p_id AND state='uncertain' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_outcome='not_accepted' THEN
    IF job.attempts>=4 THEN p_outcome := 'failed';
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
