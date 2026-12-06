import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useId, useRef, useState, type KeyboardEvent } from 'react'

/** Local calendar date as YYYY-MM-DD (no time zone shift). */
function dateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function parseKey(key: string) {
  const [year, month, day] = key.split('-').map(Number)
  return new Date(year, month - 1, day)
}

function monthOf(key: string) {
  const date = parseKey(key)
  return { year: date.getFullYear(), month: date.getMonth() }
}

const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

/**
 * Month view of the daily logs. Logged days are tinted; picking a logged day
 * opens it, picking an empty past day starts a log for that date. Days after
 * today cannot be picked. Arrow keys move between days, Page Up/Down between
 * months.
 */
export function LogCalendar({
  loggedDates,
  selectedDate,
  today,
  onSelect,
}: {
  loggedDates: Set<string>
  selectedDate: string
  today: string
  onSelect: (date: string) => void
}) {
  const titleId = useId()
  const gridRef = useRef<HTMLTableElement>(null)
  const [view, setView] = useState(() => ({ ...monthOf(selectedDate), followed: selectedDate }))
  // Follow the selected day when it changes from outside (for example a log
  // picked from the list), without fighting the user's own month paging.
  const [focusKey, setFocusKey] = useState(selectedDate)
  let current = view
  if (view.followed !== selectedDate) {
    current = { ...monthOf(selectedDate), followed: selectedDate }
    setView(current)
    setFocusKey(selectedDate)
  }

  const first = new Date(current.year, current.month, 1)
  const daysInMonth = new Date(current.year, current.month + 1, 0).getDate()
  const leadingBlanks = (first.getDay() + 6) % 7 // weeks start on Monday
  const cells: (string | null)[] = [
    ...Array.from({ length: leadingBlanks }, () => null),
    ...Array.from({ length: daysInMonth }, (_, index) => dateKey(new Date(current.year, current.month, index + 1))),
  ]
  while (cells.length % 7) cells.push(null)
  const weeks = Array.from({ length: cells.length / 7 }, (_, index) => cells.slice(index * 7, index * 7 + 7))

  const todayMonth = monthOf(today)
  const atLatestMonth = current.year > todayMonth.year || (current.year === todayMonth.year && current.month >= todayMonth.month)
  const loggedThisMonth = cells.filter((key) => key && loggedDates.has(key)).length
  const monthLabel = first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
  // The one day reachable with Tab: the focused day if it is in view, else the selected day, else the 1st.
  const inView = (key: string) => cells.includes(key)
  const tabbable = inView(focusKey) ? focusKey : inView(selectedDate) ? selectedDate : (cells.find(Boolean) as string)

  function showMonth(offset: number) {
    const target = new Date(current.year, current.month + offset, 1)
    setView({ year: target.getFullYear(), month: target.getMonth(), followed: selectedDate })
  }

  function moveFocus(key: string) {
    const target = parseKey(key)
    if (key > today) return
    setFocusKey(key)
    if (target.getMonth() !== current.month || target.getFullYear() !== current.year) {
      setView({ year: target.getFullYear(), month: target.getMonth(), followed: selectedDate })
    }
    window.requestAnimationFrame(() => gridRef.current?.querySelector<HTMLButtonElement>(`[data-date="${key}"]`)?.focus())
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, key: string) {
    const date = parseKey(key)
    const shift: Record<string, () => void> = {
      ArrowLeft: () => date.setDate(date.getDate() - 1),
      ArrowRight: () => date.setDate(date.getDate() + 1),
      ArrowUp: () => date.setDate(date.getDate() - 7),
      ArrowDown: () => date.setDate(date.getDate() + 7),
      PageUp: () => date.setMonth(date.getMonth() - 1),
      PageDown: () => date.setMonth(date.getMonth() + 1),
      Home: () => date.setDate(date.getDate() - ((date.getDay() + 6) % 7)),
      End: () => date.setDate(date.getDate() + (6 - ((date.getDay() + 6) % 7))),
    }
    if (!shift[event.key]) return
    event.preventDefault()
    shift[event.key]()
    const next = dateKey(date)
    moveFocus(next > today ? today : next)
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <p aria-live="polite" className="text-sm font-semibold text-slate-950" id={titleId}>
          {monthLabel}
        </p>
        <div className="flex items-center gap-1">
          <button
            aria-label="Previous month"
            className="inline-flex size-9 items-center justify-center rounded-[8px] text-slate-600 transition hover:bg-slate-100 hover:text-slate-950 focus:outline-none focus-visible:ring-4 focus-visible:ring-indigo-100"
            onClick={() => showMonth(-1)}
            type="button"
          >
            <ChevronLeft aria-hidden="true" size={18} />
          </button>
          <button
            aria-label="Next month"
            className="inline-flex size-9 items-center justify-center rounded-[8px] text-slate-600 transition hover:bg-slate-100 hover:text-slate-950 focus:outline-none focus-visible:ring-4 focus-visible:ring-indigo-100 disabled:cursor-not-allowed disabled:text-slate-300 disabled:hover:bg-transparent"
            disabled={atLatestMonth}
            onClick={() => showMonth(1)}
            type="button"
          >
            <ChevronRight aria-hidden="true" size={18} />
          </button>
        </div>
      </div>

      <table aria-labelledby={titleId} className="mt-2 w-full table-fixed border-separate border-spacing-y-1 text-center" ref={gridRef}>
        <thead>
          <tr>
            {weekdays.map((day) => (
              <th className="pb-1 text-[11px] font-medium text-slate-500" key={day} scope="col">
                <abbr className="no-underline" title={day}>
                  {day.slice(0, 2)}
                </abbr>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week, weekIndex) => (
            <tr key={weekIndex}>
              {week.map((key, dayIndex) => {
                if (!key) return <td key={`blank-${dayIndex}`} />
                const date = parseKey(key)
                const logged = loggedDates.has(key)
                const selected = key === selectedDate
                const isToday = key === today
                const future = key > today
                const label = `${date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}${
                  isToday ? ', today' : ''
                }${logged ? ', logged' : future ? '' : ', no log'}`
                return (
                  <td key={key}>
                    <button
                      aria-current={isToday ? 'date' : undefined}
                      aria-label={label}
                      aria-pressed={selected}
                      className={`relative mx-auto flex size-9 items-center justify-center rounded-full text-sm tabular-nums transition focus:outline-none focus-visible:ring-4 focus-visible:ring-indigo-200 ${
                        selected
                          ? 'bg-slate-950 font-semibold text-white'
                          : future
                            ? 'cursor-not-allowed text-slate-300'
                            : logged
                              ? 'bg-indigo-100 font-semibold text-indigo-900 hover:bg-indigo-200'
                              : 'text-slate-700 hover:bg-slate-100'
                      } ${isToday && !selected ? 'ring-1 ring-inset ring-slate-950' : ''}`}
                      data-date={key}
                      disabled={future}
                      onClick={() => {
                        setFocusKey(key)
                        onSelect(key)
                      }}
                      onKeyDown={(event) => onKeyDown(event, key)}
                      tabIndex={key === tabbable ? 0 : -1}
                      type="button"
                    >
                      {date.getDate()}
                    </button>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>

      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-3 rounded-full bg-indigo-100" />
          Logged
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-3 rounded-full ring-1 ring-inset ring-slate-950" />
          Today
        </span>
        <span className="ml-auto tabular-nums">
          {loggedThisMonth} {loggedThisMonth === 1 ? 'day' : 'days'} logged
        </span>
      </div>
    </div>
  )
}
