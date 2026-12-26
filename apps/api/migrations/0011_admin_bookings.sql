CREATE OR REPLACE FUNCTION public.record_booking_notification()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_event uuid;
  v_admin uuid;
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
    -- Only an in-flight, room-locked administrative command can have a pending receipt.
    SELECT actor_id INTO v_admin FROM public.domain_commands
    WHERE action='booking.cancel' AND target_id=NEW.id::text AND receipt IS NULL;
    INSERT INTO public.booking_events(booking_id,version,type,occurred_at,actor_id,actor_kind,canceled_by_administration,
      previous_room_id,previous_room_name,previous_room_location,previous_starts_at,previous_ends_at,
      room_id,room_name,room_location,starts_at,ends_at)
    VALUES(NEW.id,NEW.version,'BOOKING_CANCELED',NEW.canceled_at,coalesce(v_admin,NEW.employee_id),
      CASE WHEN v_admin IS NULL THEN 'employee' ELSE 'administrator' END,v_admin IS NOT NULL,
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
CREATE FUNCTION public.admin_booking_rows(p_now timestamptz)
RETURNS TABLE(id uuid,employee_id uuid,room_id text,starts_at timestamptz,status text,item jsonb)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT b.id,b.employee_id,b.room_id,b.starts_at,state.status,
    public.booking_snapshot(b.room_id,b.room_name_snapshot,b.room_location_snapshot,b.starts_at,b.ends_at) ||
    jsonb_build_object('id',b.id,'employeeId',b.employee_id,'status',state.status,'version',b.version,
      'canceledAt',to_char(b.canceled_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'allowedActions',CASE WHEN state.status='upcoming' THEN '["cancel"]'::jsonb ELSE '[]'::jsonb END)
  FROM public.bookings b
  CROSS JOIN LATERAL (SELECT CASE WHEN b.canceled_at IS NOT NULL THEN 'canceled'
    WHEN p_now<b.starts_at THEN 'upcoming' WHEN p_now<b.ends_at THEN 'in_progress' ELSE 'completed' END AS status) state
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_booking_rows(timestamptz) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.admin_booking_list(p_actor jsonb,p_status text,p_room text,p_employee uuid,
  p_from date,p_to date,p_page bigint,p_size integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM public.room_domain_actor(p_actor,true);
  IF p_page IS NULL OR p_page NOT BETWEEN 1 AND 9007199254740991 OR p_size IS NULL OR p_size NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE='P0001';
  END IF;
  WITH filtered AS MATERIALIZED (
    SELECT id,starts_at,item FROM public.admin_booking_rows(statement_timestamp())
    WHERE (p_status IS NULL OR status=p_status) AND (p_room IS NULL OR room_id=p_room)
      AND (p_employee IS NULL OR employee_id=p_employee)
      AND (p_from IS NULL OR (starts_at AT TIME ZONE 'America/La_Paz')::date>=p_from)
      AND (p_to IS NULL OR (starts_at AT TIME ZONE 'America/La_Paz')::date<=p_to)
  ), page AS (
    SELECT * FROM filtered ORDER BY starts_at DESC,id DESC LIMIT p_size OFFSET (p_page-1)*p_size
  )
  SELECT jsonb_build_object('page',p_page,'pageSize',p_size,'total',(SELECT count(*) FROM filtered),
    'items',coalesce(jsonb_agg(item ORDER BY starts_at DESC,id DESC),'[]'::jsonb)) INTO v_result FROM page;
  RETURN v_result;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_booking_list(jsonb,text,text,uuid,date,date,bigint,integer) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.admin_booking_detail(p_actor jsonb,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM public.room_domain_actor(p_actor,true);
  SELECT item INTO v_result FROM public.admin_booking_rows(statement_timestamp()) WHERE id=p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  RETURN v_result;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_booking_detail(jsonb,uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.admin_cancel_booking(p_actor jsonb,p_key uuid,p_fingerprint text,p_id uuid,p_version integer,p_reason text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_actor uuid;
  v_command public.domain_commands%ROWTYPE;
  v_owner uuid;
  v_room text;
  v_booking public.bookings%ROWTYPE;
  v_before jsonb;
  v_after jsonb;
  v_now timestamptz;
BEGIN
  v_actor := public.room_domain_actor(p_actor,true);
  IF p_id IS NULL OR p_key IS NULL OR p_version IS NULL OR p_version<1 OR p_fingerprint IS NULL
     OR p_fingerprint !~ '^[a-f0-9]{64}$' OR p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 5 AND 200
     OR p_reason ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE='P0001';
  END IF;
  INSERT INTO public.domain_commands(actor_id,operation_id,action,target_id,fingerprint)
  VALUES(v_actor,p_key,'booking.cancel',p_id::text,p_fingerprint)
  ON CONFLICT (actor_id,operation_id) DO NOTHING;
  IF NOT FOUND THEN
    SELECT * INTO v_command FROM public.domain_commands WHERE actor_id=v_actor AND operation_id=p_key;
    IF v_command.action <> 'booking.cancel' OR v_command.target_id IS DISTINCT FROM p_id::text
       OR v_command.fingerprint IS DISTINCT FROM p_fingerprint THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001';
    END IF;
    IF v_command.receipt IS NULL THEN RAISE EXCEPTION 'TEMPORARILY_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
    RETURN v_command.receipt;
  END IF;
  SELECT employee_id,room_id INTO v_owner,v_room FROM public.bookings WHERE id=p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  IF v_owner<>v_actor THEN PERFORM 1 FROM public.employees WHERE id=v_owner FOR SHARE; END IF;
  PERFORM 1 FROM public.rooms WHERE id=v_room FOR UPDATE;
  SELECT * INTO v_booking FROM public.bookings WHERE id=p_id AND employee_id=v_owner FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_NOT_FOUND' USING ERRCODE='P0001'; END IF;
  IF v_booking.canceled_at IS NOT NULL THEN RAISE EXCEPTION 'ACTION_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
  IF v_booking.version<>p_version THEN RAISE EXCEPTION 'STALE_BOOKING' USING ERRCODE='P0001'; END IF;
  IF v_booking.room_id<>v_room THEN RAISE EXCEPTION 'retry booking room' USING ERRCODE='40001'; END IF;
  v_now := clock_timestamp();
  IF v_booking.starts_at<=v_now THEN RAISE EXCEPTION 'BOOKING_STARTED' USING ERRCODE='P0001'; END IF;
  SELECT item INTO v_before FROM public.admin_booking_rows(v_now) WHERE id=p_id;
  UPDATE public.bookings SET canceled_at=v_now WHERE id=p_id;
  SELECT item INTO v_after FROM public.admin_booking_rows(v_now) WHERE id=p_id;
  INSERT INTO public.domain_audit(actor_id,operation_id,target_kind,target_id,booking_owner_id,action,reason,"before","after")
  VALUES(v_actor,p_key,'booking',p_id::text,v_owner,'cancel',btrim(p_reason),v_before,v_after);
  UPDATE public.domain_commands SET receipt=v_after WHERE actor_id=v_actor AND operation_id=p_key;
  IF v_booking.starts_at<=clock_timestamp() THEN RAISE EXCEPTION 'BOOKING_STARTED' USING ERRCODE='P0001'; END IF;
  RETURN v_after;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_cancel_booking(jsonb,uuid,text,uuid,integer,text) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.audit_week(p_week jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_agg(jsonb_build_object('weekday',day->'weekday','windows',coalesce((
    SELECT jsonb_agg(jsonb_build_object('startTime',w->'startTime','endTime',w->'endTime') ORDER BY w->>'startTime')
    FROM jsonb_array_elements(day->'windows') w
  ),'[]'::jsonb)) ORDER BY day->'weekday')
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_week)='array' THEN p_week ELSE '[]'::jsonb END) day
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.audit_week(jsonb) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.admin_audit_list(p_actor jsonb,p_area text,p_action text,p_actor_id uuid,p_target text,
  p_outcome text,p_from date,p_to date,p_page bigint,p_size integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM public.room_domain_actor(p_actor,true);
  IF p_page IS NULL OR p_page NOT BETWEEN 1 AND 9007199254740991 OR p_size IS NULL OR p_size NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE='P0001';
  END IF;
  WITH events AS (
    SELECT id,target_kind AS area,action,actor_id,target_id,'completed' AS outcome,created_at,
      CASE WHEN target_kind='booking' THEN reason END AS reason,
      CASE target_kind WHEN 'booking' THEN jsonb_build_object(
        'roomName',"before"->'roomName','date',"before"->'date','startTime',"before"->'startTime',
        'endTime',"before"->'endTime','beforeStatus',"before"->'status','afterStatus',"after"->'status')
      WHEN 'room' THEN jsonb_build_object('beforeActive',"before"->'active','afterActive',"after"->'active',
        'nameChanged',"before"->'name' IS DISTINCT FROM "after"->'name',
        'locationChanged',"before"->'location' IS DISTINCT FROM "after"->'location',
        'amenitiesChanged',"before"->'amenities' IS DISTINCT FROM "after"->'amenities',
        'beforeCapacity',"before"->'capacity','afterCapacity',"after"->'capacity','affectedCount',affected_count)
      WHEN 'schedule' THEN CASE WHEN action='weekly' THEN jsonb_build_object(
        'affectedCount',affected_count,'beforeWeekly',public.audit_week("before"),'afterWeekly',public.audit_week("after"))
      ELSE jsonb_build_object('affectedCount',affected_count,
        'beforeDate',"before"->'date','afterDate',"after"->'date',
        'beforeKind',"before"->'kind','afterKind',"after"->'kind',
        'beforeStart',"before"->'startTime','afterStart',"after"->'startTime',
        'beforeEnd',"before"->'endTime','afterEnd',"after"->'endTime') END END AS summary
    FROM public.domain_audit
    UNION ALL
    SELECT id,'user',safe.action,actor_id,target_id::text,CASE safe.event WHEN 'completion' THEN 'completed' ELSE safe.event END,
      created_at,NULL::text,jsonb_strip_nulls(jsonb_build_object('event',safe.event,'hasOutcomeCode',outcome_code IS NOT NULL,
        'fromRole',CASE WHEN details->>'fromRole' IN ('employee','administrator') THEN details->>'fromRole' END,
        'toRole',CASE WHEN details->>'toRole' IN ('employee','administrator') THEN details->>'toRole' END,
        'fromEnabled',CASE WHEN jsonb_typeof(details->'fromEnabled')='boolean' THEN details->'fromEnabled' END,
        'toEnabled',CASE WHEN jsonb_typeof(details->'toEnabled')='boolean' THEN details->'toEnabled' END,
        'emailChanged',CASE WHEN safe.action='profile' AND safe.event IN ('completion','recovery')
          AND (jsonb_typeof(details->'fields')='array' OR jsonb_typeof(details->'changedFields')='array')
          THEN (safe.event='completion' OR outcome_code IS NULL) AND (coalesce((details->'fields') ? 'email',false) OR coalesce((details->'changedFields') ? 'email',false)) END))
    FROM public.management_audit m
    CROSS JOIN LATERAL (SELECT
      CASE WHEN m.action IN ('create','profile','status','role','credential-email') THEN m.action ELSE 'redacted' END AS action,
      CASE WHEN m.event IN ('intent','denied','completion','partial','failure','recovery') THEN m.event ELSE 'redacted' END AS event
    ) safe
  ), filtered AS MATERIALIZED (
    SELECT * FROM events WHERE (p_area IS NULL OR area=p_area) AND (p_action IS NULL OR action=p_action)
      AND (p_actor_id IS NULL OR actor_id=p_actor_id) AND (p_target IS NULL OR target_id=p_target)
      AND (p_outcome IS NULL OR outcome=p_outcome)
      AND (p_from IS NULL OR (created_at AT TIME ZONE 'America/La_Paz')::date>=p_from)
      AND (p_to IS NULL OR (created_at AT TIME ZONE 'America/La_Paz')::date<=p_to)
  ), page AS (
    SELECT * FROM filtered ORDER BY created_at DESC,id DESC LIMIT p_size OFFSET (p_page-1)*p_size
  )
  SELECT jsonb_build_object('page',p_page,'pageSize',p_size,'total',(SELECT count(*) FROM filtered),
    'items',coalesce(jsonb_agg(jsonb_build_object('id',id,'area',area,'action',action,'actorId',actor_id,
      'targetKind',area,'targetId',target_id,'outcome',outcome,'reason',reason,'summary',summary,
      'createdAt',to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
      ORDER BY created_at DESC,id DESC),'[]'::jsonb)) INTO v_result FROM page;
  RETURN v_result;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_audit_list(jsonb,text,text,uuid,text,text,date,date,bigint,integer) FROM PUBLIC;
