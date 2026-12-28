import { createContext, useContext } from 'react'
import type { List, Label } from '../api/types'
import { todayStr } from '../utils/date'

export interface TaskCounts {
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

export const LayoutCtx = createContext<LayoutContext>({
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
