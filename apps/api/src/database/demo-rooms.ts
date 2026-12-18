import { drizzle } from 'drizzle-orm/node-postgres'
import type { Pool } from 'pg'
import { rooms } from './schema'

const demoRooms = [
  { id: 'room-andes', name: 'Andes' },
  { id: 'room-sajama', name: 'Sajama' },
  { id: 'room-tunari', name: 'Tunari' },
]

export async function seedDemoRooms(pool: Pool) {
  await drizzle(pool).insert(rooms).values(demoRooms).onConflictDoNothing({ target: rooms.id })
}
