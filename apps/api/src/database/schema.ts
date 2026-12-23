import { sql } from 'drizzle-orm'
import { boolean, check, index, integer, json, jsonb, pgTable, text, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core'

export const employees = pgTable(
  'employees',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    oidcIssuer: text('oidc_issuer').notNull(),
    oidcSubject: text('oidc_subject').notNull(),
    accessGeneration: integer('access_generation').default(0).notNull(),
    accessBlocked: boolean('access_blocked').default(false).notNull(),
    accessChangedAt: timestamp('access_changed_at', { withTimezone: true }),
    accessRole: text('access_role'),
    lastAdminGeneration: integer('last_admin_generation'),
    setupPending: boolean('setup_pending').default(false).notNull(),
    emailReverificationPending: boolean('email_reverification_pending').default(false).notNull(),
    lastVerifiedSignInAt: timestamp('last_verified_sign_in_at', { withTimezone: true }),
    credentialEmailUntil: timestamp('credential_email_until', { withTimezone: true }),
    emailUncertain: boolean('email_uncertain').default(false).notNull(),
    directoryRevision: integer('directory_revision').default(0).notNull(),
  },
  (table) => [
    unique('employees_oidc_identity_unique').on(table.oidcIssuer, table.oidcSubject),
    check('employees_access_generation_nonnegative', sql`${table.accessGeneration} >= 0`),
    check('employees_access_role_valid', sql`${table.accessRole} IN ('employee', 'administrator')`),
    check('employees_directory_revision_nonnegative', sql`${table.directoryRevision} >= 0`),
  ],
)

export const managementOperations = pgTable('management_operations', {
  internalId: uuid('internal_id').defaultRandom().primaryKey(),
  actorId: uuid('actor_id').notNull(),
  operationId: uuid('operation_id').notNull(),
  targetId: uuid('target_id'),
  action: text('action').notNull(),
  marker: uuid('marker').defaultRandom().notNull().unique(),
  fingerprint: text('fingerprint').notNull(),
  state: text('state').default('pending').notNull(),
  phase: text('phase').default('reserved').notNull(),
  encryptedPayload: text('encrypted_payload'),
  receipt: jsonb('receipt').$type<Record<string, unknown>>(),
  httpStatus: integer('http_status'),
  reason: text('reason'),
  leaseId: uuid('lease_id').defaultRandom().notNull(),
  leaseUntil: timestamp('lease_until', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).default(sql`clock_timestamp()`).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).default(sql`clock_timestamp()`).notNull(),
}, (table) => [
  unique('management_operations_actor_key_unique').on(table.actorId, table.operationId),
  check('management_operations_state_valid', sql`${table.state} IN ('pending', 'completed', 'failed', 'needs_review')`),
])

export const managementCoordination = pgTable('management_coordination', {
  id: integer('id').primaryKey(),
  activeOperation: uuid('active_operation').references(() => managementOperations.internalId),
}, (table) => [check('management_coordination_singleton', sql`${table.id} = 1`)])

export const managementAudit = pgTable('management_audit', {
  id: uuid('id').defaultRandom().primaryKey(),
  operationId: uuid('operation_id').notNull(),
  actorId: uuid('actor_id'),
  targetId: uuid('target_id'),
  action: text('action').notNull(),
  event: text('event').notNull(),
  outcomeCode: text('outcome_code'),
  reason: text('reason'),
  details: jsonb('details').$type<Record<string, unknown>>(),
  createdAt: timestamp('created_at', { withTimezone: true }).default(sql`clock_timestamp()`).notNull(),
}, (table) => [index('management_audit_operation_idx').on(table.operationId)])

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

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    bookingId: uuid('booking_id').notNull().references(() => bookings.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).default(sql`clock_timestamp()`).notNull(),
    readAt: timestamp('read_at', { withTimezone: true }),
  },
  (table) => [
    unique('notifications_booking_event_unique').on(table.bookingId, table.eventType),
    check('notifications_valid_event', sql`${table.eventType} IN ('BOOKING_CONFIRMED', 'BOOKING_CANCELED')`),
  ],
)

export const appSessions = pgTable('app_sessions', {
  sid: varchar('sid').primaryKey(),
  sess: json('sess').notNull(),
  expire: timestamp('expire', { precision: 6 }).notNull(),
}, (table) => [
  index('app_sessions_expire_idx').on(table.expire),
  index('app_sessions_employee_idx').on(sql`(${table.sess}->>'employeeId')`),
])

export const oidcLoginAttempts = pgTable('oidc_login_attempts', {
  state: text('state').primaryKey(),
  sessionId: text('session_id').notNull(),
  nonce: text('nonce').notNull(),
  verifier: text('verifier').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }).default(sql`clock_timestamp()`).notNull(),
  stepUpSubject: text('step_up_subject'),
}, (table) => [
  index('oidc_login_attempts_expires_at_idx').on(table.expiresAt),
])
