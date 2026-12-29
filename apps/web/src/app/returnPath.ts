const storageKey = 'room-booking:return-path'

function safePath(value: string | null) {
  if (value) {
    try {
      const url = new URL(value, window.location.origin)
      if (url.origin === window.location.origin) {
        // The administration directory may contain personal search terms.
        if (/^\/admin\/users\/*$/i.test(url.pathname)) return '/admin/users'
        if (/^\/admin\/rooms\/*$/i.test(url.pathname)) return '/admin/rooms'
        if (/^\/admin\/rooms\/[a-zA-Z0-9._-]{1,200}\/schedule$/i.test(url.pathname)) return url.pathname
        if (['/admin/bookings', '/admin/audit', '/admin/reports'].includes(url.pathname)) return url.pathname
        if (['/dashboard', '/availability', '/bookings', '/notifications'].includes(url.pathname)) return url.pathname + url.search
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
