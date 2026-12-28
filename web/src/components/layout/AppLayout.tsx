import { FailedChanges } from '../common/FailedChanges'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Outlet, useLocation } from 'react-router'
import { AnimatePresence, motion } from 'framer-motion'
import { useLiveQuery } from 'dexie-react-hooks'
import { Sidebar } from './Sidebar'
import { BottomNav } from './BottomNav'
import { QuickAdd } from '../tasks/QuickAdd'
import { useLists } from '../../hooks/useLists'
import { useLabels } from '../../hooks/useLabels'
import { useTasks } from '../../hooks/useTasks'
import { db } from '../../db/database'
import { initialSync } from '../../db/initial-sync'
import { ensureDbOwner, OwnerCheckError } from '../../db/ensure-owner'
import { SyncEngine } from '../../db/sync-engine'
import { setSyncEngine } from '../../db/sync-instance'
import { useToast } from '../common/Toast'
import { TaskLoadingScreen } from '../common/TaskLoadingScreen'
import { InstallBanner } from '../common/InstallBanner'
import { useLocalDay } from '../../hooks/useLocalDay'
import { toDateStr, todayStr } from '../../utils/date'
import { SearchOverlay } from '../common/SearchOverlay'
import { TaskDetail } from '../tasks/TaskDetail'
import type { List, Label, Task } from '../../api/types'

interface TaskCounts {
  inbox: number
  today: number
  upcoming: number
  byList: Record<string, number>
}

interface LayoutContext {
  today: string
  lists: List[]
  labels: Label[]
  quickAddRef: React.RefObject<{ focus: () => void } | null>
  taskCounts: TaskCounts
  /** Currently open task (three-column panel on desktop, modal on smaller). null = closed. */
  selectedTaskId: string | null
  selectTask: (id: string | null) => void
}

const LayoutCtx = createContext<LayoutContext>({
  today: todayStr(),
  lists: [],
  labels: [],
  quickAddRef: { current: null },
  taskCounts: { inbox: 0, today: 0, upcoming: 0, byList: {} },
  selectedTaskId: null,
  selectTask: () => {},
})

export function useLayoutContext() {
  return useContext(LayoutCtx)
}

// ---------------------------------------------------------------------------
// Extracted hooks (co-located — tightly coupled to AppLayout)
// ---------------------------------------------------------------------------

function useTaskCounts(tasks: Task[], today: string): TaskCounts {
  const nextWeek = new Date(today + 'T12:00:00')
  nextWeek.setDate(nextWeek.getDate() + 7)
  const nextWeekStr = toDateStr(nextWeek)

  return useMemo(() => ({
    inbox: tasks.filter((t) => !t.list_id).length,
    today: tasks.filter((t) => t.due_date === today).length,
    upcoming: tasks.filter((t) => t.due_date && t.due_date > today && t.due_date <= nextWeekStr).length,
    byList: tasks.reduce<Record<string, number>>((acc, t) => {
      if (t.list_id) acc[t.list_id] = (acc[t.list_id] || 0) + 1
      return acc
    }, {}),
  }), [tasks, today, nextWeekStr])
}

function useKeyboardShortcuts({
  setQuickAddOpen,
  setSearchOpen,
}: {
  setQuickAddOpen: React.Dispatch<React.SetStateAction<boolean>>
  setSearchOpen: React.Dispatch<React.SetStateAction<boolean>>
}) {
  useEffect(() => {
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

function useMobileDrawer(pathname: string) {
  const [drawerOpen, setDrawerOpen] = useState(false)
  const toggleDrawer = useCallback(() => setDrawerOpen((v) => !v), [])
  const closeDrawer = useCallback(() => setDrawerOpen(false), [])

  // Close drawer on route change — setState in effect is intentional here
  const prevPath = useRef(pathname)
  useEffect(() => {
    if (prevPath.current !== pathname) {
      prevPath.current = pathname
      setDrawerOpen(false) // eslint-disable-line react-hooks/set-state-in-effect
    }
  }, [pathname])

  return { drawerOpen, toggleDrawer, closeDrawer }
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => {
    if (typeof window === 'undefined') return false
    return window.matchMedia(query).matches
  })

  useEffect(() => {
    const mql = window.matchMedia(query)
    // Sync initial state whenever `query` changes — the useState initializer
    // only runs on first mount.
    setMatches(mql.matches) // eslint-disable-line react-hooks/set-state-in-effect
    const handler = (e: MediaQueryListEvent) => setMatches(e.matches)
    mql.addEventListener('change', handler)
    return () => mql.removeEventListener('change', handler)
  }, [query])

  return matches
}

// ---------------------------------------------------------------------------
// QuickAddModal (extracted component)
// ---------------------------------------------------------------------------

function QuickAddModal({ lists, labels, pathname, onClose }: { lists: List[]; labels: Label[]; pathname: string; onClose: () => void }) {
  const quickAddRef = useRef<{ focus: () => void } | null>(null)

  // Derive context from current route
  const listMatch = pathname.match(/^\/lists\/(.+)/)
  const labelMatch = pathname.match(/^\/labels\/(.+)/)
  const isToday = pathname === '/today'

  const prefilledListId = listMatch ? listMatch[1] : undefined
  const prefilledDueDate = isToday ? todayStr() : undefined
  const prefilledLabelId = labelMatch ? labelMatch[1] : undefined

  // Auto-focus on mount + Escape to close
  useEffect(() => {
    setTimeout(() => quickAddRef.current?.focus(), 50)
    const handleEscape = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [onClose])

  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <div
      className="fixed inset-0 bg-[rgba(0,0,0,0.35)] z-[60] flex items-start justify-center pt-[15vh] animate-[fade-in_0.15s_ease-out]"
      role="dialog"
      aria-modal="true"
      aria-label="New task"
      onClick={onClose}
    >
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
      <div className="w-full max-w-[480px] mx-4" onClick={(e) => e.stopPropagation()}>
        <QuickAdd
          ref={quickAddRef}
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

// ---------------------------------------------------------------------------
// AppLayout
// ---------------------------------------------------------------------------

export function AppLayout() {
  // Keep cached views available while reconnecting. On an empty device,
  // wait for the seed before mounting views that would show an empty list.
  const cached = useLiveQuery(async () => !!(await db.syncState.get('cursor')))
  const [boot, setBoot] = useState<'loading' | 'ready' | 'paused'>('loading')

  // Verify the DB belongs to the signed-in account, populate IndexedDB from
  // the server, then start the sync engine — strictly in that order, so a
  // previous user's rows and queued ops can never sync under this session.
  const { toast } = useToast()
  useEffect(() => {
    const engine = new SyncEngine()
    engine.setNotifier((message) => toast(message, 'error'))
    let cancelled = false
    ensureDbOwner()
      .then(async () => {
        if (cancelled) return
        await initialSync().catch(() => {}) // may be offline — sync retries
        if (cancelled) return
        setSyncEngine(engine)
        engine.start()
        setBoot('ready')
      })
      .catch((err) => {
        if (cancelled) return
        setBoot('paused')
        if (err instanceof OwnerCheckError) {
          toast('Could not verify your account — sync is paused, reload to retry', 'error')
        }
      })

    return () => {
      cancelled = true
      engine.stop()
      setSyncEngine(null)
    }
  }, [toast])

  if (!cached && boot === 'paused') {
    return (
      <main className="grid min-h-screen place-items-center text-sm text-text-secondary">
        <span role="status">Sync paused. Reload to retry.</span>
      </main>
    )
  }
  const ready = cached || boot === 'ready'
  return (
    <>
      {ready && <TaskLayout />}
      <AnimatePresence>
        {!ready && cached === false && <TaskLoadingScreen />}
      </AnimatePresence>
    </>
  )
}

function TaskLayout() {
  const { lists } = useLists()
  const { labels } = useLabels()
  const { tasks } = useTasks({ completed: false })
  const quickAddRef = useRef<{ focus: () => void } | null>(null)
  const location = useLocation()

  const today = useLocalDay()
  const taskCounts = useTaskCounts(tasks, today)
  const { drawerOpen, toggleDrawer, closeDrawer } = useMobileDrawer(location.pathname)
  const isDesktopPanel = useMediaQuery('(min-width: 1024px)')

  const [quickAddOpen, setQuickAddOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const selectTask = useCallback((id: string | null) => setSelectedTaskId(id), [])

  // Close task detail when navigating to a different route.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setSelectedTaskId(null), [location.pathname])

  useKeyboardShortcuts({ setQuickAddOpen, setSearchOpen })

  const ctxValue = useMemo(() => ({
    today,
    lists,
    labels,
    quickAddRef,
    taskCounts,
    selectedTaskId,
    selectTask,
  }), [today, lists, labels, quickAddRef, taskCounts, selectedTaskId, selectTask])

  return (
    <LayoutCtx.Provider value={ctxValue}>
      <div className="flex h-screen">
        {/* Desktop sidebar */}
        <div className="hidden md:block">
          <Sidebar lists={lists} labels={labels} taskCounts={taskCounts} onSearchOpen={() => setSearchOpen(true)} />
        </div>

        {/* Mobile drawer — iOS-style spring easing.
            `inert` when closed: removes drawer children from tab order and
            the a11y tree without tripping axe's aria-hidden-focus rule. */}
        <div
          className={`fixed inset-0 z-50 md:hidden ${
            drawerOpen ? 'pointer-events-auto' : 'pointer-events-none'
          }`}
          inert={!drawerOpen}
        >
          {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
          <div
            className={`absolute inset-0 bg-[rgba(0,0,0,0.35)] transition-opacity duration-[350ms] ease-out ${
              drawerOpen ? 'opacity-100' : 'opacity-0'
            }`}
            onClick={closeDrawer}
          />
          {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
          <div
            className={`absolute left-0 top-0 h-full will-change-transform ${
              drawerOpen ? 'translate-x-0' : '-translate-x-full'
            }`}
            style={{ transition: 'transform 0.35s var(--ease-ios-spring)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <Sidebar lists={lists} labels={labels} taskCounts={taskCounts} onSearchOpen={() => setSearchOpen(true)} />
          </div>
        </div>

        <main className="flex-1 overflow-y-auto pb-[60px] md:pb-0 min-w-0">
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

        {/* Desktop task detail panel — third column (>=1024px) */}
        {isDesktopPanel && selectedTaskId && (
          <div
            className="w-[380px] xl:w-[440px] shrink-0 h-screen animate-[fade-in_0.2s_ease-out]"
          >
            <TaskDetail
              taskId={selectedTaskId}
              lists={lists}
              onClose={() => setSelectedTaskId(null)}
              variant="panel"
            />
          </div>
        )}

        <BottomNav taskCounts={taskCounts} onMenuToggle={toggleDrawer} />

        {/* Global quick-add FAB — accent-tinted shadow */}
        <button
          type="button"
          onClick={() => setQuickAddOpen(true)}
          aria-label="New task"
          className="fixed right-5 bottom-[calc(var(--bottom-nav-height)+env(safe-area-inset-bottom,0px)+16px)] md:bottom-6 w-[56px] h-[56px] rounded-full bg-accent text-bg shadow-fab flex items-center justify-center z-50 hover:bg-accent-hover hover:scale-105 active:scale-95 transition-all"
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
            onClose={() => setQuickAddOpen(false)}
          />
        )}

        {/* Search overlay */}
        {searchOpen && (
          <SearchOverlay
            onClose={() => setSearchOpen(false)}
            onSelectTask={(id) => { setSearchOpen(false); selectTask(id) }}
          />
        )}

        {/* Task detail modal (shown on <1024px — mobile + tablet).
            On desktop >=1024px the panel above renders instead. */}
        {!isDesktopPanel && selectedTaskId && (
          <TaskDetail
            taskId={selectedTaskId}
            lists={lists}
            onClose={() => setSelectedTaskId(null)}
            variant="modal"
          />
        )}
      </div>
    </LayoutCtx.Provider>
  )
}
