export function normalizeEmail(address: unknown) {
  if (typeof address !== 'string' || address.length > 254) return undefined
  const parts = address.split('@')
  if (parts.length !== 2) return undefined
  const [local, domain] = parts
  if (local.length > 64 || !/^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+$/i.test(local) ||
      local.startsWith('.') || local.endsWith('.') || local.includes('..') ||
      !domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) ||
      !domain.includes('.')) return undefined
  return address.toLowerCase()
}
