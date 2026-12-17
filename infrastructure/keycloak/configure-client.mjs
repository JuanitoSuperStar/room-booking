const keycloak = 'http://keycloak:8080'
const authority = `localhost:${process.env.KEYCLOAK_PORT ?? 8080}`
const app = `http://localhost:${process.env.APP_PORT ?? 3000}`
const vite = 'http://localhost:5173'
const realm = '/admin/realms/room-booking'
const clientId = 'room-booking-app'

async function request(path, options = {}) {
  const response = await fetch(keycloak + path, {
    ...options,
    // Keycloak verifies the admin token against the canonical request host.
    headers: { Host: authority, ...options.headers },
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) {
    throw new Error(`Keycloak ${options.method ?? 'GET'} ${path} returned HTTP ${response.status}.`)
  }
  return response
}

const auth = await request('/realms/master/protocol/openid-connect/token', {
  method: 'POST',
  body: new URLSearchParams({
    grant_type: 'password',
    client_id: 'admin-cli',
    username: process.env.KEYCLOAK_ADMIN_USERNAME,
    password: process.env.KEYCLOAK_ADMIN_PASSWORD,
  }),
})
const { access_token: token } = await auth.json()
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }

const clients = await request(`${realm}/clients?clientId=${clientId}`, { headers })
const client = (await clients.json()).find(({ clientId: id }) => id === clientId)
if (!client) throw new Error('Room Booking client is missing from the realm.')
const clientPath = `${realm}/clients/${client.id}`
const current = await (await request(clientPath, { headers })).json()
await request(clientPath, {
  method: 'PUT',
  headers,
  body: JSON.stringify({
    ...current,
    redirectUris: [`${app}/api/auth/callback`, `${vite}/api/auth/callback`],
    attributes: { ...current.attributes, 'post.logout.redirect.uris': `${app}/##${vite}/` },
  }),
})

const mapper = {
  name: 'Room Booking employee roles',
  protocol: 'openid-connect',
  protocolMapper: 'oidc-usermodel-client-role-mapper',
  config: {
    'usermodel.clientRoleMapping.clientId': clientId,
    'claim.name': 'room_booking_roles',
    'jsonType.label': 'String',
    multivalued: 'true',
    'id.token.claim': 'true',
    'access.token.claim': 'false',
    'userinfo.token.claim': 'false',
  },
}
const mapperPath = `${clientPath}/protocol-mappers/models`
const currentMappers = await (await request(mapperPath, { headers })).json()
const existing = currentMappers.find(({ name }) => name === mapper.name)
await request(existing ? `${mapperPath}/${existing.id}` : mapperPath, {
  method: existing ? 'PUT' : 'POST',
  headers,
  body: JSON.stringify({ ...existing, ...mapper }),
})
