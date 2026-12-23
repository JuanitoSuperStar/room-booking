const keycloak = 'http://keycloak:8080'
const authority = `localhost:${process.env.KEYCLOAK_PORT ?? 8080}`
const app = `http://localhost:${process.env.APP_PORT ?? 3000}`
const vite = 'http://localhost:5173'
const realm = '/admin/realms/room-booking'
const clientId = 'room-booking-app'

const directoryEnabled = (process.env.KEYCLOAK_DIRECTORY_ENABLED ?? 'true') === 'true'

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
    serviceAccountsEnabled: false,
    directAccessGrantsEnabled: false,
    implicitFlowEnabled: false,
    attributes: { ...current.attributes, 'pkce.code.challenge.method': 'S256', 'post.logout.redirect.uris': `${app}/##${vite}/` },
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

const json = async (path) => (await request(path, { headers })).json()
const write = (path, method, body) => request(path, { method, headers, body: JSON.stringify(body) })
const encoded = encodeURIComponent
const readerId = 'room-booking-session-reader'
const readerSecret = process.env.KEYCLOAK_SESSION_READER_SECRET
if (!readerSecret) throw new Error('KEYCLOAK_SESSION_READER_SECRET is required.')

async function findClient(name) {
  return (await json(`${realm}/clients?clientId=${encoded(name)}`)).find((entry) => entry.clientId === name)
}

async function configureRoles() {
  const path = `${clientPath}/roles`
  for (const name of ['employee', 'administrator']) {
    const role = (await json(path)).find((entry) => entry.name === name)
    if (!role) await write(path, 'POST', { name })
    else if (role.composite || role.clientRole !== true) throw new Error(`Conflicting Room Booking client role: ${name}.`)
  }
  return json(path)
}

async function configureProfile() {
  const path = `${realm}/users/profile`
  const profile = await json(path)
  for (const name of ['username', 'email']) {
    const attribute = profile.attributes.find((entry) => entry.name === name)
    if (!attribute) throw new Error(`Missing default user profile attribute: ${name}.`)
    attribute.permissions = { ...attribute.permissions, edit: ['admin'] }
  }
  const marker = 'roomBookingBootstrap'
  const existing = profile.attributes.find((entry) => entry.name === marker)
  const attribute = {
    name: marker,
    displayName: 'Room Booking bootstrap marker',
    permissions: { view: ['admin'], edit: ['admin'] },
    multivalued: false,
  }
  if (existing) Object.assign(existing, attribute)
  else profile.attributes.push(attribute)
  const operationMarker = {
    name: 'roomBookingOperation', displayName: 'Room Booking operation marker',
    permissions: { view: ['admin'], edit: ['admin'] }, multivalued: false,
  }
  const existingOperationMarker = profile.attributes.find((entry) => entry.name === operationMarker.name)
  if (existingOperationMarker) Object.assign(existingOperationMarker, operationMarker)
  else profile.attributes.push(operationMarker)
  await write(path, 'PUT', { ...profile, unmanagedAttributePolicy: null })
}

async function configureReader() {
  const configuration = {
    clientId: readerId,
    enabled: true,
    protocol: 'openid-connect',
    publicClient: false,
    clientAuthenticatorType: 'client-secret',
    secret: readerSecret,
    serviceAccountsEnabled: true,
    standardFlowEnabled: false,
    implicitFlowEnabled: false,
    directAccessGrantsEnabled: false,
    fullScopeAllowed: false,
    attributes: { 'access.token.lifespan': '60' },
  }
  let reader = await findClient(readerId)
  if (reader) {
    if (!reader.serviceAccountsEnabled || reader.publicClient || reader.standardFlowEnabled ||
      reader.directAccessGrantsEnabled || reader.implicitFlowEnabled || reader.fullScopeAllowed) {
      throw new Error('Existing session reader client is incompatible.')
    }
    await write(`${realm}/clients/${reader.id}`, 'PUT', {
      ...await json(`${realm}/clients/${reader.id}`), ...configuration,
    })
  } else {
    await write(`${realm}/clients`, 'POST', configuration)
    reader = await findClient(readerId)
  }
  if (!reader) throw new Error('Session reader client was not created.')
  const readerPath = `${realm}/clients/${reader.id}`
  const scopes = await json(`${realm}/client-scopes`)
  const adminScope = scopes.find(({ name }) => name === 'kc-admin-api')
  if (!adminScope) throw new Error('The Keycloak Admin API audience scope is missing.')
  const defaults = await json(`${readerPath}/default-client-scopes`)
  if (!defaults.some(({ id }) => id === adminScope.id)) {
    await request(`${readerPath}/default-client-scopes/${adminScope.id}`, { method: 'PUT', headers })
  }
  const serviceAccount = await json(`${readerPath}/service-account-user`)
  const management = await findClient('realm-management')
  if (!management) throw new Error('Keycloak realm-management client is missing.')
  const managementMappings = await json(`${realm}/users/${serviceAccount.id}/role-mappings/clients/${management.id}/composite`)
  if (managementMappings.length) throw new Error('Session reader has unexpected realm-management roles.')
  return serviceAccount
}

async function configureWriter() {
  const id = 'room-booking-directory-writer'
  const roleName = 'directory-access'
  let writer = await findClient(id)
  if (!directoryEnabled) {
    if (writer) await write(`${realm}/clients/${writer.id}`, 'PUT', { enabled: false })
    return
  }
  const secret = process.env.KEYCLOAK_DIRECTORY_WRITER_SECRET
  if (!secret) throw new Error('KEYCLOAK_DIRECTORY_WRITER_SECRET is required.')
  const appCredential = await json(`${clientPath}/client-secret`)
  if (typeof appCredential.value !== 'string' || !appCredential.value ||
    [readerSecret, process.env.KEYCLOAK_CLIENT_SECRET, appCredential.value].includes(secret)) {
    throw new Error('The directory writer requires a separate client secret.')
  }
  const configuration = {
    clientId: id, enabled: false, protocol: 'openid-connect', publicClient: false,
    clientAuthenticatorType: 'client-secret', secret, serviceAccountsEnabled: true,
    standardFlowEnabled: false, implicitFlowEnabled: false, directAccessGrantsEnabled: false,
    fullScopeAllowed: false, bearerOnly: false, authorizationServicesEnabled: false,
    redirectUris: [], webOrigins: [],
    attributes: {
      'access.token.lifespan': '60', 'oauth2.device.authorization.grant.enabled': 'false',
      'oidc.ciba.grant.enabled': 'false', 'standard.token.exchange.enabled': 'false',
    },
  }
  if (writer) {
    const existing = await json(`${realm}/clients/${writer.id}`)
    if (existing.protocol !== 'openid-connect' || existing.publicClient || !existing.serviceAccountsEnabled ||
      existing.standardFlowEnabled || existing.directAccessGrantsEnabled || existing.implicitFlowEnabled ||
      existing.fullScopeAllowed || existing.authorizationServicesEnabled) {
      throw new Error('Existing directory writer client is incompatible.')
    }
    await write(`${realm}/clients/${writer.id}`, 'PUT', { ...existing, ...configuration })
  } else {
    await write(`${realm}/clients`, 'POST', configuration)
    writer = await findClient(id)
  }
  if (!writer) throw new Error('Directory writer client was not created.')
  const path = `${realm}/clients/${writer.id}`
  const serviceAccount = await json(`${path}/service-account-user`)
  const management = await findClient('realm-management')
  if (!management) throw new Error('Keycloak realm-management client is missing.')
  for (const client of [management, current]) {
    const roles = await json(`${realm}/users/${serviceAccount.id}/role-mappings/clients/${client.id}/composite`)
    const scopeRoles = await json(`${path}/scope-mappings/clients/${client.id}/composite`)
    if (roles.length || scopeRoles.length) throw new Error('Directory writer has unexpected management or application roles.')
  }

  // Only the built-in subject mapper and the two dedicated mappers are needed.
  // In particular, the writer receives no kc-admin-api audience scope.
  for (const kind of ['default-client-scopes', 'optional-client-scopes']) {
    for (const scope of await json(`${path}/${kind}`)) {
      if (kind === 'default-client-scopes' && scope.name === 'basic') continue
      await request(`${path}/${kind}/${scope.id}`, { method: 'DELETE', headers })
    }
  }
  const basic = (await json(`${realm}/client-scopes`)).find(scope => scope.name === 'basic')
  if (!basic) throw new Error('Keycloak basic client scope is missing.')
  if (!(await json(`${path}/default-client-scopes`)).some(scope => scope.id === basic.id)) {
    await request(`${path}/default-client-scopes/${basic.id}`, { method: 'PUT', headers })
  }

  let roles = await json(`${path}/roles`)
  if (roles.some(role => role.name !== roleName || role.composite || !role.clientRole)) {
    throw new Error('Directory writer contains an unexpected client role.')
  }
  if (!roles.length) {
    await write(`${path}/roles`, 'POST', { name: roleName })
    roles = await json(`${path}/roles`)
  }
  const role = roles.find(role => role.name === roleName)
  if (!role) throw new Error('Directory access role is missing.')
  for (const mapping of [
    `${realm}/users/${serviceAccount.id}/role-mappings/clients/${writer.id}`,
    `${path}/scope-mappings/clients/${writer.id}`,
  ]) {
    const assigned = await json(mapping)
    if (assigned.some(entry => entry.id !== role.id)) throw new Error('Unexpected directory access role mapping.')
    if (!assigned.some(entry => entry.id === role.id)) await write(mapping, 'POST', [role])
  }

  const mappers = [
    { name: 'Room Booking directory audience', protocol: 'openid-connect', protocolMapper: 'oidc-audience-mapper', config: {
      'included.client.audience': id, 'access.token.claim': 'true', 'id.token.claim': 'false',
    } },
    { name: 'Room Booking directory access role', protocol: 'openid-connect', protocolMapper: 'oidc-usermodel-client-role-mapper', config: {
      'usermodel.clientRoleMapping.clientId': id, 'claim.name': `resource_access.${id}.roles`,
      'jsonType.label': 'String', multivalued: 'true', 'access.token.claim': 'true', 'id.token.claim': 'false',
      'userinfo.token.claim': 'false',
    } },
  ]
  const models = `${path}/protocol-mappers/models`
  const existingMappers = await json(models)
  if (existingMappers.some(entry => !mappers.some(mapper => mapper.name === entry.name))) {
    throw new Error('Directory writer contains an unexpected protocol mapper.')
  }
  for (const mapper of mappers) {
    const existing = existingMappers.find(entry => entry.name === mapper.name)
    await write(existing ? `${models}/${existing.id}` : models, existing ? 'PUT' : 'POST', { ...existing, ...mapper })
  }

  await write(path, 'PUT', { enabled: true })
  try {
    const response = await request('/realms/room-booking/protocol/openid-connect/token', {
      method: 'POST', body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret }),
    })
    const { access_token: accessToken } = await response.json()
    const auth = { Authorization: `Bearer ${accessToken}` }
    await request('/realms/room-booking/room-booking-directory/users?first=0&max=1', { headers: auth })
    const directAdmin = await fetch(`${keycloak}${realm}/users?max=1`, {
      headers: { Host: authority, ...auth }, redirect: 'error', signal: AbortSignal.timeout(10_000),
    })
    if (![401, 403].includes(directAdmin.status)) throw new Error('Directory writer has unexpected Admin API access.')
  } catch (error) {
    await write(path, 'PUT', { enabled: false })
    throw error
  }
}

async function configurePermissions(reader) {
  await write(realm, 'PUT', { adminPermissionsEnabled: true })
  const client = await findClient('admin-permissions')
  if (!client) throw new Error('Fine-grained admin permissions client was not created.')
  const path = `${realm}/clients/${client.id}/authz/resource-server`
  async function reconcile(collection, representation) {
    const entries = await json(`${path}/${collection}?name=${encoded(representation.name)}`)
    const existing = entries.find(({ name }) => name === representation.name)
    await write(existing ? `${path}/${collection}/${existing.id}` : `${path}/${collection}`,
      existing ? 'PUT' : 'POST', existing ? { ...representation, id: existing.id } : representation)
  }
  const policy = 'room-booking-session-reader-policy'
  await reconcile('policy/user', { name: policy, logic: 'POSITIVE', users: [reader.id] })
  // The dedicated Room Booking realm contains the office directory. By-ID reads
  // must remain possible after the application's role has been removed.
  await reconcile('permission/scope', {
    name: 'room-booking-read-session-users',
    resourceType: 'Users', scopes: ['view'], policies: [policy],
  })
  await reconcile('permission/scope', {
    name: 'room-booking-read-application-client',
    resourceType: 'Clients', resources: [current.id], scopes: ['view'], policies: [policy],
  })
}

async function configureStepUp() {
  const path = `${realm}/authentication`
  const alias = 'room-booking-browser-step-up'
  const flows = () => json(`${path}/flows`)
  let flow = (await flows()).find((entry) => entry.alias === alias)
  if (!flow) {
    await write(`${path}/flows`, 'POST', { alias, providerId: 'basic-flow', topLevel: true, builtIn: false })
    flow = (await flows()).find((entry) => entry.alias === alias)
  }
  if (!flow || flow.builtIn || !flow.topLevel) throw new Error('Invalid Room Booking browser flow.')
  const executionPath = (parent) => `${path}/flows/${encoded(parent)}/executions`
  async function ensureExecution(parent, match, create, requirement) {
    const list = async () => (await json(executionPath(parent))).filter((item) => item.level === 0)
    let execution = (await list()).find(match)
    if (!execution) {
      await write(`${executionPath(parent)}/${create.kind}`, 'POST', create.body)
      execution = (await list()).find(match)
    }
    if (!execution) throw new Error(`Missing authentication execution in ${parent}.`)
    if (execution.requirement !== requirement) {
      await write(executionPath(parent), 'PUT', { ...execution, requirement })
    }
    return execution
  }
  const addExecution = (parent, provider, requirement) => ensureExecution(parent,
    (item) => item.providerId === provider,
    { kind: 'execution', body: { provider } }, requirement)
  const addFlow = (parent, child, requirement) => ensureExecution(parent,
    (item) => item.authenticationFlow && item.displayName === child,
    { kind: 'flow', body: { alias: child, type: 'basic-flow', provider: 'basic-flow', description: child } },
    requirement)
  const forms = alias + '-forms'
  await addExecution(alias, 'auth-cookie', 'ALTERNATIVE')
  await addFlow(alias, forms, 'ALTERNATIVE')
  for (const [level, authenticator] of [[1, 'auth-username-password-form'], [2, 'auth-otp-form']]) {
    const child = alias + '-level-' + level
    await addFlow(forms, child, 'CONDITIONAL')
    const condition = await addExecution(child, 'conditional-level-of-authentication', 'REQUIRED')
    const configuration = { alias: child, config: { 'loa-condition-level': String(level), 'loa-max-age': '0' } }
    if (condition.authenticationConfig) {
      await write(`${path}/config/${condition.authenticationConfig}`, 'PUT', configuration)
    } else {
      await write(`${path}/executions/${condition.id}/config`, 'POST', configuration)
    }
    await addExecution(child, authenticator, 'REQUIRED')
    const childExecutions = (await json(executionPath(child))).filter((entry) => entry.level === 0)
    if (childExecutions.length !== 2 || childExecutions[0].providerId !== 'conditional-level-of-authentication' ||
      childExecutions[1].providerId !== authenticator) throw new Error(`Unexpected authentication flow: ${child}`)
  }
  const parents = [[alias, ['auth-cookie', forms]], [forms, [alias + '-level-1', alias + '-level-2']]]
  for (const [parent, expected] of parents) {
    const actual = (await json(executionPath(parent))).filter((entry) => entry.level === 0)
      .map((entry) => entry.providerId ?? entry.displayName)
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`Unexpected authentication flow: ${parent}`)
  }
  const application = await json(clientPath)
  await write(clientPath, 'PUT', {
    ...application,
    authenticationFlowBindingOverrides: { ...application.authenticationFlowBindingOverrides, browser: flow.id },
  })
}

async function configureDevelopmentAdministrator(roles) {
  if (process.env.KEYCLOAK_DEV_ADMIN_ENABLED !== 'true') return
  const username = 'office-admin'
  const attribute = 'roomBookingBootstrap'
  const bindingKey = 'roomBookingOfficeAdminId'
  const marker = 'office-admin-v1'
  const representation = await json(realm)
  const bound = representation.attributes?.[bindingKey]
  const matches = await json(`${realm}/users?username=${username}&exact=true`)
  if (matches.length > 1) throw new Error('Office administrator username collision.')
  let account = matches[0]
  if (account) {
    if (account.attributes?.[attribute]?.[0] !== marker || (bound && account.id !== bound)) {
      throw new Error('Office administrator username collision. Recover the expected identity manually.')
    }
    // Already bound: operator changes to enabled status, password and roles are preserved.
    if (bound) return
    const assigned = await json(`${realm}/users/${account.id}/role-mappings/clients/${current.id}`)
    if (!['employee', 'administrator'].every((name) => assigned.some((role) => role.name === name))) {
      throw new Error('Incomplete office administrator provisioning. Verify the bootstrap account manually before binding.')
    }
  } else {
    if (bound) throw new Error('The previously bound office administrator is missing. Recover the identity manually.')
    const password = process.env.KEYCLOAK_OFFICE_ADMIN_PASSWORD
    if (!password) throw new Error('KEYCLOAK_OFFICE_ADMIN_PASSWORD is required for initial local admin creation.')
    const response = await write(`${realm}/users`, 'POST', {
      username, firstName: 'Office', lastName: 'Administrator', email: 'office-admin@example.test',
      enabled: true, emailVerified: true, attributes: { [attribute]: [marker] },
      credentials: [{ type: 'password', value: password, temporary: false }],
    })
    const createdId = new URL(response.headers.get('location')).pathname.split('/').at(-1)
    account = await json(`${realm}/users/${createdId}`)
    await write(`${realm}/users/${account.id}/role-mappings/clients/${current.id}`, 'POST',
      roles.filter(({ name }) => ['employee', 'administrator'].includes(name)))
  }
  const latest = await json(realm)
  await write(realm, 'PUT', { attributes: { ...latest.attributes, [bindingKey]: account.id } })
}

const roles = await configureRoles()
await configureProfile()
const reader = await configureReader()
await configurePermissions(reader)
const realmSettings = { duplicateEmailsAllowed: false, resetPasswordAllowed: false }
if (process.env.KEYCLOAK_DEV_MAILPIT_ENABLED === 'true') {
  realmSettings.smtpServer = { host: 'mailpit', port: '1025', from: 'room-booking@example.test', ssl: 'false', starttls: 'false', auth: 'false' }
}
await write(realm, 'PUT', realmSettings)
await configureStepUp()
await configureDevelopmentAdministrator(roles)
await configureWriter()
