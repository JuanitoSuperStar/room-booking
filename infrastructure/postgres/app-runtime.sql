\set ON_ERROR_STOP on
\getenv app_password APP_DB_PASSWORD

SELECT format('CREATE ROLE room_booking_app LOGIN PASSWORD %L', :'app_password')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'room_booking_app')
\gexec

DO $$
BEGIN
  IF EXISTS (
    SELECT FROM pg_roles
    WHERE rolname = 'room_booking_app' AND (
      NOT rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
      OR oid IN (SELECT member FROM pg_auth_members)
    )
  ) THEN
    RAISE EXCEPTION 'The room_booking_app role must be a dedicated, unprivileged login';
  END IF;
END
$$;

GRANT CONNECT ON DATABASE room_booking TO room_booking_app;
GRANT USAGE ON SCHEMA public TO room_booking_app;
GRANT SELECT, INSERT ON employees TO room_booking_app;
GRANT UPDATE (oidc_subject) ON employees TO room_booking_app;
GRANT UPDATE (access_generation, access_changed_at, access_role, last_admin_generation) ON employees TO room_booking_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON app_sessions, oidc_login_attempts TO room_booking_app;
GRANT SELECT (id, name) ON rooms TO room_booking_app;
GRANT SELECT (room_id, starts_at, ends_at, canceled_at) ON bookings TO room_booking_app;
GRANT INSERT (room_id, employee_id, starts_at, ends_at, title) ON bookings TO room_booking_app;
GRANT SELECT (id) ON bookings TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.employee_upcoming_bookings(uuid) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.cancel_employee_booking(uuid, uuid) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.employee_notifications(uuid) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.read_employee_notification(uuid, uuid) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.read_all_employee_notifications(uuid) TO room_booking_app;
