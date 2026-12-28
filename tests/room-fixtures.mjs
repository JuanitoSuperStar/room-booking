// Only the fixture owner may remove synthetic room history. Older upgrade
// fixtures predate the history tables.
export async function deleteFixtureRooms(db, ids) {
  if (!ids.length) return
  await db.query('DELETE FROM rooms WHERE id = ANY($1::text[])', [ids])
  const { rows: [schema] } = await db.query("SELECT to_regclass('public.room_policy_history') IS NOT NULL AS tracked")
  if (schema.tracked) {
    await db.query('DELETE FROM public.room_policy_history WHERE room_id = ANY($1::text[])', [ids])
    await db.query('DELETE FROM public.room_policy_coverage WHERE room_id = ANY($1::text[])', [ids])
  }
}
