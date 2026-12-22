type EmployeeRole = 'employee'
type AdministratorRole = 'administrator'
export type WorkspaceIdentity =
  | { employeeId: string; displayName: string; roles: [EmployeeRole]; permissions: [] }
  | { employeeId: string; displayName: string; roles: [EmployeeRole, AdministratorRole]; permissions: ['users:read', 'users:manage'] }

export function isAdministrator(identity: WorkspaceIdentity) {
  return identity.roles.length === 2
}

export function readWorkspaceIdentity(value: unknown): WorkspaceIdentity {
  if (typeof value !== 'object' || value === null) throw new Error('Invalid session identity')
  const { employeeId, displayName, roles, permissions } = value as Record<string, unknown>
  if (typeof employeeId !== 'string' || !employeeId.trim() || typeof displayName !== 'string' || !displayName.trim()) {
    throw new Error('Invalid session identity')
  }
  if (!Array.isArray(roles) || !Array.isArray(permissions)) throw new Error('Invalid session access')
  if (roles.length === 1 && roles[0] === 'employee' && permissions.length === 0) {
    return { employeeId, displayName, roles: ['employee'], permissions: [] }
  }
  if (roles.length === 2 && roles.includes('employee') && roles.includes('administrator') &&
      permissions.length === 2 && permissions.includes('users:read') && permissions.includes('users:manage')) {
    return { employeeId, displayName, roles: ['employee', 'administrator'], permissions: ['users:read', 'users:manage'] }
  }
  throw new Error('Invalid session access')
}

export function workspaceIdentityKey(identity: WorkspaceIdentity) {
  return JSON.stringify([identity.employeeId, identity.roles])
}
