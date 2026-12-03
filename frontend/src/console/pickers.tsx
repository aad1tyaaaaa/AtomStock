// The console's own dropdown and date picker, styled like the rest of the product (Console.module.css).
// Both open a native popover (top layer, light dismiss, Escape) pinned under their button, and post their value
// through a hidden input, so <Form> reads them from FormData like any other field.
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react'
import styles from './Console.module.css'

export type Option = { value: string; label: string }

// Pin a popover under (or, near the bottom of the screen, above) its button; close it if the page scrolls.
function usePopover(button: RefObject<HTMLButtonElement | null>, pop: RefObject<HTMLDivElement | null>, onOpen?: () => void) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const el = pop.current!
    const onToggle = (e: Event) => {
      const isOpen = (e as ToggleEvent).newState === 'open'
      setOpen(isOpen)
      if (isOpen) onOpen?.()
    }
    const onScroll = (e: Event) => {
      if (!el.contains(e.target as Node)) el.hidePopover()
    }
    el.addEventListener('toggle', onToggle)
    addEventListener('scroll', onScroll, true)
    return () => {
      el.removeEventListener('toggle', onToggle)
      removeEventListener('scroll', onScroll, true)
    }
  })
  const [style, setStyle] = useState<CSSProperties>()
  const toggle = () => {
    if (!open) {
      const r = button.current!.getBoundingClientRect()
      const below = innerHeight - r.bottom
      const down = below > 320 || below > r.top
      setStyle({
        minWidth: r.width,
        left: Math.max(8, Math.min(r.left, innerWidth - Math.max(r.width, 300) - 8)), // still hidden: no width of its own yet
        ...(down ? { top: r.bottom + 6 } : { bottom: innerHeight - r.top + 6 }),
      })
    }
    pop.current!.togglePopover()
  }
  return { open, style, toggle, close: () => pop.current!.hidePopover() }
}

export function Select({ name, options, required, label }: { name: string; options: Option[]; required?: boolean; label: string }) {
  const id = useId()
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [chosen, setValue] = useState('')
  const [active, setActive] = useState(0)
  // Options often arrive after the first render (warehouses, suppliers): until one is chosen, it's the first.
  const value = options.some((o) => o.value === chosen) ? chosen : (options[0]?.value ?? '')
  const selected = options.find((o) => o.value === value)
  const { open, style, toggle, close } = usePopover(button, list, () => {
    setActive(Math.max(0, options.findIndex((o) => o.value === value)))
    list.current!.focus()
  })
  const choose = (i: number) => {
    if (!options[i]) return
    setValue(options[i].value)
    close()
    button.current!.focus()
  }
  const onListKey = (e: KeyboardEvent) => {
    const move = { ArrowDown: active + 1, ArrowUp: active - 1, Home: 0, End: options.length - 1, PageDown: active + 5, PageUp: active - 5 }[e.key]
    if (move !== undefined) {
      e.preventDefault()
      setActive(Math.max(0, Math.min(options.length - 1, move)))
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      choose(active)
    } else if (e.key === 'Tab') close()
    else if (e.key.length === 1) {
      // type-ahead: jump to the next option starting with that letter
      const start = (active + 1) % options.length
      const order = [...options.slice(start), ...options.slice(0, start)]
      const hit = order.findIndex((o) => o.label.toLowerCase().startsWith(e.key.toLowerCase()))
      if (hit >= 0) setActive((start + hit) % options.length)
    }
  }
  useEffect(() => {
    if (open) list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  return (
    <>
      <input type="hidden" name={name} value={value} />
      <button
        ref={button}
        type="button"
        className={styles.picker}
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={id}
        aria-required={required}
        disabled={!options.length}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
          e.preventDefault()
          toggle()
        }}
      >
        <span>{selected?.label ?? 'Nothing to choose yet'}</span>
        <svg className={styles.chevron} viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      <div
        ref={list}
        id={id}
        popover="auto"
        role="listbox"
        aria-label={label}
        tabIndex={-1}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        className={`${styles.popover} ${styles.listbox}`}
        style={style}
        onKeyDown={onListKey}
        onClick={(e) => e.preventDefault()} // inside the field's <label>: don't let the click re-open via the label
      >
        {options.map((o, i) => (
          <div
            key={o.value}
            id={`${id}-${i}`}
            data-index={i}
            role="option"
            aria-selected={o.value === value}
            className={i === active ? styles.optionActive : undefined}
            onMouseEnter={() => setActive(i)}
            onClick={() => choose(i)}
          >
            {o.label}
            {o.value === value && <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5 10 17l9-10" /></svg>}
          </div>
        ))}
      </div>
    </>
  )
}

// Dates as the API wants them (YYYY-MM-DD), always in local time: toISOString() would shift a day east of UTC.
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const parse = (s: string) => (s ? new Date(`${s}T00:00:00`) : null)
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']

export function DatePicker({ name, label, placeholder = 'Pick a date' }: { name: string; label: string; placeholder?: string }) {
  const id = useId()
  const button = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const [value, setValue] = useState('')
  const [focus, setFocus] = useState(() => new Date())
  const [today] = useState(() => iso(new Date()))
  const { open, style, toggle, close } = usePopover(button, pop, () => {
    setFocus(parse(value) ?? new Date())
    requestAnimationFrame(() => grid.current?.focus())
  })
  // A form reset (after a successful save) clears the date too.
  useEffect(() => {
    const form = button.current?.form
    const onReset = () => setValue('')
    form?.addEventListener('reset', onReset)
    return () => form?.removeEventListener('reset', onReset)
  }, [])

  const first = new Date(focus.getFullYear(), focus.getMonth(), 1)
  const start = addDays(first, -((first.getDay() + 6) % 7)) // weeks start on Monday
  const days = Array.from({ length: 42 }, (_, i) => addDays(start, i))
  const pick = (d: Date) => {
    setValue(iso(d))
    close()
    button.current!.focus()
  }
  const onGridKey = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key]
    if (step) {
      e.preventDefault()
      return setFocus(addDays(focus, step))
    }
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault()
      return setFocus(new Date(focus.getFullYear(), focus.getMonth() + (e.key === 'PageUp' ? -1 : 1), focus.getDate()))
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      pick(focus)
    }
  }
  const shown = parse(value)

  return (
    <>
      <input type="hidden" name={name} value={value} />
      <button ref={button} type="button" className={styles.picker} aria-label={label} aria-haspopup="dialog" aria-expanded={open} aria-controls={id} onClick={toggle}>
        <span className={shown ? undefined : styles.placeholder}>
          {shown ? shown.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : placeholder}
        </span>
        <svg className={styles.chevron} viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" /></svg>
      </button>
      <div ref={pop} id={id} popover="auto" role="dialog" aria-label={label} className={`${styles.popover} ${styles.calendar}`} style={style} onClick={(e) => e.preventDefault()}>
        <div className={styles.calHead}>
          <button type="button" aria-label="Previous month" onClick={() => setFocus(new Date(focus.getFullYear(), focus.getMonth() - 1, 1))}>‹</button>
          <strong aria-live="polite">{focus.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</strong>
          <button type="button" aria-label="Next month" onClick={() => setFocus(new Date(focus.getFullYear(), focus.getMonth() + 1, 1))}>›</button>
        </div>
        <div ref={grid} className={styles.calGrid} role="grid" tabIndex={0} aria-activedescendant={`${id}-${iso(focus)}`} onKeyDown={onGridKey}>
          {WEEKDAYS.map((d) => <span key={d} className={styles.calWeekday} aria-hidden="true">{d}</span>)}
          {days.map((d) => {
            const key = iso(d)
            const classes = [d.getMonth() !== focus.getMonth() && styles.calOutside, key === today && styles.calToday,
              key === value && styles.calSelected, key === iso(focus) && styles.calFocus].filter(Boolean).join(' ')
            return (
              <button
                key={key}
                id={`${id}-${key}`}
                type="button"
                tabIndex={-1}
                role="gridcell"
                aria-selected={key === value}
                aria-label={d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
                className={classes || undefined}
                onClick={() => pick(d)}
              >
                {d.getDate()}
              </button>
            )
          })}
        </div>
        <div className={styles.calFoot}>
          <button type="button" onClick={() => (setValue(''), close())}>Clear</button>
          <button type="button" onClick={() => pick(parse(today)!)}>Today</button>
        </div>
      </div>
    </>
  )
}
