import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { rooms } from './schema'

const demoRooms = [
  { id: 'room-andes', name: 'Andes' },
  { id: 'room-sajama', name: 'Sajama' },
  { id: 'room-tunari', name: 'Tunari' },
]

async function seedRooms() {
  const connectionString = process.env.DATABASE_URL
  if (!connectionString) throw new Error('DATABASE_URL is required to seed demo rooms.')

  const pool = new Pool({ connectionString })
  try {
    await drizzle(pool).insert(rooms).values(demoRooms).onConflictDoNothing({ target: rooms.id })
  } finally {
    await pool.end()
  }
}

void seedRooms().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
