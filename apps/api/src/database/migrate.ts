import { resolve } from 'node:path'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { Pool } from 'pg'

async function migrateDatabase() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 })
  try {
    await migrate(drizzle(pool), { migrationsFolder: resolve(__dirname, '../../migrations') })
  } finally {
    await pool.end()
  }
}

void migrateDatabase().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
