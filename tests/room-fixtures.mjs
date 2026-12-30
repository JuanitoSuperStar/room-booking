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

export async function deleteFixtureSeries(db, seriesId) {
  await db.query('DELETE FROM series_cancel_previews WHERE series_id=$1', [seriesId])
  await db.query('DELETE FROM series_cancellation_events WHERE cancellation_id IN (SELECT id FROM series_cancellations WHERE series_id=$1)', [seriesId])
  await db.query('DELETE FROM series_cancellations WHERE series_id=$1', [seriesId])
  await db.query('DELETE FROM series_confirmation_events WHERE series_id=$1', [seriesId])
  await db.query('DELETE FROM series_confirmations WHERE series_id=$1', [seriesId])
  await db.query('DELETE FROM series_occurrences WHERE series_id=$1', [seriesId])
  await db.query('DELETE FROM booking_series WHERE id=$1', [seriesId])
}
