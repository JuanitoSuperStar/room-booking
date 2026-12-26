const env = process.env

env.PORT ??= env.APP_PORT
env.PGHOST ??= '127.0.0.1'
env.PGPORT ??= env.POSTGRES_PORT
env.PGDATABASE ??= 'room_booking'
env.PGUSER ??= 'room_booking_app'
env.PGPASSWORD ??= env.APP_DB_PASSWORD
env.KEYCLOAK_ISSUER ??= `http://localhost:${env.KEYCLOAK_PORT}/realms/room-booking`

// The split workflow loads the shared development environment. Provisioning
// credentials must stay out of the application runtime, just as in Compose.
for (const name of [
  'MAIL_DB_PASSWORD', 'MAIL_DATABASE_URL', 'BOOKING_SMTP_PASSWORD', 'BOOKING_SMTP_USER',
  'POSTGRES_PASSWORD', 'KEYCLOAK_DB_PASSWORD', 'KEYCLOAK_ADMIN_USERNAME', 'KEYCLOAK_ADMIN_PASSWORD',
  'KEYCLOAK_OFFICE_ADMIN_PASSWORD', 'KEYCLOAK_EMPLOYEE_ONE_PASSWORD', 'KEYCLOAK_EMPLOYEE_TWO_PASSWORD',
]) {
  delete env[name]
}
