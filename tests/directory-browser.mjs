import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { keycloakLoginAction } from './keycloak-login-form.mjs'

const origin = `http://localhost:${process.env.APP_PORT ?? 3000}`
const keycloak = `http://localhost:${process.env.KEYCLOAK_PORT ?? 8080}`
const issuer = `${keycloak}/realms/room-booking`
const cookieName = 'room_booking.sid'
const adminAccess = `${origin}/api/admin/access`

function request(url, options = {}) {
  return fetch(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(15_000) })
}

function browser() {
  const cookies = new Map()
  return {
    cookie(name) {
      return cookies.get(origin)?.get(name)
    },
    async visit(url, options = {}) {
      const { origin: targetOrigin } = new URL(url)
      const jar = cookies.get(targetOrigin) ?? new Map()
      cookies.set(targetOrigin, jar)
      const headers = new Headers(options.headers)
      if (jar.size) headers.set('cookie', [...jar].map(([name, value]) => `${name}=${value}`).join('; '))
      const response = await request(url, { ...options, headers })
      for (const cookie of response.headers.getSetCookie()) {
        const [entry] = cookie.split(';', 1)
        const separator = entry.indexOf('=')
        const name = entry.slice(0, separator)
        const value = entry.slice(separator + 1)
        if (value) jar.set(name, value)
        else jar.delete(name)
      }
      return response
    },
  }
}

function redirect(response, base) {
  assert.ok([302, 303].includes(response.status), `Expected redirect, received ${response.status}`)
  const location = response.headers.get('location')
  assert.ok(location)
  return new URL(location, base)
}

function me(client) {
  return client.visit(`${origin}/api/auth/me`)
}

async function startLogin(client) {
  const start = await client.visit(`${origin}/api/auth/login`, {
    method: 'POST', headers: { Origin: origin },
  })
  assert.equal(start.status, 303)
  assert.match(start.headers.get('set-cookie') ?? '', /HttpOnly.*SameSite=Lax/i)
  const url = redirect(start, origin)
  assert.equal(url.origin, keycloak)
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(url.searchParams.get('max_age'), '0')
  assert.ok(url.searchParams.get('state'))
  assert.ok(url.searchParams.get('nonce'))
  const login = await client.visit(url)
  return keycloakLoginAction(login, issuer)
}

async function submit(client, action, username, password) {
  return client.visit(action, {
    method: 'POST',
    headers: { Origin: keycloak },
    body: new URLSearchParams({ username, password }),
  })
}

async function signIn(client, username, password) {
  const action = await startLogin(client)
  const before = client.cookie(cookieName)
  const callback = redirect(await submit(client, action, username, password), keycloak)
  assert.equal(callback.origin + callback.pathname, `${origin}/api/auth/callback`)
  assert.equal((await request(callback)).status, 400, 'A callback needs its original session')
  const signedIn = await client.visit(callback)
  if (signedIn.status !== 302) {
    assert.fail(`Expected sign-in redirect for ${username}, received ${signedIn.status}: ${await signedIn.text()}`)
  }
  assert.equal(redirect(signedIn, origin).href, origin + '/')
  assert.notEqual(client.cookie(cookieName), before, 'Sign-in rotates the session cookie')
  assert.equal((await client.visit(callback)).status, 400, 'A callback can only be used once')
  const { employeeId } = await assertProfile(client, false)
  return employeeId
}

async function assertProfile(client, administrator, displayName) {
  const response = await me(client)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const profile = await response.json()
  assert.match(profile.employeeId, /^[a-f\d-]{36}$/i)
  assert.equal(typeof profile.displayName, 'string')
  assert.ok(profile.displayName.trim())
  if (displayName) assert.equal(profile.displayName, displayName)
  assert.deepEqual(profile.roles, administrator ? ['employee', 'administrator'] : ['employee'])
  assert.deepEqual(profile.permissions, administrator ? ['users:read', 'users:manage', 'rooms:read', 'rooms:manage', 'schedules:read', 'schedules:manage', 'bookings:read', 'bookings:cancel', 'audit:read'] : [])
  return profile
}

// A browser begins with the ordinary employee flow. Only after the app has
// confirmed the administrator role does it ask Keycloak for essential ACR 2.
async function signInAdministrator(client, username, password, label) {
  const action = await startLogin(client)
  const before = client.cookie(cookieName)
  const initialCallback = redirect(await submit(client, action, username, password), keycloak)
  assert.equal(initialCallback.origin + initialCallback.pathname, `${origin}/api/auth/callback`)
  const stepUp = await client.visit(initialCallback)
  assert.equal(stepUp.status, 303)
  const stepUpUrl = redirect(stepUp, origin)
  assert.equal(stepUpUrl.origin, keycloak)
  assert.equal(stepUpUrl.searchParams.get('max_age'), '0')
  assert.deepEqual(JSON.parse(stepUpUrl.searchParams.get('claims')), {
    id_token: { acr: { essential: true, values: ['2'] } },
  })
  assert.equal((await me(client)).status, 401, 'Password alone cannot create an administrator session')
  assert.equal((await client.visit(adminAccess)).status, 401)

  const login = await keycloakLoginAction(await client.visit(stepUpUrl), issuer)
  let enrollment = await submit(client, login, username, password)
  // Keycloak may redirect to the required-action URL before presenting the form.
  for (let i = 0; i < 4 && [302, 303].includes(enrollment.status); i++) {
    const next = redirect(enrollment, keycloak)
    assert.equal(next.origin, keycloak, 'Administrator verification must remain with Keycloak')
    enrollment = await client.visit(next)
  }
  assert.equal(enrollment.status, 200)
  const html = await enrollment.text()
  const form = html.match(/<form\b[^>]*\bid="kc-totp-settings-form"[^>]*>/i)?.[0]
  const target = form?.match(/\baction="([^"]+)"/i)?.[1]
  const secretInput = html.match(/<input\b[^>]*\bname="totpSecret"[^>]*>/i)?.[0]
  const secret = secretInput?.match(/\bvalue="([^"]+)"/i)?.[1]
  assert.ok(target && secret, 'Keycloak must present the OTP enrollment form')
  const otpAction = new URL(target.replaceAll('&amp;', '&'), keycloak)
  assert.equal(otpAction.origin, keycloak)
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)))
  const hash = createHmac('sha1', Buffer.from(secret, 'ascii')).update(counter).digest()
  const offset = hash.at(-1) & 15
  const totp = ((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, '0')
  let completion = await client.visit(otpAction, {
    method: 'POST', headers: { Origin: keycloak },
    body: new URLSearchParams({ totp, totpSecret: secret, userLabel: label }),
  })
  let callback = redirect(completion, keycloak)
  for (let i = 0; i < 4 && callback.origin === keycloak; i++) {
    completion = await client.visit(callback)
    callback = redirect(completion, keycloak)
  }
  assert.equal(callback.origin + callback.pathname, `${origin}/api/auth/callback`)
  assert.equal((await request(callback)).status, 400)
  const signedIn = await client.visit(callback)
  assert.equal(signedIn.status, 302, 'Keycloak OTP must complete administrator authentication')
  assert.equal(redirect(signedIn, origin).href, origin + '/')
  assert.notEqual(client.cookie(cookieName), before)
  assert.equal((await client.visit(callback)).status, 400)
  return assertProfile(client, true)
}

export { request, browser, redirect, signIn, signInAdministrator, startLogin, submit, assertProfile, me, origin, keycloak, issuer, cookieName }
