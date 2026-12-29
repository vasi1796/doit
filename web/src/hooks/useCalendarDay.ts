import { useLocation } from 'react-router'
import { toDateStr } from '../utils/date'

// The day view and Quick Add must agree even after a reload or Back.
export function useCalendarDay(): string | undefined {
  const { pathname, search } = useLocation()
  if (pathname !== '/calendar') return
  const day = new URLSearchParams(search).get('day')
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return
  if (toDateStr(new Date(day + 'T12:00:00')) === day) return day
}
