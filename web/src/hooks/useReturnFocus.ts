import { useCallback, useRef } from 'react'

// An inline editor temporarily replaces its trigger. Wait for React to mount
// that button again and only move focus when the keyboard action asked for it.
export function useReturnFocus() {
  const requested = useRef(false)
  const triggerRef = useCallback((button: HTMLButtonElement | null) => {
    if (button && requested.current) {
      requested.current = false
      button.focus()
    }
  }, [])

  function requestFocus() {
    requested.current = true
  }

  return { triggerRef, requestFocus }
}
