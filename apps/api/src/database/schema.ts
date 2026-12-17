import { pgTable, text, unique, uuid } from 'drizzle-orm/pg-core'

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
