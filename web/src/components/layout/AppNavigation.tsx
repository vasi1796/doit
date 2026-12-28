import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router'
import { useMediaQuery } from '../../hooks/useMediaQuery'
import { Sidebar, type SidebarProps } from './Sidebar'
import { BottomNav } from './BottomNav'

export function AppNavigation({ onSearchOpen, ...sidebar }: SidebarProps) {
  const desktop = useMediaQuery('(min-width: 48rem)')
  const location = useLocation()
  const [openedAt, setOpenedAt] = useState<typeof location | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const open = !desktop && openedAt === location

  function closeDrawer() {
    setOpenedAt(null)
    trigger.current?.focus()
  }

  useEffect(() => {
    if (!open) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // An open menu or editor handles its own Escape.
      if (event.target instanceof Element && event.target.closest('[role="dialog"], [role="menu"]')) return
      closeDrawer()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  // Keep one sidebar mounted across breakpoints. Its settings, subscriptions
  // and in-progress edits belong to the app, regardless of the screen width.
  return (
    <>
      <div
        id="app-sidebar"
        className={desktop ? 'shrink-0' : `fixed inset-0 z-50 ${open ? 'pointer-events-auto' : 'pointer-events-none'}`}
        inert={!desktop && !open}
        aria-hidden={!desktop && !open}
      >
        {!desktop && (
          <button
            type="button"
            aria-label="Close menu"
            className={`absolute inset-0 bg-[rgba(0,0,0,0.35)] transition-opacity duration-[350ms] ease-out ${open ? 'opacity-100' : 'opacity-0'}`}
            onClick={closeDrawer}
          />
        )}
        <div
          className={desktop ? undefined : `absolute left-0 top-0 h-full will-change-transform ${open ? 'translate-x-0' : '-translate-x-full'}`}
          style={desktop ? undefined : { transition: 'transform 0.35s var(--ease-ios-spring)' }}
        >
          <Sidebar {...sidebar} onSearchOpen={() => {
            setOpenedAt(null)
            onSearchOpen()
          }} />
        </div>
      </div>
      {!desktop && (
        <BottomNav
          taskCounts={sidebar.taskCounts}
          menuRef={trigger}
          menuOpen={open}
          onMenuToggle={() => setOpenedAt(open ? null : location)}
        />
      )}
    </>
  )
}
