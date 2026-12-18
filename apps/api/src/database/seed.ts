import { Pool } from 'pg'
import { seedDemoRooms } from './demo-rooms'

async function seedRooms() {
  const connectionString = process.env.DATABASE_URL
  if (!connectionString) throw new Error('DATABASE_URL is required to seed demo rooms.')

  const pool = new Pool({ connectionString })
  try {
    await seedDemoRooms(pool)
  } finally {
    await pool.end()
  }
}

void seedRooms().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
