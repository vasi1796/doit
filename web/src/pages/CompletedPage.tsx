import { TaskLoadingIndicator } from '../components/common/TaskLoadingScreen'
import { useMemo, useState } from 'react'
import { useTasks } from '../hooks/useTasks'
import { useLayoutContext } from '../hooks/useLayoutContext'
import { TaskList } from '../components/tasks/TaskList'
import { groupByCompletion, type CompletedTimeGroup } from '../utils/date'
import { searchTasks } from '../utils/search'

const SECTIONS: { key: CompletedTimeGroup; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'week', label: 'This week' },
  { key: 'earlier', label: 'Earlier' },
]

export function CompletedPage() {
  const { tasks, loading } = useTasks({ completed: true })
  const { selectTask, today } = useLayoutContext()

  const [query, setQuery] = useState('')
  const { grouped, monthCount } = useMemo(() => groupByCompletion(tasks, new Date(today + 'T12:00:00')), [tasks, today])

  const sections = SECTIONS.map(section => ({
    ...section,
    matches: searchTasks(grouped[section.key], query),
  })).filter(section => section.matches.length > 0)

  return (
    <div>
      <div className="px-6 pt-6 pb-2">
        <h1 className="text-[28px] font-semibold text-text-primary tracking-tight">Completed</h1>
      </div>
      {tasks.length > 0 && (
        <div className="mx-6 mt-2 mb-4 p-4 rounded-[14px] bg-accent-light border border-accent/10 flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-accent/20 flex items-center justify-center shrink-0">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-accent">
              <path d="M9 12l2 2 4-4m6 2a9 9 0 1 1-18 0 9 9 0 0 1 18 0z" />
            </svg>
          </div>
          <div>
            <p className="text-[15px] font-semibold text-text-primary">{monthCount} {monthCount === 1 ? 'task' : 'tasks'} completed this month</p>
            <p className="text-[12px] text-text-secondary">Keep up the momentum</p>
          </div>
        </div>
      )}
      {(tasks.length > 0 || query) && (
        <div className="mx-6 mb-3">
          <input
            type="search"
            aria-label="Search completed tasks"
            placeholder="Search completed tasks"
            value={query}
            onChange={event => setQuery(event.target.value)}
            className="w-full min-h-11 bg-bg-secondary text-text-primary rounded-[10px] px-3 text-base placeholder:text-text-secondary focus:outline-accent"
          />
        </div>
      )}
      {loading && <TaskLoadingIndicator />}
      {!loading && sections.length === 0 && (
        <div role="status" className="px-4 py-16 text-center text-text-secondary text-sm">
          {query.trim() ? 'No matching completed tasks' : 'No completed tasks yet'}
        </div>
      )}
      {sections.map(({ key, label, matches }) => (
        <div key={key}>
          <div className="px-6 pt-5 pb-1">
            <h2 className="text-[11px] font-semibold text-text-tertiary uppercase tracking-wider">{label}</h2>
          </div>
          <TaskList tasks={matches} loading={false} onTaskSelect={selectTask} />
        </div>
      ))}
    </div>
  )
}
