const storageKey = 'room-booking:return-path'

function safePath(value: string | null) {
  if (value) {
    try {
      const url = new URL(value, window.location.origin)
      if (url.origin === window.location.origin && ['/dashboard', '/availability', '/bookings', '/notifications', '/admin/users'].includes(url.pathname)) {
        // The administration directory may contain personal search terms.
        return url.pathname === '/admin/users' ? url.pathname : url.pathname + url.search
      }
    } catch {
      // An invalid stored path falls back to the dashboard.
    }
  }
  return '/dashboard'
}

export function rememberReturnPath(path: string) {
  try {
    window.sessionStorage.setItem(storageKey, safePath(path))
  } catch {
    // Sign-in still works when browser storage is unavailable.
  }
}

export function readReturnPath() {
  try {
    return safePath(window.sessionStorage.getItem(storageKey))
  } catch {
    return '/dashboard'
  }
}

export function clearReturnPath() {
  try {
    window.sessionStorage.removeItem(storageKey)
  } catch {
    // Nothing to clear when browser storage is unavailable.
  }
}
