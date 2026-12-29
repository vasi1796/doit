import { TaskLoadingIndicator } from '../components/common/TaskLoadingScreen'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useCalendarDay } from '../hooks/useCalendarDay'
import { useTasks } from '../hooks/useTasks'
import { useLayoutContext } from '../hooks/useLayoutContext'
import { InlineMarkdown } from '../components/common/InlineMarkdown'
import { EmptyState } from '../components/common/EmptyState'
import { PriorityFlag } from '../components/common/PriorityDot'
import { PRIORITY_COLORS } from '../constants'
import { formatDisplayTime, toDateStr } from '../utils/date'
import type { Task } from '../api/types'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const fullDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long' })

function getCalendarDays(year: number, month: number): { date: string; inMonth: boolean }[] {
  const first = new Date(year, month, 1)
  const last = new Date(year, month + 1, 0)
  const days: { date: string; inMonth: boolean }[] = []

  // Fill leading days from previous month
  for (let i = 0; i < first.getDay(); i++) {
    const d = new Date(year, month, -first.getDay() + i + 1)
    days.push({ date: toDateStr(d), inMonth: false })
  }

  // Days in current month
  for (let d = 1; d <= last.getDate(); d++) {
    days.push({ date: toDateStr(new Date(year, month, d)), inMonth: true })
  }

  // Fill trailing days to complete the grid (always 6 rows = 42 cells)
  while (days.length < 42) {
    const d = new Date(year, month + 1, days.length - (first.getDay() + last.getDate()) + 1)
    days.push({ date: toDateStr(d), inMonth: false })
  }

  return days
}

interface CalendarEntry {
  task: Task
  isPhantom: boolean
}

function buildEntriesByDate(tasks: Task[], rangeStart: string, rangeEnd: string): Record<string, CalendarEntry[]> {
  const map: Record<string, CalendarEntry[]> = {}

  const addEntry = (dateStr: string, entry: CalendarEntry) => {
    if (!map[dateStr]) map[dateStr] = []
    map[dateStr].push(entry)
  }

  for (const task of tasks) {
    // Add the actual task on its due date
    if (task.due_date) {
      addEntry(task.due_date, { task, isPhantom: false })
    }

    // Expand recurring tasks into phantom future entries
    if (!task.recurrence_rule || !task.due_date) continue

    const limit = new Date(rangeEnd + 'T00:00:00')
    const cursor = new Date(task.due_date + 'T00:00:00')
    advanceCursor(cursor, task.recurrence_rule)

    let safety = 0
    while (cursor <= limit && safety < 60) {
      const dateStr = toDateStr(cursor)
      if (dateStr >= rangeStart && dateStr <= rangeEnd) {
        addEntry(dateStr, { task, isPhantom: true })
      }
      advanceCursor(cursor, task.recurrence_rule)
      safety++
    }
  }

  return map
}

function advanceCursor(cursor: Date, rule: string) {
  switch (rule) {
    case 'daily': cursor.setDate(cursor.getDate() + 1); break
    case 'weekly': cursor.setDate(cursor.getDate() + 7); break
    case 'monthly': {
      // Match NextDueDate. Keep the adjusted day on subsequent repeats.
      const last = new Date(cursor.getFullYear(), cursor.getMonth() + 2, 0).getDate()
      cursor.setMonth(cursor.getMonth() + 1, Math.min(cursor.getDate(), last))
      break
    }
    case 'yearly': cursor.setFullYear(cursor.getFullYear() + 1); break
  }
}

function CalendarTask({ entry, onSelect }: { entry: CalendarEntry; onSelect: (id: string) => void }) {
  const dotColor = PRIORITY_COLORS[entry.task.priority]

  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onSelect(entry.task.id) }}
      aria-label={entry.task.title}
      className={`w-full text-left text-[11px] leading-tight px-1 py-0.5 rounded-[4px] hover:bg-bg-secondary truncate flex items-center gap-1 min-h-11 ${
        entry.isPhantom ? 'text-text-secondary italic' : 'text-text-primary'
      }`}
    >
      {dotColor && (
        <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: dotColor }} />
      )}
      {entry.isPhantom && (
        <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-text-tertiary">
          <path d="M17 1l4 4-4 4" /><path d="M3 11V9a4 4 0 0 1 4-4h14" />
          <path d="M7 23l-4-4 4-4" /><path d="M21 13v2a4 4 0 0 1-4 4H3" />
        </svg>
      )}
      <InlineMarkdown text={entry.task.title} className="truncate" />
    </button>
  )
}

function dayLabel(date: string) {
  return fullDate.format(new Date(date + 'T12:00:00'))
}

function DayView({ date, entries }: { date: string; entries: CalendarEntry[] }) {
  const { selectTask } = useLayoutContext()
  const back = useRef<HTMLAnchorElement>(null)
  useLayoutEffect(() => {
    back.current?.focus()
  }, [date])

  return (
    <section aria-label="Day calendar" className="px-6 pt-4 pb-24">
      <Link ref={back} to="/calendar" className="inline-flex items-center gap-1 min-h-11 text-sm font-medium text-accent">
        <span aria-hidden="true" className="text-xl">‹</span> Back to month
      </Link>
      <h1 className="text-[28px] font-semibold tracking-tight text-text-primary">
        <time dateTime={date}>{dayLabel(date)}</time>
      </h1>
      {entries.length === 0 ? (
        <EmptyState message="No tasks scheduled. Use + to add one." />
      ) : (
        <ul className="mt-4 divide-y divide-separator">
          {entries.map(({ task, isPhantom }) => (
            <li key={task.id}>
              <button
                type="button"
                onClick={() => selectTask(task.id)}
                className="w-full min-h-11 flex items-center gap-3 py-3 text-left text-text-primary hover:bg-bg-secondary"
              >
                <span className="w-4 shrink-0"><PriorityFlag priority={task.priority} size={14} /></span>
                <span className="flex-1 min-w-0 break-words">
                  <InlineMarkdown text={task.title} />
                  {isPhantom && <span className="block text-xs text-text-secondary">Repeat preview · opens original task</span>}
                </span>
                {task.due_time && <span className="shrink-0 text-sm tabular-nums text-text-secondary">{formatDisplayTime(task.due_time)}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export function CalendarPage() {
  const { tasks, loading } = useTasks({ completed: false })
  const { selectTask, today } = useLayoutContext()

  const day = useCalendarDay()
  const now = new Date()
  const initial = day ? new Date(day + 'T12:00:00') : now
  const [year, setYear] = useState(initial.getFullYear())
  const [month, setMonth] = useState(initial.getMonth())

  // Both the in-app link and browser Back return to the date that was open.
  const lastDay = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (loading) return
    if (!day && lastDay.current) document.getElementById(`calendar-${lastDay.current}`)?.focus()
    lastDay.current = day
  }, [day, loading])

  const days = useMemo(() => getCalendarDays(year, month), [year, month])

  const entriesByDate = useMemo(() => {
    const rangeStart = day ?? days[0].date
    const rangeEnd = day ?? days[days.length - 1].date
    return buildEntriesByDate(tasks, rangeStart, rangeEnd)
  }, [tasks, days, day])

  if (day) {
    return loading ? <TaskLoadingIndicator /> : <DayView date={day} entries={entriesByDate[day] ?? []} />
  }

  const goToPrev = () => {
    if (month === 0) { setYear(year - 1); setMonth(11) }
    else setMonth(month - 1)
  }
  const goToNext = () => {
    if (month === 11) { setYear(year + 1); setMonth(0) }
    else setMonth(month + 1)
  }
  const goToToday = () => {
    setYear(now.getFullYear())
    setMonth(now.getMonth())
  }

  const monthLabel = new Date(year, month).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })

  return (
    <div className="flex flex-col h-full overflow-x-hidden">
      <div className="px-6 pt-6 pb-2">
        <div className="flex items-center justify-between">
          <h1 className="text-[28px] font-semibold text-text-primary tracking-tight">Calendar</h1>
          <button
            type="button"
            onClick={goToToday}
            className="text-[13px] text-accent font-semibold px-3 min-h-[44px] min-w-[44px] rounded-[10px] hover:bg-accent-light transition-colors"
          >
            Today
          </button>
        </div>
        <div className="flex items-center justify-center mt-1">
          <button
            type="button"
            onClick={goToPrev}
            aria-label="Previous month"
            className="w-[44px] h-[44px] flex items-center justify-center text-text-secondary hover:text-text-primary rounded-[10px] hover:bg-bg-secondary transition-colors"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M15 18l-6-6 6-6" />
            </svg>
          </button>
          <span className="text-[15px] font-semibold text-text-primary min-w-[140px] text-center">{monthLabel}</span>
          <button
            type="button"
            onClick={goToNext}
            aria-label="Next month"
            className="w-[44px] h-[44px] flex items-center justify-center text-text-secondary hover:text-text-primary rounded-[10px] hover:bg-bg-secondary transition-colors"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 18l6-6-6-6" />
            </svg>
          </button>
        </div>
      </div>

      {loading ? (
        <TaskLoadingIndicator />
      ) : (
        <div className="flex-1 overflow-y-auto overflow-x-hidden px-2 md:px-4 pb-24"
          role="region" aria-label="Month calendar"
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- keyboard scrolling even on empty months
          tabIndex={0}>
          {/* Weekday headers */}
          <div className="grid grid-cols-7 mb-1">
            {WEEKDAYS.map((d) => (
              <div key={d} className="text-center text-[11px] font-semibold text-text-tertiary uppercase tracking-wider py-1">{d}</div>
            ))}
          </div>

          {/* Calendar grid */}
          <div className="grid grid-cols-7 border-t border-l border-separator rounded-[10px] overflow-hidden">
            {days.map((day) => {
              const dayTasks = entriesByDate[day.date] || []
              const isToday = day.date === today
              const dayNum = parseInt(day.date.split('-')[2], 10)

              return (
                <div
                  key={day.date}
                  data-date={day.date}
                  className={`border-r border-b border-separator min-h-[80px] md:min-h-[100px] px-0.5 py-1 ${
                    day.inMonth ? 'bg-bg-elevated' : 'bg-bg-secondary'
                  }`}
                >
                  <Link
                    id={`calendar-${day.date}`}
                    to={`?day=${day.date}`}
                    aria-label={dayLabel(day.date)}
                    aria-current={isToday ? 'date' : undefined}
                    className={`flex justify-end min-h-11 min-w-11 rounded-md hover:bg-accent-light ${dayTasks.length ? 'items-center' : 'h-full pt-2.5'}`}
                  >
                    <span className={`text-[12px] w-6 h-6 flex items-center justify-center rounded-full font-medium ${
                      isToday
                        ? 'bg-accent text-bg font-semibold'
                        : day.inMonth
                          ? 'text-text-primary'
                          : 'text-text-quaternary'
                    }`}>
                      {dayNum}
                    </span>
                  </Link>
                  <div className="space-y-0.5">
                    {dayTasks.slice(0, 3).map((entry, i) => (
                      <CalendarTask key={`${entry.task.id}-${entry.isPhantom ? 'p' : 'r'}-${i}`} entry={entry} onSelect={selectTask} />
                    ))}
                    {dayTasks.length > 3 && (
                      <Link
                        to={`?day=${day.date}`}
                        aria-label={`+${dayTasks.length - 3} more on ${dayLabel(day.date)}`}
                        className="flex items-center min-h-11 min-w-11 text-[11px] font-medium text-accent rounded-md hover:bg-accent-light"
                      >
                        +{dayTasks.length - 3} more
                      </Link>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
