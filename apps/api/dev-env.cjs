const env = process.env

env.PORT ??= env.APP_PORT
env.PGHOST ??= '127.0.0.1'
env.PGPORT ??= env.POSTGRES_PORT
env.PGDATABASE ??= 'room_booking'
env.PGUSER ??= 'room_booking_app'
env.PGPASSWORD ??= env.APP_DB_PASSWORD
env.KEYCLOAK_ISSUER ??= `http://localhost:${env.KEYCLOAK_PORT}/realms/room-booking`
