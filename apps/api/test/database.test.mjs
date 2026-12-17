import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import pg from 'pg'

const connectionString = process.env.DATABASE_URL
if (!connectionString) throw new Error('DATABASE_URL is required for database tests.')

const pool = new pg.Pool({ connectionString })
after(() => pool.end())

test('the demo seed leaves the three configured rooms', async () => {
  const { rows } = await pool.query('SELECT id, name FROM rooms ORDER BY id')
  assert.deepEqual(rows, [
    { id: 'room-andes', name: 'Andes' },
    { id: 'room-sajama', name: 'Sajama' },
    { id: 'room-tunari', name: 'Tunari' },
  ])
})

test('an employee identity is unique within its OIDC issuer', async () => {
  const client = await pool.connect()
  const insertEmployee = (issuer, subject) => client.query(
    'INSERT INTO employees (oidc_issuer, oidc_subject) VALUES ($1, $2) RETURNING id',
    [issuer, subject],
  )
  const issuer = 'https://identity.example.test/realms/room-booking'
  const otherIssuer = 'https://other-identity.example.test/realms/room-booking'

  try {
    await client.query('BEGIN')
    const first = await insertEmployee(issuer, 'employee-one')
    const second = await insertEmployee(issuer, 'employee-two')
    const other = await insertEmployee(otherIssuer, 'employee-one')
    assert.equal(new Set([first.rows[0].id, second.rows[0].id, other.rows[0].id]).size, 3)
    await assert.rejects(insertEmployee(issuer, 'employee-one'), {
      code: '23505',
      constraint: 'employees_oidc_identity_unique',
    })
  } finally {
    try {
      await client.query('ROLLBACK')
    } finally {
      client.release()
    }
  }
})
