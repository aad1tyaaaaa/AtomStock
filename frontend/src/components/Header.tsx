import type { Ref } from 'react'
import { BRAND, getApp, nav, signIn } from '../content'
import { LOGO } from '../lib/assets'
import styles from './Header.module.css'

// Fades in with the hero; inert until it's mostly visible (journey.ts).
export function Header({ ref }: { ref: Ref<HTMLElement> }) {
  return (
    <header ref={ref} className={styles.header} inert>
      <nav className={styles.nav} aria-label="Main navigation">
        {nav.map((link) => (
          <a key={link.href} href={link.href}>
            {link.label}
          </a>
        ))}
      </nav>
      <a className={styles.brand} href="#top" aria-label={`${BRAND} home`}>
        <img src={LOGO} alt="" width="45" height="45" />
      </a>
      <div className={styles.nav}>
        <a href={signIn.href}>{signIn.label}</a>
        <a href={getApp.href}>{getApp.label}</a>
      </div>
    </header>
  )
}
