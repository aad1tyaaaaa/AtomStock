import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles/tokens.css'
import '../styles/global.css'
import { BRAND } from '../content'
import { LOGO } from '../lib/assets'
import { api, getToken, setToken, useLoad } from './api'
import { Form } from './ui'
import { Customers, Dashboard, Inventory, Orders, Products, Purchasing, Settings } from './pages'
import styles from './Console.module.css'

const PAGES = [
  { path: 'dashboard', label: 'Dashboard', Page: Dashboard },
  { path: 'orders', label: 'Orders', Page: Orders },
  { path: 'products', label: 'Products', Page: Products },
  { path: 'inventory', label: 'Inventory', Page: Inventory },
  { path: 'purchasing', label: 'Purchasing', Page: Purchasing },
  { path: 'customers', label: 'Customers', Page: Customers },
  { path: 'settings', label: 'Settings', Page: Settings },
]

// Hash routing (#/orders): no router library, and the console works from any static host.
function useHashPage() {
  const read = () => location.hash.replace(/^#\/?/, '') || 'dashboard'
  const [path, setPath] = useState(read)
  useEffect(() => {
    const onHash = () => setPath(read())
    addEventListener('hashchange', onHash)
    return () => removeEventListener('hashchange', onHash)
  }, [])
  return PAGES.find((p) => p.path === path) ?? PAGES[0]
}

function Shell() {
  const page = useHashPage()
  const { data: me } = useLoad<any>('/me')
  useEffect(() => {
    document.title = `${page.label} · ${BRAND}`
  }, [page])
  return (
    <div className={styles.shell}>
      <aside className={styles.side}>
        <a className={styles.brand} href="#/dashboard">
          <img src={LOGO} alt="" width="26" height="26" />
          {BRAND}
        </a>
        <nav className={styles.nav} aria-label="Console">
          {PAGES.map((p) => (
            <a key={p.path} href={`#/${p.path}`} aria-current={p === page ? 'page' : undefined}>
              {p.label}
            </a>
          ))}
        </nav>
        <div className={styles.me}>
          {me && (
            <>
              <strong>{me.org_name}</strong>
              <span>{me.name} · {me.role}</span>
            </>
          )}
          <button className={styles.link} onClick={() => (setToken(null), location.reload())}>Sign out</button>
        </div>
      </aside>
      <main className={styles.main}>
        <h1 className={styles.title}>{page.label}</h1>
        <page.Page key={page.path} />
      </main>
    </div>
  )
}

// Created by `npm run seed` in backend/. The shortcut is only built into development bundles.
const DEMO = { email: 'demo@atomquest.app', password: 'atomquest-demo' }

function SignIn() {
  // The landing page's "Start free" links to /console/#signup.
  const [mode, setMode] = useState<'login' | 'signup'>(location.hash === '#signup' ? 'signup' : 'login')
  const [demoError, setDemoError] = useState('')
  const enter = (r: { token: string }) => (setToken(r.token), location.reload())
  return (
    <div className={styles.auth}>
      <div className={styles.authCard}>
        <img src={LOGO} alt={BRAND} width="45" height="45" />
        <h1>{mode === 'login' ? 'Welcome back.' : 'Start your workspace.'}</h1>
        <p className={styles.muted}>The AI-native ERP for e-commerce and D2C brands.</p>
        {mode === 'login' ? (
          <Form
            key="login"
            submit="Sign in"
            fields={[
              { name: 'email', label: 'Email', type: 'email', required: true },
              { name: 'password', label: 'Password', type: 'password', required: true },
            ]}
            onSubmit={(v) => api('/auth/login', v).then(enter)}
          />
        ) : (
          <Form
            key="signup"
            submit="Create workspace"
            fields={[
              { name: 'org_name', label: 'Brand name', required: true },
              { name: 'name', label: 'Your name', required: true },
              { name: 'email', label: 'Work email', type: 'email', required: true },
              { name: 'password', label: 'Password', type: 'password', required: true, hint: '8+ characters' },
            ]}
            onSubmit={(v) => api('/auth/signup', v).then(enter)}
          />
        )}
        <button className={styles.link} onClick={() => setMode(mode === 'login' ? 'signup' : 'login')}>
          {mode === 'login' ? 'New here? Create a workspace' : 'Have an account? Sign in'}
        </button>
        {import.meta.env.DEV && mode === 'login' && (
          <>
            <button className={styles.link} onClick={() => api('/auth/login', DEMO).then(enter, () => setDemoError('No demo workspace yet: run npm run seed in backend/'))}>
              Use the demo workspace
            </button>
            {demoError && <p className={styles.muted} role="alert">{demoError}</p>}
          </>
        )}
        <a className={styles.muted} href="/">← Back to {BRAND}</a>
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<StrictMode>{getToken() ? <Shell /> : <SignIn />}</StrictMode>)
