import { sql } from 'drizzle-orm'
import { check, index, json, pgTable, text, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core'

export const employees = pgTable(
  'employees',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    oidcIssuer: text('oidc_issuer').notNull(),
    oidcSubject: text('oidc_subject').notNull(),
  },
  (table) => [
    unique('employees_oidc_identity_unique').on(table.oidcIssuer, table.oidcSubject),
  ],
)

export const rooms = pgTable('rooms', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
})

export const bookings = pgTable(
  'bookings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    roomId: text('room_id').notNull().references(() => rooms.id),
    employeeId: uuid('employee_id').notNull().references(() => employees.id),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    title: text('title'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    canceledAt: timestamp('canceled_at', { withTimezone: true }),
  },
  (table) => [
    check(
      'bookings_valid_duration',
      sql`${table.endsAt} - ${table.startsAt} IN (INTERVAL '30 minutes', INTERVAL '60 minutes', INTERVAL '90 minutes')`,
    ),
  ],
)

export const appSessions = pgTable('app_sessions', {
  sid: varchar('sid').primaryKey(),
  sess: json('sess').notNull(),
  expire: timestamp('expire', { precision: 6 }).notNull(),
}, (table) => [
  index('app_sessions_expire_idx').on(table.expire),
])

export const oidcLoginAttempts = pgTable('oidc_login_attempts', {
  state: text('state').primaryKey(),
  sessionId: text('session_id').notNull(),
  nonce: text('nonce').notNull(),
  verifier: text('verifier').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, (table) => [
  index('oidc_login_attempts_expires_at_idx').on(table.expiresAt),
])
