CREATE FUNCTION public.employee_upcoming_with_series(p_employee_id uuid)
RETURNS TABLE(id uuid,room_id text,room_name text,starts_at timestamptz,ends_at timestamptz,title text,series_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT b.*,m.series_id FROM public.employee_upcoming_bookings(p_employee_id) b
  LEFT JOIN public.series_occurrences m ON m.booking_id=b.id AND m.employee_id=p_employee_id
  ORDER BY b.starts_at,b.id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.employee_upcoming_with_series(uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.booking_history_rows(p_owner uuid,p_now timestamptz)
RETURNS TABLE(id uuid,starts_at timestamptz,room_id text,current_name text,status text,item jsonb)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT b.id,b.starts_at,b.room_id,r.name,state.status,
    public.booking_snapshot(b.room_id,b.room_name_snapshot,b.room_location_snapshot,b.starts_at,b.ends_at) ||
    CASE WHEN m.series_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('seriesId',m.series_id) END ||
    jsonb_build_object('id',b.id,'roomActive',r.active,'title',b.title,'status',state.status,'version',b.version,
      'canceledAt',to_char(b.canceled_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'allowedActions',CASE WHEN state.status='upcoming' THEN '["cancel","reschedule"]'::jsonb ELSE '[]'::jsonb END)
  FROM public.bookings b JOIN public.rooms r ON r.id=b.room_id
  LEFT JOIN public.series_occurrences m ON m.booking_id=b.id AND m.employee_id=p_owner
  CROSS JOIN LATERAL (SELECT CASE WHEN b.canceled_at IS NOT NULL THEN 'canceled'
    WHEN p_now<b.starts_at THEN 'upcoming' WHEN p_now<b.ends_at THEN 'in_progress' ELSE 'completed' END AS status) state
  WHERE b.employee_id=p_owner
$$;
