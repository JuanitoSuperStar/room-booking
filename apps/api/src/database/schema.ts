import { sql } from 'drizzle-orm'
import { boolean, check, date, primaryKey, foreignKey, index, uniqueIndex, integer, json, jsonb, pgTable, text, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core'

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
    recipientClientId: text('recipient_client_id'),
    recipientDigest: text('recipient_digest'),
    recipientRevision: integer('recipient_revision').default(0).notNull(),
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
  location: text('location'),
  capacity: integer('capacity'),
  amenities: text('amenities').array().default(sql`ARRAY[]::text[]`).notNull(),
  active: boolean('active').default(true).notNull(),
  version: integer('version').default(1).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).default(sql`clock_timestamp()`).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).default(sql`clock_timestamp()`).notNull(),
}, table => [
  check('rooms_name_valid', sql`char_length(${table.name}) BETWEEN 1 AND 80 AND btrim(${table.name}) = ${table.name} AND ${table.name} !~ '[[:cntrl:]]'`),
  check('rooms_location_valid', sql`${table.location} IS NULL OR (char_length(${table.location}) BETWEEN 1 AND 120 AND btrim(${table.location}) = ${table.location} AND ${table.location} !~ '[[:cntrl:]]')`),
  check('rooms_capacity_valid', sql`${table.capacity} BETWEEN 1 AND 1000`),
  check('rooms_amenities_valid', sql`${table.amenities} <@ ARRAY['display','whiteboard','video_conferencing','wifi','accessible']::text[] AND array_position(${table.amenities}, NULL) IS NULL AND cardinality(${table.amenities}) <= 5`),
  check('rooms_version_positive', sql`${table.version} > 0`),
])

const scheduleColumns = () => ({
  roomId: text('room_id').notNull().references(() => rooms.id, { onDelete: 'cascade' }),
  startMinute: integer('start_minute').notNull(),
  endMinute: integer('end_minute').notNull(),
})

export const roomWeeklyWindows = pgTable('room_weekly_windows', {
  ...scheduleColumns(),
  weekday: integer('weekday').notNull(),
}, table => [
  primaryKey({ columns: [table.roomId, table.weekday, table.startMinute] }),
  check('weekly_day', sql`${table.weekday} BETWEEN 1 AND 7`),
  check('weekly_grid', sql`${table.startMinute} >= 0 AND ${table.startMinute} < ${table.endMinute} AND ${table.endMinute} <= 1440 AND ${table.startMinute} % 30 = 0 AND ${table.endMinute} % 30 = 0`),
])

export const roomClosures = pgTable('room_closures', {
  ...scheduleColumns(),
  id: uuid('id').defaultRandom().primaryKey(),
  date: date('date').notNull(),
  kind: text('kind').notNull(),
  reason: text('reason').notNull(),
}, table => [
  check('closure_grid', sql`${table.startMinute} >= 0 AND ${table.startMinute} < ${table.endMinute} AND ${table.endMinute} <= 1440 AND ${table.startMinute} % 30 = 0 AND ${table.endMinute} % 30 = 0`),
  check('closure_kind', sql`${table.kind} IN ('holiday','maintenance','other')`),
  check('closure_reason', sql`char_length(${table.reason}) BETWEEN 5 AND 200 AND ${table.reason} !~ '[[:cntrl:]]'`),
  check('closure_date', sql`${table.date} BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'`),
])

export const seriesPreviews = pgTable('series_previews', {
  id: uuid('id').primaryKey().defaultRandom(),
  employeeId: uuid('employee_id').notNull().references(() => employees.id, { onDelete: 'cascade' }),
  pattern: jsonb('pattern').notNull(),
  roomVersion: integer('room_version').notNull(),
  dates: jsonb('dates').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, table => [index('series_preview_expiry').on(table.expiresAt)])

export const reportGrants = pgTable('report_grants', {
  employeeId: uuid('employee_id').primaryKey().references(() => employees.id, { onDelete: 'cascade' }),
  accessGeneration: integer('access_generation').notNull(),
})

export const roomPolicyCoverage = pgTable('room_policy_coverage', {
  roomId: text('room_id').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  origin: text('origin').notNull(),
}, table => [
  primaryKey({ columns: [table.roomId, table.startedAt] }),
  check('coverage_origin', sql`${table.origin} IN ('migration','creation','recovery')`),
  check('coverage_end', sql`${table.endedAt} IS NULL OR ${table.endedAt} > ${table.startedAt}`),
  uniqueIndex('coverage_open').on(table.roomId).where(sql`${table.endedAt} IS NULL`),
])

export const roomPolicyHistory = pgTable('room_policy_history', {
  roomId: text('room_id').notNull(),
  coverageStart: timestamp('coverage_start', { withTimezone: true }).notNull(),
  version: integer('version').notNull(),
  effectiveAt: timestamp('effective_at', { withTimezone: true }).notNull(),
  name: text('name').notNull(),
  active: boolean('active').notNull(),
  weekly: jsonb('weekly').notNull(),
  closures: jsonb('closures').notNull(),
}, table => [
  primaryKey({ columns: [table.roomId, table.coverageStart, table.version] }),
  foreignKey({ columns: [table.roomId, table.coverageStart], foreignColumns: [roomPolicyCoverage.roomId, roomPolicyCoverage.startedAt] }),
  check('policy_effective', sql`${table.effectiveAt} >= ${table.coverageStart}`),
])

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
    roomNameSnapshot: text('room_name_snapshot').notNull(),
    roomLocationSnapshot: text('room_location_snapshot'),
    version: integer('version').default(1).notNull(),
  },
  (table) => [
    check(
      'bookings_valid_duration',
      sql`${table.endsAt} - ${table.startsAt} IN (INTERVAL '30 minutes', INTERVAL '60 minutes', INTERVAL '90 minutes')`,
    ),
    unique('bookings_id_owner_unique').on(table.id, table.employeeId),
    check('bookings_version_positive', sql`${table.version} > 0`),
  ],
)

export const bookingEvents = pgTable('booking_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  bookingId: uuid('booking_id').notNull().references(() => bookings.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  type: text('type').notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  actorId: uuid('actor_id'),
  actorKind: text('actor_kind').notNull(),
  previousRoomId: text('previous_room_id'),
  previousRoomName: text('previous_room_name'),
  previousRoomLocation: text('previous_room_location'),
  previousStartsAt: timestamp('previous_starts_at', { withTimezone: true }),
  previousEndsAt: timestamp('previous_ends_at', { withTimezone: true }),
  roomId: text('room_id').notNull(),
  roomName: text('room_name').notNull(),
  roomLocation: text('room_location'),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  canceledByAdministration: boolean('canceled_by_administration').default(false).notNull(),
}, table => [
  unique('booking_events_version_unique').on(table.bookingId, table.version),
  unique('booking_events_notification_ref_unique').on(table.id, table.bookingId, table.type),
  check('booking_events_version_positive', sql`${table.version} > 0`),
  check('booking_events_type_valid', sql`${table.type} IN ('BOOKING_CONFIRMED','BOOKING_CANCELED','BOOKING_RESCHEDULED')`),
  check('booking_events_actor_valid', sql`${table.actorKind} IN ('legacy','employee','administrator')`),
])

export const expiredSeriesPreviews = pgTable('expired_series_previews', {
  id: uuid('id').primaryKey(),
  employeeId: uuid('employee_id').notNull().references(() => employees.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, table => [index('expired_series_preview_expiry').on(table.expiresAt)])

export const bookingSeries = pgTable('booking_series', {
  id: uuid('id').primaryKey().defaultRandom(),
  employeeId: uuid('employee_id').notNull().references(() => employees.id),
  pattern: jsonb('pattern').notNull(),
  roomName: text('room_name').notNull(),
  revision: integer('revision').notNull().default(1),
}, table => [unique().on(table.id, table.employeeId), check('booking_series_revision_check', sql`${table.revision}>0`)])

export const seriesOccurrences = pgTable('series_occurrences', {
  seriesId: uuid('series_id').notNull(),
  employeeId: uuid('employee_id').notNull(),
  originalStart: timestamp('original_start', { withTimezone: true }).notNull(),
  bookingId: uuid('booking_id').unique(),
}, table => [
  primaryKey({ columns: [table.seriesId, table.originalStart] }),
  foreignKey({ columns: [table.seriesId, table.employeeId], foreignColumns: [bookingSeries.id, bookingSeries.employeeId] }),
  // The handwritten migration defers this check until commit so the notification trigger sees membership.
  foreignKey({ columns: [table.bookingId, table.employeeId], foreignColumns: [bookings.id, bookings.employeeId] }),
])

export const seriesConfirmations = pgTable('series_confirmations', {
  seriesId: uuid('series_id').primaryKey().references(() => bookingSeries.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  readAt: timestamp('read_at', { withTimezone: true }),
  recipientRevision: integer('recipient_revision'),
  dates: date('dates').array().notNull(),
  occurrenceCount: integer('occurrence_count').notNull(),
  emailEventId: uuid('email_event_id').unique().references(() => bookingEvents.id),
}, table => [check('series_confirmations_occurrence_count_check',
  sql`${table.occurrenceCount} BETWEEN 1 AND 12 AND ${table.occurrenceCount}=cardinality(${table.dates})`)])

export const seriesConfirmationEvents = pgTable('series_confirmation_events', {
  seriesId: uuid('series_id').notNull().references(() => seriesConfirmations.seriesId),
  eventId: uuid('event_id').primaryKey().references(() => bookingEvents.id),
  eventVersion: integer('event_version').notNull(),
}, table => [index('series_confirmation_events_series').on(table.seriesId), check('series_confirmation_events_event_version_check', sql`${table.eventVersion}=1`)])

export const seriesCancelPreviews = pgTable('series_cancel_previews', {
  id: uuid('id').primaryKey().defaultRandom(),
  seriesId: uuid('series_id').notNull().references(() => bookingSeries.id),
  revision: integer('revision').notNull(),
  targets: jsonb('targets'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, table => [index('series_cancel_previews_expiry').on(table.expiresAt)])

export const seriesCancellations = pgTable('series_cancellations', {
  id: uuid('id').primaryKey().defaultRandom(),
  seriesId: uuid('series_id').notNull().references(() => bookingSeries.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  readAt: timestamp('read_at', { withTimezone: true }),
  emailEventId: uuid('email_event_id').unique().references(() => bookingEvents.id),
})

export const seriesCancellationEvents = pgTable('series_cancellation_events', {
  cancellationId: uuid('cancellation_id').notNull().references(() => seriesCancellations.id),
  bookingId: uuid('booking_id').primaryKey().references(() => bookings.id),
  eventVersion: integer('event_version').notNull(),
  eventId: uuid('event_id').unique().references(() => bookingEvents.id),
}, table => [index('series_cancel_events_group').on(table.cancellationId)])

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    bookingId: uuid('booking_id').notNull().references(() => bookings.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    eventId: uuid('event_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).default(sql`clock_timestamp()`).notNull(),
    readAt: timestamp('read_at', { withTimezone: true }),
  },
  (table) => [
    unique('notifications_event_unique').on(table.eventId),
    foreignKey({ name: 'notifications_event_ref_fk', columns: [table.eventId, table.bookingId, table.eventType],
      foreignColumns: [bookingEvents.id, bookingEvents.bookingId, bookingEvents.type] }).onDelete('cascade'),
    check('notifications_valid_event', sql`${table.eventType} IN ('BOOKING_CONFIRMED', 'BOOKING_CANCELED', 'BOOKING_RESCHEDULED')`),
  ],
)

export const notificationPreferences = pgTable('notification_preferences', {
  employeeId: uuid('employee_id').primaryKey().references(() => employees.id, { onDelete: 'cascade' }),
  version: integer('version').default(1).notNull(),
  confirmation: boolean('confirmation').default(true).notNull(),
  cancellation: boolean('cancellation').default(true).notNull(),
  reschedule: boolean('reschedule').default(true).notNull(),
  reminder: boolean('reminder').default(false).notNull(),
  reminderMinutes: integer('reminder_minutes').default(30).notNull(),
}, table => [
  check('notification_preferences_version_positive', sql`${table.version} > 0`),
  check('notification_preferences_lead', sql`${table.reminderMinutes} IN (15,30,60)`),
])

export const bookingReminderBindings = pgTable('booking_reminder_bindings', {
  eventId: uuid('event_id').primaryKey().references(() => bookingEvents.id, { onDelete: 'cascade' }),
  recipientRevision: integer('recipient_revision'),
})

export const bookingEmailJobs = pgTable('booking_email_jobs', {
  id: uuid('id').defaultRandom().primaryKey(),
  eventId: uuid('event_id').notNull().references(() => bookingEvents.id, { onDelete: 'cascade' }),
  employeeId: uuid('employee_id').notNull().references(() => employees.id),
  recipientRevision: integer('recipient_revision').notNull(),
  channel: text('channel').default('email').notNull(),
  state: text('state').default('pending').notNull(),
  retrySuppressed: boolean('retry_suppressed').default(false).notNull(),
  retryAfter: timestamp('retry_after', { withTimezone: true }),
  attempts: integer('attempts').default(0).notNull(),
  claimToken: uuid('claim_token'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  dueAt: timestamp('due_at', { withTimezone: true }).default(sql`clock_timestamp()`).notNull(),
}, table => [
  check('booking_email_attempt_limit', sql`${table.attempts} BETWEEN 0 AND 4`),
  check('booking_email_state', sql`${table.state} IN ('pending','claimed','sending','accepted','suppressed','failed','uncertain','expired')`),
  unique('booking_email_jobs_event_channel').on(table.eventId, table.channel),
  index('booking_email_jobs_due').on(table.state, table.dueAt),
])

export const bookingEmailAttempts = pgTable('booking_email_attempts', {
  id: uuid('id').defaultRandom().primaryKey(),
  jobId: uuid('job_id').notNull().references(() => bookingEmailJobs.id, { onDelete: 'cascade' }),
  attempt: integer('attempt').notNull(),
  state: text('state').notNull(),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).default(sql`clock_timestamp()`).notNull(),
})

export const domainCommands = pgTable('domain_commands', {
  actorId: uuid('actor_id').notNull(),
  operationId: uuid('operation_id').notNull(),
  action: text('action').notNull(),
  targetId: text('target_id'),
  fingerprint: text('fingerprint').notNull(),
  receipt: jsonb('receipt').$type<Record<string, unknown>>(),
  createdAt: timestamp('created_at', { withTimezone: true }).default(sql`clock_timestamp()`).notNull(),
}, table => [unique('domain_commands_actor_operation_unique').on(table.actorId, table.operationId)])

export const domainAudit = pgTable('domain_audit', {
  id: uuid('id').defaultRandom().primaryKey(),
  actorId: uuid('actor_id').notNull(),
  operationId: uuid('operation_id').notNull(),
  targetKind: text('target_kind').notNull(),
  targetId: text('target_id').notNull(),
  bookingOwnerId: uuid('booking_owner_id'),
  action: text('action').notNull(),
  reason: text('reason'),
  before: jsonb('before').$type<Record<string, unknown>>(),
  after: jsonb('after').$type<Record<string, unknown>>(),
  affectedCount: integer('affected_count'),
  createdAt: timestamp('created_at', { withTimezone: true }).default(sql`clock_timestamp()`).notNull(),
}, table => [
  unique('domain_audit_actor_operation_unique').on(table.actorId, table.operationId),
  index('domain_audit_created_idx').on(table.createdAt, table.id),
  check('domain_audit_target_kind_valid', sql`${table.targetKind} IN ('room','schedule','booking')`),
  check('domain_audit_affected_count_valid', sql`${table.affectedCount} >= 0`),
])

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
