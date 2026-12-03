import { useState, type FormEvent, type ReactNode } from 'react'
import { DatePicker, Select } from './pickers'
import styles from './Console.module.css'

export function Panel({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className={styles.panel}>
      <header className={styles.panelHead}>
        <h2>{title}</h2>
        {actions}
      </header>
      {children}
    </section>
  )
}

// Renders an AI answer: paragraphs, "- " bullet lists and **bold**. Built as React nodes, never as HTML.
export function Answer({ text }: { text: string }) {
  const inline = (line: string) => line.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part))
  const blocks: ReactNode[] = []
  let bullets: string[] = []
  const flush = () => {
    if (bullets.length) blocks.push(<ul key={blocks.length}>{bullets.map((b, i) => <li key={i}>{inline(b)}</li>)}</ul>)
    bullets = []
  }
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    const bullet = /^[-*•]\s+(.*)$/.exec(line)
    if (bullet) bullets.push(bullet[1])
    else {
      flush()
      if (line) blocks.push(<p key={blocks.length}>{inline(line)}</p>)
    }
  }
  flush()
  return <>{blocks}</>
}

export const Note = ({ error }: { error?: string }) => (error ? <p className={styles.error} role="alert">{error}</p> : null)

export const Kpi = ({ label, value }: { label: string; value: ReactNode }) => (
  <div className={styles.kpi}>
    <span>{label}</span>
    <strong>{value}</strong>
  </div>
)

export const Badge = ({ status }: { status: string }) => <span className={`${styles.badge} ${styles[status] ?? ''}`}>{status}</span>

export type Col<T> = { label: string; render: (row: T) => ReactNode; num?: boolean }

export function Table<T>({ rows, cols, empty = 'Nothing here yet.' }: { rows?: T[]; cols: Col<T>[]; empty?: string }) {
  if (!rows) return <p className={styles.muted}>Loading…</p>
  if (!rows.length) return <p className={styles.muted}>{empty}</p>
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c.label} className={c.num ? styles.num : undefined}>{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {cols.map((c) => (
                <td key={c.label} className={c.num ? styles.num : undefined}>{c.render(row)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export type Field = {
  name: string
  label: string
  type?: 'text' | 'email' | 'password' | 'number' | 'date' | 'select' | 'lines'
  options?: { value: string; label: string }[]
  required?: boolean
  placeholder?: string
  hint?: string
}

// A form from a field list. onSubmit gets the raw string values; throw to show an error. Clears on success.
export function Form({ fields, submit, onSubmit }: { fields: Field[]; submit: string; onSubmit: (v: Record<string, string>) => Promise<unknown> }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function handle(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    const values = Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, String(v).trim()]))
    setBusy(true)
    try {
      await onSubmit(values)
      form.reset()
      setError('')
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className={styles.form} onSubmit={handle}>
      {fields.map((f) => (
        <label key={f.name} className={f.type === 'lines' ? styles.wide : undefined}>
          <span>{f.label}</span>
          {f.type === 'select' ? (
            <Select name={f.name} label={f.label} required={f.required} options={f.options ?? []} />
          ) : f.type === 'date' ? (
            <DatePicker name={f.name} label={f.label} placeholder={f.placeholder} />
          ) : f.type === 'lines' ? (
            <textarea name={f.name} required={f.required} placeholder={f.placeholder} rows={3} />
          ) : (
            <input name={f.name} type={f.type ?? 'text'} required={f.required} placeholder={f.placeholder} step={f.type === 'number' ? 'any' : undefined} />
          )}
          {f.hint && <small>{f.hint}</small>}
        </label>
      ))}
      <div className={styles.formEnd}>
        <button className={styles.button} disabled={busy}>{busy ? 'Saving…' : submit}</button>
        <Note error={error} />
      </div>
    </form>
  )
}
