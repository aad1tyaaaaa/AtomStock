import { StrictMode, useEffect, useRef, useState, type AnchorHTMLAttributes } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles/tokens.css'
import '../styles/global.css'
import { BRAND } from '../content'
import { LOGO } from '../lib/assets'
import { startBlob } from '../lib/blob'
import { api, getToken, setToken, useLoad } from './api'
import { Form } from './ui'
import { Customers, Dashboard, Inventory, Orders, Products, Purchasing, Settings } from './pages'
import styles from './Console.module.css'

// Icons: 24 px stroke paths, drawn with currentColor.
const ICONS = {
  dashboard: 'M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z',
  orders: 'M6 2h12v20l-3-2-3 2-3-2-3 2zM9 7h6M9 11h6M9 15h4',
  products: 'M21 8l-9-5-9 5 9 5 9-5zM3 8v8l9 5 9-5V8M12 13v8',
  inventory: 'M3 21V9l9-6 9 6v12M7 21v-8h10v8M7 17h10',
  purchasing: 'M1 6h13v10H1zM14 10h4l3 3v3h-7M5.5 20a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM17.5 20a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
  customers: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  settings: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
  signOut: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
}
const Icon = ({ name }: { name: keyof typeof ICONS }) => (
  <svg className={styles.icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={ICONS[name]} />
  </svg>
)

const PAGES = [
  { path: 'dashboard', label: 'Dashboard', blurb: 'Your business at a glance, and what to reorder next.', Page: Dashboard },
  { path: 'orders', label: 'Orders', blurb: 'Create, fulfil, cancel and return orders from every channel.', Page: Orders },
  { path: 'products', label: 'Products', blurb: 'Your catalog with prices, margins and stock.', Page: Products },
  { path: 'inventory', label: 'Inventory', blurb: 'Stock by warehouse, adjustments and the full ledger.', Page: Inventory },
  { path: 'purchasing', label: 'Purchasing', blurb: 'Suppliers and purchase orders, received straight into stock.', Page: Purchasing },
  { path: 'customers', label: 'Customers', blurb: 'Everyone who has ordered, with their lifetime value.', Page: Customers },
  { path: 'settings', label: 'Settings', blurb: 'Your team, their roles and connected stores.', Page: Settings },
] as const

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

const signOut = () => (setToken(null), location.assign(BASE + 'login'))
const initials = (name?: string) =>
  (name ?? '').split(/\s+/).filter((w) => /^[\p{L}\p{N}]/u.test(w)).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '·'
const cap = (s = '') => s.charAt(0).toUpperCase() + s.slice(1)

type Me = { name: string; email: string; role: string; org_name: string; plan: string }

// The account button opens a native popover: light dismiss, Escape and focus return come from the browser.
function Account({ me }: { me?: Me }) {
  const menu = useRef<HTMLDivElement>(null)
  return (
    <>
      <button
        className={styles.account}
        popoverTarget="account-menu"
        aria-label="Account menu"
        onClick={(e) => {
          // Pin the menu under the button (the popover itself lives in the top layer, positioned fixed).
          const r = e.currentTarget.getBoundingClientRect()
          menu.current?.style.setProperty('top', `${r.bottom + 8}px`)
          menu.current?.style.setProperty('right', `${document.documentElement.clientWidth - r.right}px`)
        }}
      >
        <span className={styles.avatar} aria-hidden="true">{initials(me?.name)}</span>
        <span className={styles.accountText}>
          <strong>{me?.name ?? '…'}</strong>
          <small>{me?.org_name}</small>
        </span>
      </button>
      <div ref={menu} id="account-menu" popover="auto" className={styles.menu}>
        <div className={styles.menuHead}>
          <span className={styles.avatar} aria-hidden="true">{initials(me?.name)}</span>
          <div>
            <strong>{me?.name}</strong>
            <small>{me?.email}</small>
          </div>
        </div>
        <dl className={styles.menuMeta}>
          <div><dt>Workspace</dt><dd>{me?.org_name}</dd></div>
          <div><dt>Role</dt><dd>{cap(me?.role)}</dd></div>
          <div><dt>Plan</dt><dd>{cap(me?.plan)}</dd></div>
        </dl>
        <Link className={styles.menuItem} to="settings">
          <Icon name="settings" /> Team &amp; settings
        </Link>
        <button className={styles.signOut} onClick={signOut}>
          <Icon name="signOut" /> Sign out
        </button>
      </div>
    </>
  )
}

function Shell({ path }: { path: string }) {
  const page = PAGES.find((p) => p.path === path) ?? PAGES[0]
  useEffect(() => {
    if (page.path !== path) navigate(page.path, true) // /console/, /console/login when signed in, unknown pages
  }, [page, path])
  const { data: me } = useLoad<Me>('/me')
  useEffect(() => {
    document.title = `${page.label} · ${BRAND}`
    document.getElementById('account-menu')?.hidePopover() // close it after "Team & settings"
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
              <Icon name={p.path} />
              {p.label}
            </Link>
          ))}
        </nav>
        <div className={styles.me}>
          <div className={styles.workspace}>
            <span className={styles.avatar} aria-hidden="true">{initials(me?.org_name)}</span>
            <div>
              <strong>{me?.org_name ?? '…'}</strong>
              <small>{me ? `${cap(me.plan)} plan · ${cap(me.role)}` : ''}</small>
            </div>
          </div>
          <button className={styles.signOut} onClick={signOut}>
            <Icon name="signOut" /> Sign out
          </button>
        </div>
      </aside>
      <main className={styles.main}>
        <header className={styles.topbar}>
          <div>
            <h1 className={styles.title}>{page.label}</h1>
            <p className={styles.subtitle}>{page.blurb}</p>
          </div>
          <Account me={me} />
        </header>
        <page.Page key={page.path} />
      </main>
    </div>
  )
}

// Created by `npm run seed` in backend/. The shortcut is only built into development bundles.
const DEMO = { email: 'demo@atomquest.app', password: 'atomquest-demo' }

// The animated blob behind the sign-in and sign-up card (lib/blob.ts). Without WebGL the CSS gradient shows.
function AuthBackdrop() {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => startBlob(canvas.current!), [])
  return <canvas ref={canvas} className={styles.authCanvas} aria-hidden="true" />
}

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
      <AuthBackdrop />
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
