type EmployeeRole = 'employee'
type AdministratorRole = 'administrator'
const adminPermissions = ['users:read', 'users:manage', 'rooms:read', 'rooms:manage', 'schedules:read', 'schedules:manage', 'bookings:read', 'bookings:cancel', 'audit:read'] as const
export type WorkspaceIdentity =
  | { employeeId: string; displayName: string; roles: [EmployeeRole]; permissions: [] }
  | { employeeId: string; displayName: string; roles: [EmployeeRole, AdministratorRole]; permissions: [...typeof adminPermissions, ...([] | ['reports:read'])] }

export function isAdministrator(identity: WorkspaceIdentity) {
  return identity.roles.length === 2
}

export function canReadReports(identity: WorkspaceIdentity) {
  return identity.permissions.some(permission => permission === 'reports:read')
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
  const reports = permissions.includes('reports:read')
  if (roles.length === 2 && roles.includes('employee') && roles.includes('administrator') &&
      permissions.length === adminPermissions.length + Number(reports) && adminPermissions.every(permission => permissions.includes(permission))) {
    return { employeeId, displayName, roles: ['employee', 'administrator'], permissions: reports ? [...adminPermissions, 'reports:read'] : [...adminPermissions] }
  }
  throw new Error('Invalid session access')
}

export function workspaceIdentityKey(identity: WorkspaceIdentity) {
  return JSON.stringify([identity.employeeId, identity.roles, canReadReports(identity)])
}
