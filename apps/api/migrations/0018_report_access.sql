-- A grant belongs to one access generation. Reconciliation, blocking or a
-- role change cannot silently transfer the permission to a later generation.
CREATE TABLE public.report_grants (
  employee_id uuid PRIMARY KEY REFERENCES public.employees(id) ON DELETE CASCADE,
  access_generation integer NOT NULL
);
--> statement-breakpoint
REVOKE ALL ON public.report_grants FROM PUBLIC;
--> statement-breakpoint
-- Owner only. Supply an explicitly verified generation to prevent granting
-- access to a different session generation after an operator's review.
CREATE PROCEDURE public.set_report_access(p_employee uuid, p_generation integer, p_enabled boolean)
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF p_enabled IS NULL OR p_generation IS NULL THEN
    RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE='P0001';
  END IF;
  PERFORM 1 FROM public.employees
  WHERE id=p_employee AND access_generation=p_generation
    AND (NOT p_enabled OR (access_role='administrator' AND NOT access_blocked))
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_REPORT_GRANT' USING ERRCODE='P0001'; END IF;
  IF p_enabled THEN
    INSERT INTO public.report_grants(employee_id,access_generation) VALUES(p_employee,p_generation)
    ON CONFLICT (employee_id) DO UPDATE SET access_generation=EXCLUDED.access_generation;
  ELSE
    DELETE FROM public.report_grants WHERE employee_id=p_employee;
  END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON PROCEDURE public.set_report_access(uuid,integer,boolean) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.report_access(p_actor jsonb)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  v_employee uuid;
BEGIN
  v_employee := public.room_domain_actor(p_actor,true);
  PERFORM 1 FROM public.report_grants
  WHERE employee_id=v_employee AND access_generation=(p_actor->>'generation')::integer
  FOR SHARE;
  RETURN FOUND;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.report_access(jsonb) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.read_room_utilization(p_actor jsonb,p_rooms text[],p_from date,p_to date)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $$
DECLARE
  v_capture jsonb;
  v_metadata jsonb;
BEGIN
  IF NOT public.report_access(p_actor) THEN
    RAISE EXCEPTION 'REPORT_REQUIRED' USING ERRCODE='P0001';
  END IF;
  v_capture := public.capture_report_input(p_rooms,p_from,p_to);
  -- The room locks and, for all-room reads, catalog guard still protect this
  -- metadata even if the requested dates precede the room's first policy.
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',r.id,'name',r.name,'createdAt',(
    SELECT min(c.started_at) FROM public.room_policy_coverage c
    WHERE c.room_id=r.id AND c.origin='creation'
  )) ORDER BY r.id),'[]'::jsonb) INTO v_metadata
  FROM public.rooms r WHERE r.id IN (SELECT jsonb_array_elements_text(v_capture->'rooms'));
  IF NOT public.report_access(p_actor) THEN
    RAISE EXCEPTION 'REPORT_REQUIRED' USING ERRCODE='P0001';
  END IF;
  RETURN jsonb_build_object('capture',v_capture,'metadata',v_metadata);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.read_room_utilization(jsonb,text[],date,date) FROM PUBLIC;
