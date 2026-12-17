import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from '../apps/api/dist/app.js'

test('serves the web build, health endpoint, and OpenAPI documentation', async () => {
  const app = await createApp(true)
  try {
    await app.listen(0, '127.0.0.1')
    const base = await app.getUrl()
    const [home, health, openApi, swagger] = await Promise.all(
      ['/', '/api/health', '/api/openapi.json', '/api/docs'].map(path => fetch(base + path)),
    )

    assert.equal(home.status, 200)
    assert.match(await home.text(), /<title>Room Booking<\/title>/)
    assert.equal(health.status, 200)
    assert.deepEqual(await health.json(), { status: 'ok' })
    assert.equal(openApi.status, 200)
    const contract = await openApi.json()
    assert.equal(contract.info.title, 'Room Booking API')
    assert.ok(contract.paths['/api/health'].get.responses['200'])
    assert.equal(swagger.status, 200)
    assert.match(await swagger.text(), /Swagger UI/)
  } finally {
    await app.close()
  }
})
