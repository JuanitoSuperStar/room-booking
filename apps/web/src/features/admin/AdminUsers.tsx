import { ShieldCheck, ShieldX } from 'lucide-react'
import { Link } from 'react-router-dom'

export function AdminUsers({ allowed }: { allowed: boolean }) {
  return (
    <main>
      <section className="hero" aria-labelledby="admin-title">
        <div className="hero-content">
          <h1 id="admin-title">{allowed ? <>Users <em>&amp; roles</em></> : 'Access denied'}</h1>
          {allowed && <p>Manage your team's accounts and access.</p>}
        </div>
      </section>
      <div className="dashboard-body">
        <section className="admin-access-panel" aria-labelledby="admin-access-title">
          <span className="room-icon">{allowed ? <ShieldCheck aria-hidden="true" /> : <ShieldX aria-hidden="true" />}</span>
          <h2 id="admin-access-title">{allowed ? 'Administrator access' : 'Administration is restricted'}</h2>
          <p>{allowed ? 'Your administrator access is active. The user directory will be available when user management is implemented.' : 'You need administrator access to manage user accounts.'}</p>
          <Link className="quiet action-link" to="/dashboard">Return to workspace</Link>
        </section>
      </div>
    </main>
  )
}
