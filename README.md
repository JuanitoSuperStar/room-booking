# Room Booking

Room Booking is a full-stack application for meeting rooms in a small office. The V1 design covers availability, reservations, and cancellation by the employee who booked the room.

## Quick start

With Docker and Docker Compose installed, run:

```sh
docker compose up --build
```

- [Web app](http://localhost:3000)
- [Swagger UI](http://localhost:3000/api/docs)
- [OpenAPI JSON](http://localhost:3000/api/openapi.json)
- [Keycloak demo account console](http://localhost:8080/realms/room-booking/account/)

Compose starts the application, PostgreSQL, and Keycloak. Copy `.env.example` to `.env` to override ports or local credentials. Run `docker compose down` to stop the services.

### Local Keycloak

Keycloak uses its own database and role within the Compose PostgreSQL service. The bootstrap service can run again on an existing volume and keeps application records. Start just PostgreSQL and Keycloak with `docker compose up --wait keycloak`.
Custom PostgreSQL roles that connect to the application database need an explicit `CONNECT` grant on `room_booking`.

The `room-booking` realm includes `employee-one` and `employee-two`. Try them in the Keycloak account console using the corresponding passwords from `.env.example` or your local `.env`. The Compose image runs in development mode with loopback-only HTTP.

Choose the application port and credentials before the first start. The existing database role password and realm configuration are retained on subsequent starts. On an initialized volume, update the password in PostgreSQL or the account, client secret, or callback URL in Keycloak before changing the corresponding local setting.

## Development

Use Node.js 22.12 or later and npm. Start PostgreSQL by itself to work with live reload:

```sh
docker compose up -d db
npm ci
npm run dev
```

Vite runs the web app at [localhost:5173](http://localhost:5173) and forwards API requests to NestJS on port 3000.

## Database migrations

With the default Compose settings, start PostgreSQL with `docker compose up -d --wait db`. Set `DATABASE_URL` to the application database and run the commands from the repo root.

```powershell
$env:DATABASE_URL = 'postgresql://room_booking:room_booking_dev@127.0.0.1:5432/room_booking'
npm run db:migrate
npm run db:seed
```

In Bash, set the same variable with `export DATABASE_URL='postgresql://room_booking:room_booking_dev@127.0.0.1:5432/room_booking'`. Adjust the URL if you changed the Compose database port or password.

Drizzle migration files live in `apps/api/migrations`. After editing the schema, generate and review the SQL with `npm run db:generate -- --name add_bookings`, replacing `add_bookings` with the name of your change. In PowerShell, use `npm.cmd run db:generate -- --name add_bookings` to forward the migration name. The demo seed can run repeatedly and preserves existing rooms.

## Architecture

| Path | Responsibility |
| --- | --- |
| `apps/api` | NestJS REST API, HTTP adapters, and OpenAPI configuration |
| `apps/web` | React, TypeScript, and Vite |
| `infrastructure` | Local Keycloak realm and PostgreSQL provisioning |
| `docs` | Acceptance criteria and API contracts |

The backend design is a modular monolith. The booking module uses ports and adapters so booking rules can be tested separately from HTTP and PostgreSQL. The frontend groups UI, interaction state, and API calls by feature.

## Testing

```sh
npm test
```

The foundation test builds both workspaces and checks the served web page, health endpoint, Swagger UI, and OpenAPI document. CI also builds and starts the Compose services.

To check the migration and seed locally, set `DATABASE_URL` to a fresh test database with the migrations and seed applied, then run `npm run test:db`. CI performs these checks with PostgreSQL 17.

With the Compose stack running and npm dependencies installed, run `node --env-file-if-exists=.env tests/keycloak-smoke.mjs` to check realm discovery, sign-in for both demo employees, and Keycloak database isolation. CI runs the check against a fresh volume and against an existing application volume with a booking.

## Project documentation

- [Continue work from another chat or computer](docs/PROJECT_STATUS.md)
- [V1 acceptance criteria](docs/v1-acceptance-criteria.md)
- [Create booking contract](docs/api/create-booking.md)
