import { TaskLoadingIndicator } from '../common/TaskLoadingScreen'
import { useState, useEffect, useRef, useCallback } from 'react'
import * as operations from '../../db/operations'
import { useTaskDetail } from '../../hooks/useTaskDetail'
import { useLabels } from '../../hooks/useLabels'
import { useReturnFocus } from '../../hooks/useReturnFocus'
import { useToast } from '../../hooks/useToast'
import { MarkdownEditor } from '../common/MarkdownEditor'
import { InlineMarkdown } from '../common/InlineMarkdown'
import { TaskProperties } from './TaskProperties'
import { SubtaskSection } from './SubtaskSection'
import { LabelsSection } from './LabelsSection'
import { useTaskActions } from '../../hooks/useTaskActions'
import { TaskCompletionButton } from './TaskCompletionButton'
import type { List, Task, UpdateTaskRequest } from '../../api/types'

interface TaskDetailProps {
  taskId: string
  lists?: List[]
  onClose: () => void
  /**
   * 'modal' (default) — centered fixed overlay with backdrop. Use on mobile/tablet.
   * 'panel' — fills its parent (no backdrop, no centering). Use as a third column
   * in a >=1024px desktop layout.
   */
  variant?: 'modal' | 'panel'
}

function focusTitle(input: HTMLInputElement | null) {
  input?.focus()
  input?.select()
}

function TaskTitle({ title, onSave }: { title: string; onSave: (title: string) => void }) {
  // Let the input own the draft across live query refreshes. An untouched
  // editor must not write the old title over a rename from another device.
  const [initialTitle, setInitialTitle] = useState<string | null>(null)
  const { triggerRef, requestFocus } = useReturnFocus()
  if (initialTitle === null) {
    return (
      <h2 className="text-lg font-semibold text-text-primary">
        <button
          type="button"
          ref={triggerRef}
          onClick={() => setInitialTitle(title)}
          className="block w-full min-h-11 text-left cursor-text hover:bg-bg-secondary rounded-[8px] px-1 -mx-1 py-0.5 transition-colors"
        >
          <InlineMarkdown text={title} />
        </button>
      </h2>
    )
  }

  return (
    <input
      type="text"
      aria-label="Task title"
      defaultValue={initialTitle}
      ref={focusTitle}
      onBlur={e => {
        const value = e.currentTarget.value.trim()
        setInitialTitle(null)
        if (value && value !== initialTitle.trim() && value !== title) onSave(value)
      }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return
        // WebKit would activate the newly focused button with this same Enter.
        e.preventDefault()
        requestFocus()
        if (e.key === 'Enter') {
          e.currentTarget.blur()
        } else {
          e.stopPropagation()
          setInitialTitle(null)
        }
      }}
      className="text-lg font-semibold text-text-primary outline-none border-b-2 border-accent w-full py-0.5 bg-transparent"
    />
  )
}

export function TaskDetail({ taskId, lists, onClose, variant = 'modal' }: TaskDetailProps) {
  const { task } = useTaskDetail(taskId)

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing && !e.defaultPrevented) onClose()
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [onClose])

  // A live query can briefly return the previous selection. Keep each draft
  // and its pending notes save bound to the task that owns them.
  const body = task?.id === taskId
    ? <TaskEditor key={taskId} task={task} lists={lists} onClose={onClose} />
    : <TaskLoadingIndicator label="Loading task…" />

  if (variant === 'panel') {
    return (
      <aside
        className="h-full w-full bg-bg border-l border-separator overflow-y-auto p-6"
        aria-label="Task detail"
      >
        {body}
      </aside>
    )
  }

  return (
    <div className="fixed inset-0 bg-[rgba(0,0,0,0.35)] flex items-center justify-center z-50 animate-[fade-in_0.15s_ease-out]" role="dialog" aria-modal="true" aria-label="Task detail">
      <button type="button" aria-label="Dismiss task detail" tabIndex={-1} className="absolute inset-0" onClick={onClose} />
      <div
        className="relative bg-bg-elevated rounded-[14px] p-4 sm:p-6 w-full max-w-lg mx-3 sm:mx-4 shadow-modal border border-separator max-h-[85vh] overflow-y-auto"
      >
        {body}
      </div>
    </div>
  )
}

interface TaskEditorProps {
  task: Task
  lists?: List[]
  onClose: () => void
}

function TaskEditor({ task, lists, onClose }: TaskEditorProps) {
  const { labels: allLabels } = useLabels()
  const { toast } = useToast()
  const { toggleCompletion, deleteTask, busy, checked } = useTaskActions(task, onClose)

  const save = useCallback(async (changes: UpdateTaskRequest) => {
    try {
      await operations.updateTask(task.id, changes)
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save', 'error')
    }
  }, [task.id, toast])

  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; description: string } | null>(null)
  const flushDescription = useCallback(() => {
    if (!pending.current) return
    const { timer, description } = pending.current
    clearTimeout(timer)
    pending.current = null
    save({ description })
  }, [save])

  function saveDescription(description: string) {
    if (pending.current) clearTimeout(pending.current.timer)
    pending.current = { timer: setTimeout(flushDescription, 500), description }
  }

  useEffect(() => flushDescription, [flushDescription])

  return (
    <>
      <div className="flex items-center gap-3 mb-4">
        <TaskCompletionButton variant="detail" checked={checked} disabled={busy} onClick={toggleCompletion} />

        <div className="flex-1 min-w-0">
          <TaskTitle title={task.title} onSave={title => save({ title })} />
        </div>

        <button onClick={onClose} aria-label="Close" className="text-text-secondary hover:text-text-primary min-w-[44px] min-h-[44px] flex items-center justify-center -m-2 rounded-[8px] hover:bg-bg-secondary transition-colors">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>

      <TaskProperties task={task} lists={lists} onSave={save} />

      <div className="border border-separator rounded-[10px] p-3 mb-4 focus-within:border-accent transition-colors bg-bg">
        <MarkdownEditor
          value={task.description || ''}
          onChange={saveDescription}
          placeholder="Add notes…"
        />
      </div>

      <SubtaskSection taskId={task.id} subtasks={task.subtasks || []} />

      <LabelsSection
        taskId={task.id}
        taskLabels={task.labels || []}
        allLabels={allLabels}
      />

      <div className="flex justify-end pt-2 border-t border-separator">
        <button
          onClick={deleteTask}
          disabled={busy}
          className="text-danger text-sm px-3 hover:bg-danger/10 rounded-[8px] transition-colors min-h-[44px]"
        >
          Delete
        </button>
      </div>
    </>
  )
}
