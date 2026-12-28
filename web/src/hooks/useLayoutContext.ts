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
  selectTask: (id: string) => void
}

export const LayoutCtx = createContext<LayoutContext>({
  today: todayStr(),
  lists: [],
  labels: [],
  selectTask: () => {},
})

export function useLayoutContext() {
  return useContext(LayoutCtx)
}
