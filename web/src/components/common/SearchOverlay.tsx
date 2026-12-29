import { useState, useEffect, useRef, useMemo } from 'react'
import { useTasks } from '../../hooks/useTasks'
import { InlineMarkdown } from './InlineMarkdown'
import { PriorityFlag } from './PriorityDot'
import { formatDueDate } from '../../utils/date'
import { searchTasks } from '../../utils/search'
import { COLORS, PRIORITY_COLORS } from '../../constants'
import type { Task } from '../../api/types'

const PAGE_SIZE = 20
const FILTERS = ['All', 'Active', 'Completed'] as const
type Filter = typeof FILTERS[number]

interface SearchOverlayProps {
  onClose: () => void
  onSelectTask: (id: string) => void
}

export function SearchOverlay({ onClose, onSelectTask }: SearchOverlayProps) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('All')
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [index, setIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const { tasks, loading } = useTasks()
  const matches = useMemo(() => {
    const found = query.trim() ? searchTasks(tasks, query) : []
    const active = found.filter(task => !task.is_completed)
    const completed = found.filter(task => task.is_completed)
    return { All: [...active, ...completed], Active: active, Completed: completed }
  }, [tasks, query])
  const results = matches[filter]
  // A remote edit can remove the highlighted row while search is open.
  const activeIndex = Math.max(0, Math.min(index, results.length - 1))
  const visible = results.slice(0, limit)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  function resetResults() {
    setIndex(0)
    setLimit(PAGE_SIZE)
  }

  function handleKey(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || !results.length) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      const next = Math.min(activeIndex + 1, results.length - 1)
      if (next === limit) setLimit(limit + PAGE_SIZE)
      setIndex(next)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setIndex(Math.max(activeIndex - 1, 0))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      onSelectTask(results[activeIndex].id)
      onClose()
    }
  }

  return (
    <div
      className="fixed inset-0 bg-[rgba(0,0,0,0.35)] z-[70] flex items-start justify-center pt-[12vh] animate-[fade-in_0.1s_ease-out]"
      role="presentation"
      onClick={onClose}
    >
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <div
        className="w-full max-w-[560px] mx-4 bg-bg-elevated rounded-[14px] shadow-modal border border-separator overflow-hidden max-h-[70vh] flex flex-col"
        role="dialog"
        aria-modal="true"
        aria-label="Search tasks"
        onKeyDown={event => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            onClose()
          }
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search input */}
        <div className="flex items-center gap-3 px-4 border-b border-separator shrink-0">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-text-tertiary">
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={event => { setQuery(event.target.value); resetResults() }}
            onKeyDown={handleKey}
            placeholder="Search tasks, notes and labels…"
            className="flex-1 min-w-0 text-[16px] py-3.5 outline-none bg-transparent text-text-primary placeholder:text-text-secondary"
            aria-label="Search tasks"
          />
          <button type="button" aria-label="Close search" onClick={onClose}
            className="size-11 -mr-2 shrink-0 text-text-secondary hover:text-text-primary text-xl">
            ×
          </button>
        </div>

        {query.trim() && !loading && (
          <div role="group" aria-label="Task status" className="flex gap-1 border-b border-separator px-2 py-1 shrink-0">
            {FILTERS.map(name => (
              <button
                key={name}
                type="button"
                aria-pressed={filter === name}
                onClick={() => { setFilter(name); resetResults() }}
                className="flex-1 min-h-11 rounded-[8px] text-[13px] font-medium text-text-secondary hover:bg-bg-secondary aria-pressed:bg-accent-light aria-pressed:text-accent"
              >
                {name} <span className="tabular-nums">{matches[name].length}</span>
              </button>
            ))}
          </div>
        )}

        {/* Results */}
        {query.trim() && loading && <p role="status" className="px-4 py-3 text-sm text-text-secondary">Searching…</p>}
        {query.trim() && !loading && (
          <div key={filter + query} className="flex-1 overflow-y-auto">
            {results.length === 0 ? (
              <div role="status" className="px-4 py-8 text-center text-text-secondary text-sm break-words">
                No {filter === 'All' ? '' : filter.toLowerCase() + ' '}tasks found for "{query.trim()}"
              </div>
            ) : (
              <div>
                <div role="status" className="px-4 pt-3 pb-1 text-[11px] font-semibold text-text-secondary uppercase tracking-wider">
                  {visible.length < results.length
                    ? `Showing ${visible.length} of ${results.length}`
                    : `${results.length} ${results.length === 1 ? 'match' : 'matches'}`}
                </div>
                {visible.map((task, i) => (
                  <SearchResult
                    key={task.id}
                    task={task}
                    isActive={i === activeIndex}
                    onSelect={() => { onSelectTask(task.id); onClose() }}
                  />
                ))}
                {visible.length < results.length && (
                  <button
                    type="button"
                    className="w-full min-h-11 text-sm font-semibold text-accent hover:bg-bg-secondary"
                    onClick={event => {
                      // Keyboard activation can remove the focused button on the last page.
                      if (event.detail === 0) inputRef.current?.focus({ preventScroll: true })
                      setIndex(limit)
                      setLimit(limit + PAGE_SIZE)
                    }}
                  >
                    Show more ({results.length - visible.length} remaining)
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {!query.trim() && (
          <div className="px-4 py-8 text-center text-text-tertiary text-[13px]">
            Type to search across titles, descriptions, and labels
          </div>
        )}

        {/* Keyboard hints footer */}
        <div className="hidden md:flex items-center gap-4 px-4 py-2 border-t border-separator text-[11px] text-text-tertiary shrink-0">
          <span className="flex items-center gap-1.5">
            <kbd className="font-mono bg-bg-secondary border border-separator rounded px-1 py-px">↑↓</kbd>
            Navigate
          </span>
          <span className="flex items-center gap-1.5">
            <kbd className="font-mono bg-bg-secondary border border-separator rounded px-1 py-px">Enter</kbd>
            Open
          </span>
          <span className="flex items-center gap-1.5">
            <kbd className="font-mono bg-bg-secondary border border-separator rounded px-1 py-px">Esc</kbd>
            Close
          </span>
        </div>
      </div>
    </div>
  )
}

function SearchResult({ task, isActive, onSelect }: { task: Task; isActive: boolean; onSelect: () => void }) {
  const ref = useRef<HTMLButtonElement>(null)
  const due = task.due_date ? formatDueDate(task.due_date, task.due_time) : null
  const priorityColor = PRIORITY_COLORS[task.priority]
  const labels = task.labels || []

  // Scroll active result into view
  useEffect(() => {
    if (isActive) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [isActive])

  return (
    <button
      ref={ref}
      type="button"
      onClick={onSelect}
      className={`w-full text-left px-4 py-2.5 min-h-[44px] flex items-start gap-3 transition-colors relative ${
        isActive ? 'bg-accent-light' : 'hover:bg-bg-secondary'
      }`}
    >
      {priorityColor && (
        <span className="absolute left-0 top-2.5 bottom-2.5 w-[3px] rounded-r-full" style={{ backgroundColor: priorityColor }} aria-hidden="true" />
      )}

      <div className={`w-[18px] h-[18px] mt-0.5 rounded-full border-2 shrink-0 flex items-center justify-center ${
        task.is_completed ? 'bg-accent border-accent' : 'border-text-quaternary'
      }`}>
        {task.is_completed && (
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <path d="m5 12 5 5L20 7" />
          </svg>
        )}
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <InlineMarkdown
            text={task.title}
            className={`flex-1 text-[14px] leading-snug truncate ${task.is_completed ? 'line-through text-text-tertiary' : 'text-text-primary'}`}
          />
          <div className="flex items-center gap-1.5 shrink-0">
            <PriorityFlag priority={task.priority} size={12} />
            {due && (
              <span className={`text-[11px] whitespace-nowrap ${due.overdue ? 'text-danger font-medium' : 'text-text-tertiary'}`}>
                {due.text}
              </span>
            )}
          </div>
        </div>

        {task.description && (
          <p className="text-[12px] text-text-tertiary truncate mt-0.5">{task.description}</p>
        )}

        {labels.length > 0 && (
          <div className="flex items-center gap-1.5 mt-1 flex-wrap">
            {labels.map((label) => (
              <span
                key={label.id}
                className="text-[10px] px-1.5 py-0.5 rounded-full font-medium"
                style={{
                  backgroundColor: (label.colour || COLORS.gray) + '1F',
                  color: 'var(--color-text-primary)',
                }}
              >
                {label.name}
              </span>
            ))}
          </div>
        )}
      </div>
    </button>
  )
}
