\set ON_ERROR_STOP on
\getenv keycloak_password KEYCLOAK_DB_PASSWORD

SELECT format('CREATE ROLE keycloak LOGIN PASSWORD %L', :'keycloak_password')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'keycloak')
\gexec

DO $$
BEGIN
  IF EXISTS (
    SELECT FROM pg_roles
    WHERE rolname = 'keycloak' AND (
      NOT rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
      OR oid IN (SELECT member FROM pg_auth_members)
    )
  ) THEN
    RAISE EXCEPTION 'The keycloak role must be a dedicated, unprivileged login';
  END IF;

  IF EXISTS (
    SELECT FROM pg_database WHERE datname = 'keycloak' AND datdba <> 'keycloak'::regrole
  ) THEN
    RAISE EXCEPTION 'The keycloak role must own the keycloak database';
  END IF;
END
$$;

SELECT 'CREATE DATABASE keycloak OWNER keycloak'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'keycloak')
\gexec

REVOKE CONNECT ON DATABASE keycloak FROM PUBLIC;
REVOKE CONNECT ON DATABASE room_booking FROM PUBLIC, keycloak;
