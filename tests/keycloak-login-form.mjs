import assert from 'node:assert/strict'

export async function keycloakLoginAction(login, issuer) {
  assert.equal(login.status, 200, 'Keycloak must serve the sign-in form')
  const html = await login.text()
  const form = html.match(/<form\b[^>]*\bid="kc-form-login"[^>]*>/i)?.[0]
  const action = form?.match(/\baction="([^"]+)"/i)?.[1]
  assert.ok(action, 'The sign-in form must have an action')
  const actionUrl = new URL(action.replaceAll('&amp;', '&'), issuer)
  assert.equal(actionUrl.origin, new URL(issuer).origin, 'The form must submit to Keycloak')
  return actionUrl
}
