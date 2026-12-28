import { useState } from 'react'
import type { Task } from '../api/types'
import * as operations from '../db/operations'
import { useToast } from './useToast'

export function useTaskActions(task: Task, closeDetails?: () => void) {
  const { toast } = useToast()
  // AnimatePresence can reuse an exiting row if another device reopens the
  // task. Keep the tick on the outgoing snapshot only, never a fresh one.
  const [pending, setPending] = useState<{ type: 'toggle' | 'delete'; task: Task } | null>(null)
  const busy = pending?.task === task
  const checked = task.is_completed || (busy && pending.type === 'toggle')

  async function toggleCompletion() {
    if (busy) return
    setPending({ type: 'toggle', task })
    try {
      if (task.is_completed) {
        await operations.uncompleteTask(task.id)
      } else {
        await operations.completeTask(task.id)
        if (task.recurrence_rule) toast('Recurring task completed', 'success')
        else if (closeDetails) toast('Task completed', 'success')
      }
      closeDetails?.()
    } catch (err) {
      setPending(null)
      toast(err instanceof Error ? err.message : 'Failed to update task', 'error')
    }
  }

  async function undoDelete() {
    try {
      await operations.restoreTask(task.id)
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to restore task', 'error')
    }
  }

  async function deleteTask() {
    if (busy) return
    setPending({ type: 'delete', task })
    try {
      await operations.deleteTask(task.id)
      toast('Task deleted', 'success', { label: 'Undo', onClick: undoDelete })
      closeDetails?.()
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to delete task', 'error')
    } finally {
      setPending(null)
    }
  }

  return { toggleCompletion, deleteTask, checked, busy }
}
