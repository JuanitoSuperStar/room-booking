import assert from 'node:assert/strict'

const workspaceRoutes = [
  '/dashboard',
  '/availability?room=room-andes&date=2030-01-07',
  '/bookings?booking=1f67f1fc-77ea-414f-abad-31c0820cfddb',
  '/notifications',
  '/admin/users',
  '/admin/rooms',
  '/admin/bookings',
  '/admin/reports',
  '/admin/audit',
  '/admin/rooms/room-andes/schedule',
]

export async function verifyWebSurface(base) {
  const origin = new URL(base).origin

  async function get(path) {
    const response = await fetch(new URL(path, base), { signal: AbortSignal.timeout(15_000) })
    assert.equal(response.status, 200, `${path} should return HTTP 200`)
    assert.equal(new URL(response.url).origin, origin, `${path} should be served by the application`)
    return response
  }

  const [home, health, openApi, swagger] = await Promise.all(
    ['/', '/api/health', '/api/openapi.json', '/api/docs'].map(get),
  )

  assert.match(home.headers.get('content-type') ?? '', /^text\/html\b/i)
  const homeHtml = await home.text()
  assert.match(homeHtml, /<title>Room Booking<\/title>/)

  // Use the asset referenced by the built HTML so hashed Vite filenames can change.
  const script = [...homeHtml.matchAll(/<script\b[^>]*\s+src\s*=\s*["']([^"']+)["'][^>]*>/gi)]
    .map(match => new URL(match[1], base))
    .find(url => url.origin === origin && url.pathname.endsWith('.js'))
  assert.ok(script, 'The web page must reference a same-origin JavaScript asset')
  const asset = await get(script.pathname + script.search)
  assert.match(asset.headers.get('content-type') ?? '', /^(?:text|application)\/(?:javascript|ecmascript)\b/i,
    'The referenced JavaScript asset must have a JavaScript content type')
  assert.ok((await asset.arrayBuffer()).byteLength > 0, 'The referenced JavaScript asset must not be empty')

  for (const path of workspaceRoutes) {
    const page = await get(path)
    assert.equal(await page.text(), homeHtml, `${path} should serve the web entry point`)
  }

  assert.deepEqual(await health.json(), { status: 'ok' })
  const contract = await openApi.json()
  assert.equal(contract.info.title, 'Room Booking API')
  assert.equal(contract.info.version, '2.1.0')
  assert.ok(contract.paths['/api/health'].get.responses['200'])
  assert.match(swagger.headers.get('content-type') ?? '', /^text\/html\b/i)
  assert.match(await swagger.text(), /Swagger UI/)

  return contract
}
