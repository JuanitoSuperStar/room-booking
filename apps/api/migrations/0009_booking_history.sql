CREATE FUNCTION public.booking_snapshot(p_room text,p_name text,p_location text,p_start timestamptz,p_end timestamptz)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('roomId',p_room,'roomName',p_name,'roomLocation',p_location,
    'date',to_char(s,'YYYY-MM-DD'),'startTime',to_char(s,'HH24:MI'),
    'endTime',CASE WHEN e::date>s::date AND e::time=time '00:00' THEN '24:00' ELSE to_char(e,'HH24:MI') END,
    'durationMinutes',(extract(epoch FROM p_end-p_start)/60)::integer)
  FROM (SELECT p_start AT TIME ZONE 'America/La_Paz' s,p_end AT TIME ZONE 'America/La_Paz' e) local_times
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.booking_snapshot(text,text,text,timestamptz,timestamptz) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.booking_history_rows(p_owner uuid,p_now timestamptz)
RETURNS TABLE(id uuid,starts_at timestamptz,room_id text,current_name text,status text,item jsonb)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT b.id,b.starts_at,b.room_id,r.name,state.status,
    public.booking_snapshot(b.room_id,b.room_name_snapshot,b.room_location_snapshot,b.starts_at,b.ends_at) ||
    jsonb_build_object('id',b.id,'roomActive',r.active,'title',b.title,'status',state.status,'version',b.version,
      'canceledAt',to_char(b.canceled_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'allowedActions',CASE WHEN state.status='upcoming' THEN '["cancel"]'::jsonb ELSE '[]'::jsonb END)
  FROM public.bookings b JOIN public.rooms r ON r.id=b.room_id
  CROSS JOIN LATERAL (SELECT CASE WHEN b.canceled_at IS NOT NULL THEN 'canceled'
    WHEN p_now<b.starts_at THEN 'upcoming' WHEN p_now<b.ends_at THEN 'in_progress' ELSE 'completed' END AS status) state
  WHERE b.employee_id=p_owner
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.booking_history_rows(uuid,timestamptz) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.employee_booking_history(p_actor jsonb,p_status text,p_room text,p_from date,p_to date,p_page bigint,p_size integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_owner uuid;
  v_result jsonb;
BEGIN
  v_owner := public.room_domain_actor(p_actor,false);
  IF p_page IS NULL OR p_page NOT BETWEEN 1 AND 9007199254740991 OR p_size IS NULL OR p_size NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'INVALID_BOOKING' USING ERRCODE='P0001';
  END IF;
  WITH filtered AS MATERIALIZED (
    SELECT id,starts_at,item FROM public.booking_history_rows(v_owner,statement_timestamp())
    WHERE (p_status IS NULL OR status=p_status) AND (p_room IS NULL OR room_id=p_room)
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
REVOKE ALL ON FUNCTION public.employee_booking_history(jsonb,text,text,date,date,bigint,integer) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.employee_history_rooms(p_actor jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_owner uuid;
  v_result jsonb;
BEGIN
  v_owner := public.room_domain_actor(p_actor,false);
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'name',r.name) ORDER BY lower(r.name),r.id),'[]'::jsonb)
  INTO v_result FROM public.rooms r WHERE EXISTS (
    SELECT 1 FROM public.bookings b WHERE b.employee_id=v_owner AND b.room_id=r.id
  );
  RETURN v_result;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.employee_history_rooms(jsonb) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.employee_booking_detail(p_actor jsonb,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_owner uuid;
  v_result jsonb;
BEGIN
  v_owner := public.room_domain_actor(p_actor,false);
  SELECT b.item || jsonb_build_object('currentRoomName',b.current_name,'events',coalesce((
    SELECT jsonb_agg(jsonb_build_object('version',e.version,'type',e.type,'actorKind',e.actor_kind,
      'occurredAt',to_char(e.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'previous',CASE WHEN e.previous_room_id IS NOT NULL THEN public.booking_snapshot(
        e.previous_room_id,e.previous_room_name,e.previous_room_location,e.previous_starts_at,e.previous_ends_at) END,
      'current',public.booking_snapshot(e.room_id,e.room_name,e.room_location,e.starts_at,e.ends_at))
      ORDER BY e.version) FROM public.booking_events e WHERE e.booking_id=b.id
  ),'[]'::jsonb)) INTO v_result FROM public.booking_history_rows(v_owner,statement_timestamp()) b WHERE b.id=p_id;
  RETURN v_result;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.employee_booking_detail(jsonb,uuid) FROM PUBLIC;
