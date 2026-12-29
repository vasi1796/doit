import { FailedChanges } from '../common/FailedChanges'
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { Outlet, useLocation } from 'react-router'
import { AnimatePresence, motion } from 'framer-motion'
import { AppNavigation } from './AppNavigation'
import { useMediaQuery } from '../../hooks/useMediaQuery'
import { QuickAdd } from '../tasks/QuickAdd'
import { LayoutCtx, type TaskCounts } from '../../hooks/useLayoutContext'
import { useLists } from '../../hooks/useLists'
import { useLabels } from '../../hooks/useLabels'
import { useTasks } from '../../hooks/useTasks'
import { TaskLoadingScreen } from '../common/TaskLoadingScreen'
import { InstallBanner } from '../common/InstallBanner'
import { useAppStartup } from '../../hooks/useAppStartup'
import { useLocalDay } from '../../hooks/useLocalDay'
import { useCalendarDay } from '../../hooks/useCalendarDay'
import { toDateStr, todayStr } from '../../utils/date'
import { SearchOverlay } from '../common/SearchOverlay'
import { TaskDetail } from '../tasks/TaskDetail'
import type { List, Label, Task } from '../../api/types'

function useTaskCounts(tasks: Task[], today: string): TaskCounts {
  return useMemo(() => {
    const nextWeek = new Date(today + 'T12:00:00')
    nextWeek.setDate(nextWeek.getDate() + 7)
    const end = toDateStr(nextWeek)
    const counts: TaskCounts = { inbox: 0, today: 0, upcoming: 0, byList: {} }
    for (const { list_id, due_date } of tasks) {
      if (list_id) counts.byList[list_id] = (counts.byList[list_id] ?? 0) + 1
      else counts.inbox++
      if (due_date === today) counts.today++
      if (due_date && due_date > today && due_date <= end) counts.upcoming++
    }
    return counts
  }, [tasks, today])
}

function useKeyboardShortcuts({
  setQuickAddOpen,
  setSearchOpen,
}: {
  setQuickAddOpen: React.Dispatch<React.SetStateAction<boolean>>
  setSearchOpen: React.Dispatch<React.SetStateAction<boolean>>
}) {
  // The first key can arrive as soon as the task view appears.
  useLayoutEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      const isInInput = e.target instanceof HTMLElement && (
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || e.target.isContentEditable
      )

      // Cmd+K — open search
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault()
        setSearchOpen(true)
        return
      }
      // Cmd+N — open global quick add
      if ((e.metaKey || e.ctrlKey) && e.key === 'n') {
        e.preventDefault()
        setQuickAddOpen(true)
      }
      // "/" to open quick add (only if not already in an input)
      if (e.key === '/' && !isInInput) {
        e.preventDefault()
        setQuickAddOpen(true)
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [setQuickAddOpen, setSearchOpen])
}

function QuickAddModal({ lists, labels, pathname, onClose }: { lists: List[]; labels: Label[]; pathname: string; onClose: () => void }) {
  // Derive context from current route
  const listMatch = pathname.match(/^\/lists\/(.+)/)
  const labelMatch = pathname.match(/^\/labels\/(.+)/)
  const isToday = pathname === '/today'

  const prefilledListId = listMatch ? listMatch[1] : undefined
  const day = useCalendarDay()
  const prefilledDueDate = isToday ? todayStr() : day
  const prefilledLabelId = labelMatch ? labelMatch[1] : undefined

  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [onClose])

  return (
    <div
      className="fixed inset-0 bg-[rgba(0,0,0,0.35)] z-[60] flex items-start justify-center pt-[15vh] animate-[fade-in_0.15s_ease-out]"
      role="dialog"
      aria-modal="true"
      aria-label="New task"
    >
      <button type="button" aria-label="Close new task" className="absolute inset-0" onClick={onClose} />
      <div className="relative w-full max-w-[480px] mx-4">
        <QuickAdd
          lists={lists}
          labels={labels}
          listId={prefilledListId}
          dueDate={prefilledDueDate}
          labelId={prefilledLabelId}
          onCreated={onClose}
          initialExpanded
        />
      </div>
    </div>
  )
}

export function AppLayout() {
  const startup = useAppStartup()
  if (startup === 'paused') {
    return (
      <main className="grid min-h-screen place-items-center text-sm text-text-secondary">
        <span role="status">Sync paused. Reload to retry.</span>
      </main>
    )
  }
  return (
    <>
      {startup === 'ready' && <TaskLayout />}
      <AnimatePresence>
        {startup === 'loading' && <TaskLoadingScreen />}
      </AnimatePresence>
    </>
  )
}

function TaskLayout() {
  const { lists } = useLists()
  const { labels } = useLabels()
  const { tasks } = useTasks({ completed: false })
  const location = useLocation()
  const today = useLocalDay()
  const taskCounts = useTaskCounts(tasks, today)
  const isDesktopPanel = useMediaQuery('(min-width: 64rem)')
  const [quickAddOpen, setQuickAddOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  useKeyboardShortcuts({ setQuickAddOpen, setSearchOpen })

  // A selection belongs to one visit. Back and Forward must not reopen it.
  const [selection, setSelection] = useState<{ id: string; location: typeof location } | null>(null)
  const selectTask = useCallback((id: string) => setSelection({ id, location }), [location])
  const closeQuickAdd = useCallback(() => setQuickAddOpen(false), [])
  const context = useMemo(() => ({ today, lists, labels, selectTask }), [today, lists, labels, selectTask])

  const detail = selection?.location === location && (
    <TaskDetail
      taskId={selection.id}
      lists={lists}
      onClose={() => setSelection(null)}
      variant={isDesktopPanel ? 'panel' : 'modal'}
    />
  )

  return (
    <LayoutCtx.Provider value={context}>
      <div className="flex h-dvh md:h-screen">
        <AppNavigation lists={lists} labels={labels} taskCounts={taskCounts} onSearchOpen={() => setSearchOpen(true)} />

        <main className="flex-1 overflow-y-auto pb-[calc(var(--bottom-nav-height)+var(--safe-area-bottom)+10px)] md:pb-0 min-w-0">
          <InstallBanner />
          <FailedChanges />
          <motion.div
            key={location.pathname}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.15 }}
          >
            <Outlet />
          </motion.div>
        </main>

        {/* Global quick-add FAB — accent-tinted shadow */}
        <button
          type="button"
          onClick={() => setQuickAddOpen(true)}
          aria-label="New task"
          className="fixed right-5 bottom-[calc(var(--bottom-nav-height)+var(--safe-area-bottom)+16px)] md:bottom-6 w-[56px] h-[56px] rounded-full bg-accent text-bg shadow-fab flex items-center justify-center z-50 hover:bg-accent-hover hover:scale-105 active:scale-95 transition-all"
        >
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
            <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
          </svg>
        </button>

        {/* Quick-add modal overlay */}
        {quickAddOpen && (
          <QuickAddModal
            lists={lists}
            labels={labels}
            pathname={location.pathname}
            onClose={closeQuickAdd}
          />
        )}

        {searchOpen && <SearchOverlay onClose={() => setSearchOpen(false)} onSelectTask={selectTask} />}

        {detail && isDesktopPanel ? (
          <div className="w-[380px] xl:w-[440px] shrink-0 h-screen animate-[fade-in_0.2s_ease-out]">
            {detail}
          </div>
        ) : detail}
      </div>
    </LayoutCtx.Provider>
  )
}
