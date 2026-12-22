export type AppRole = 'employee' | 'administrator'
export type AccessRole = AppRole

export function applicationRoles(value: unknown): AppRole[] | undefined {
  if (!Array.isArray(value) || !value.includes('employee') ||
      value.some(role => role !== 'employee' && role !== 'administrator') ||
      new Set(value).size !== value.length) return
  return value.includes('administrator') ? ['employee', 'administrator'] : ['employee']
}

export function accessRole(roles: AppRole[]): AccessRole {
  return roles.includes('administrator') ? 'administrator' : 'employee'
}

export function permissions(roles: AppRole[]) {
  return roles.includes('administrator') ? ['users:read', 'users:manage'] : []
}
