import { StrictMode, useEffect, useState, type AnchorHTMLAttributes } from 'react'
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

// Real URLs (/console/orders) through the History API: no router library. The dev server and the host serve
// console/index.html for every /console path (vite.config.ts, public/_redirects).
const BASE = '/console/'
const readPath = () => location.pathname.replace(/^\/console\/?/, '').replace(/\/+$/, '')

function navigate(path: string, replace = false) {
  history[replace ? 'replaceState' : 'pushState'](null, '', BASE + path)
  dispatchEvent(new PopStateEvent('popstate'))
}

function usePath() {
  const [path, setPath] = useState(readPath)
  useEffect(() => {
    const onPop = () => setPath(readPath())
    addEventListener('popstate', onPop)
    return () => removeEventListener('popstate', onPop)
  }, [])
  return path
}

// An in-app link: a real href (open in new tab, copy link), but a plain click navigates without a reload.
function Link({ to, ...props }: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a
      {...props}
      href={BASE + to}
      onClick={(e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        navigate(to)
      }}
    />
  )
}

function Shell({ path }: { path: string }) {
  const page = PAGES.find((p) => p.path === path) ?? PAGES[0]
  useEffect(() => {
    if (page.path !== path) navigate(page.path, true) // /console/, /console/login when signed in, unknown pages
  }, [page, path])
  const { data: me } = useLoad<any>('/me')
  useEffect(() => {
    document.title = `${page.label} · ${BRAND}`
  }, [page])
  return (
    <div className={styles.shell}>
      <aside className={styles.side}>
        <Link className={styles.brand} to="dashboard">
          <img src={LOGO} alt="" width="26" height="26" />
          {BRAND}
        </Link>
        <nav className={styles.nav} aria-label="Console">
          {PAGES.map((p) => (
            <Link key={p.path} to={p.path} aria-current={p === page ? 'page' : undefined}>
              {p.label}
            </Link>
          ))}
        </nav>
        <div className={styles.me}>
          {me && (
            <>
              <strong>{me.org_name}</strong>
              <span>{me.name} · {me.role}</span>
            </>
          )}
          <button className={styles.link} onClick={() => (setToken(null), location.assign(BASE + 'login'))}>Sign out</button>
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

// /console/signup opens sign-up; any other path signs in and then lands on that page (dashboard for login/signup).
function SignIn({ path }: { path: string }) {
  const mode = path === 'signup' ? 'signup' : 'login'
  const [demoError, setDemoError] = useState('')
  const enter = (r: { token: string }) => {
    setToken(r.token)
    location.assign(BASE + (mode === 'signup' || path === 'login' || !path ? 'dashboard' : path))
  }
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
        <Link className={styles.link} to={mode === 'login' ? 'signup' : 'login'}>
          {mode === 'login' ? 'New here? Create a workspace' : 'Have an account? Sign in'}
        </Link>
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

function App() {
  const path = usePath()
  return getToken() ? <Shell path={path} /> : <SignIn key={path === 'signup' ? 'signup' : 'login'} path={path} />
}

// Old hash links (#/orders, #signup) still work: turn them into real paths before the first render.
if (location.hash.startsWith('#/') || location.hash === '#signup') history.replaceState(null, '', BASE + location.hash.replace(/^#\/?/, ''))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
