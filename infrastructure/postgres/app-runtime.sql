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
GRANT SELECT (id, name, location, capacity, amenities, active, version) ON rooms TO room_booking_app;
GRANT SELECT (room_id, starts_at, ends_at, canceled_at) ON bookings TO room_booking_app;
REVOKE INSERT ON bookings FROM room_booking_app;
REVOKE INSERT (room_id, employee_id, starts_at, ends_at, title) ON bookings FROM room_booking_app;
REVOKE SELECT (id) ON bookings FROM room_booking_app;
GRANT EXECUTE ON FUNCTION public.employee_upcoming_bookings(uuid) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.create_employee_booking(jsonb, text, date, time, integer, text) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.cancel_employee_booking(jsonb, uuid) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.preview_room_deactivation(jsonb, text, integer) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.apply_room_command(jsonb, uuid, text, text, text, jsonb, text, bigint) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.employee_notifications(uuid) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.read_employee_notification(uuid, uuid) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.read_all_employee_notifications(uuid) TO room_booking_app;
GRANT UPDATE (access_blocked, setup_pending, email_reverification_pending, last_verified_sign_in_at,
  credential_email_until, email_uncertain, directory_revision) ON employees TO room_booking_app;
GRANT SELECT, INSERT ON management_operations TO room_booking_app;
GRANT UPDATE (target_id, state, phase, encrypted_payload, receipt, http_status, lease_until, updated_at) ON management_operations TO room_booking_app;
GRANT SELECT ON management_coordination TO room_booking_app;
GRANT UPDATE (active_operation) ON management_coordination TO room_booking_app;
GRANT INSERT ON management_audit TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.employee_future_booking_count(uuid) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.employee_booking_history(jsonb,text,text,date,date,bigint,integer) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.employee_history_rooms(jsonb) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.employee_booking_detail(jsonb,uuid) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.room_availability(jsonb,text,date) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.read_room_schedule(jsonb,text,date,date,uuid) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.preview_room_schedule(jsonb,text,jsonb) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.apply_room_schedule(jsonb,uuid,text,text,jsonb,text,bigint) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.reschedule_employee_booking(jsonb,uuid,text,uuid,integer,text,date,time,integer) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.admin_booking_list(jsonb,text,text,uuid,date,date,bigint,integer) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.admin_booking_detail(jsonb,uuid) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.admin_cancel_booking(jsonb,uuid,text,uuid,integer,text) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.admin_audit_list(jsonb,text,text,uuid,text,text,date,date,bigint,integer) TO room_booking_app;
GRANT UPDATE (recipient_digest, recipient_client_id) ON employees TO room_booking_app;

\getenv mail_password MAIL_DB_PASSWORD
SELECT format('CREATE ROLE room_booking_mail LOGIN PASSWORD %L', :'mail_password')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'room_booking_mail')
\gexec
DO $$
BEGIN
  IF EXISTS (
    SELECT FROM pg_roles WHERE rolname = 'room_booking_mail' AND (
      NOT rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
      OR oid IN (SELECT member FROM pg_auth_members)
    )
  ) THEN
    RAISE EXCEPTION 'The room_booking_mail role must be a dedicated, unprivileged login';
  END IF;
END
$$;
GRANT CONNECT ON DATABASE room_booking TO room_booking_mail;
GRANT USAGE ON SCHEMA public TO room_booking_mail;
GRANT EXECUTE ON FUNCTION public.claim_booking_email() TO room_booking_mail;
GRANT EXECUTE ON FUNCTION public.authorize_booking_email(uuid,uuid,text,text) TO room_booking_mail;
GRANT EXECUTE ON FUNCTION public.finish_booking_email(uuid,uuid,text) TO room_booking_mail;
GRANT EXECUTE ON FUNCTION public.employee_notification_preferences(jsonb) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.save_notification_preferences(jsonb,integer,boolean,boolean,boolean,boolean,integer) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.report_access(jsonb) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.read_room_utilization(jsonb,text[],date,date) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.preview_booking_series(jsonb,text,date,date,time,integer,text) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.purge_series_previews() TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.confirm_booking_series(jsonb,uuid,uuid,date[]) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.employee_upcoming_with_series(uuid) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.employee_series_detail(jsonb,uuid) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.preview_series_cancellation(jsonb,uuid) TO room_booking_app;
GRANT EXECUTE ON FUNCTION public.cancel_booking_series(jsonb,uuid,uuid,uuid) TO room_booking_app;
