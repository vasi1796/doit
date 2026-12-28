import { useState, useRef } from 'react'
import { motion, useMotionValue, useTransform } from 'framer-motion'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import * as operations from '../../db/operations'
import { useToast } from '../../hooks/useToast'
import { InlineMarkdown } from '../common/InlineMarkdown'
import { PriorityFlag } from '../common/PriorityDot'
import { formatDueDate } from '../../utils/date'
import { PRIORITY_COLORS, UI, COLORS } from '../../constants'
import type { Task } from '../../api/types'

const SWIPE_THRESHOLD = 80

interface TaskItemProps {
  task: Task
  onSelect: (id: string) => void
}

export function SortableTaskItem({ task, onSelect }: TaskItemProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: task.id })

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 50 : undefined,
    position: isDragging ? 'relative' as const : undefined,
  }

  return (
    <motion.div
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: 'auto' }}
      exit={{ opacity: 0, height: 0 }}
      transition={{ duration: 0.25, ease: 'easeOut' }}
      style={{ overflow: 'hidden' }}
    >
      <div ref={setNodeRef} style={style}>
        <TaskItem
          task={task}
          onSelect={onSelect}
          isDragging={isDragging}
          dragHandleProps={{ ...attributes, ...listeners }}
        />
      </div>
    </motion.div>
  )
}

interface TaskItemInternalProps {
  task: Task
  onSelect: (id: string) => void
  isDragging?: boolean
  dragHandleProps?: Record<string, unknown>
}

function TaskItem({ task, onSelect, isDragging, dragHandleProps }: TaskItemInternalProps) {
  const { toast } = useToast()
  const [completing, setCompleting] = useState(false)
  const swipeX = useMotionValue(0)
  const swiping = useRef(false)

  // Background colors revealed behind the swiped row
  const bgColor = useTransform(swipeX, [-SWIPE_THRESHOLD, 0, SWIPE_THRESHOLD], [
    UI.danger + 'DD', 'transparent', UI.success + 'DD',
  ])

  const handleToggle = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (completing) return
    try {
      if (task.is_completed) {
        await operations.uncompleteTask(task.id)
      } else {
        setCompleting(true)
        await operations.completeTask(task.id)
        if (task.recurrence_rule) toast('Recurring task completed', 'success')
      }
    } catch (err) {
      setCompleting(false)
      toast(err instanceof Error ? err.message : 'Failed', 'error')
    }
  }

  const handleSwipeEnd = async () => {
    const x = swipeX.get()
    if (x >= SWIPE_THRESHOLD && !task.is_completed) {
      swiping.current = true
      setCompleting(true)
      try {
        await operations.completeTask(task.id)
        if (task.recurrence_rule) toast('Recurring task completed', 'success')
      } catch (err) {
        setCompleting(false)
        toast(err instanceof Error ? err.message : 'Failed', 'error')
      }
    } else if (x <= -SWIPE_THRESHOLD) {
      swiping.current = true
      try {
        await operations.deleteTask(task.id)
        toast('Task deleted', 'success', { label: 'Undo', onClick: () => operations.restoreTask(task.id) })
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Failed', 'error')
      }
    }
    swiping.current = false
  }

  const due = task.due_date ? formatDueDate(task.due_date, task.due_time) : null
  const checked = task.is_completed || completing
  const priorityColor = PRIORITY_COLORS[task.priority]
  const labels = task.labels || []
  const subtasks = task.subtasks || []
  const subtasksDone = subtasks.filter(s => s.is_completed).length

  return (
    <div className="relative overflow-hidden">
      {/* Swipe background indicators */}
      <motion.div
        className="absolute inset-0 flex items-center justify-between px-5"
        style={{ backgroundColor: bgColor }}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="m5 12 5 5L20 7" />
        </svg>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M19 7l-.867 12.142A2 2 0 0 1 16.138 21H7.862a2 2 0 0 1-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v3M4 7h16" />
        </svg>
      </motion.div>

      <motion.div
        drag="x"
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={0.3}
        dragDirectionLock
        style={{ x: swipeX }}
        onDragEnd={handleSwipeEnd}
        className="relative bg-bg"
      >
        {/* Whitespace clicks still select via the row; keyboard and screen
            reader access goes through the content button below, keeping the
            drag handle, checkbox, and content as sibling interactive elements
            (a role=button row would nest them — invalid for AT focus). */}
        {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events */}
        <div
          data-testid="task-row"
          onClick={() => { if (!swiping.current) onSelect(task.id) }}
          className={`w-full flex items-start gap-3 px-5 py-3 hover:bg-bg-secondary text-left transition-colors relative cursor-pointer ${
            isDragging ? 'bg-bg-elevated shadow-card rounded-[10px]' : ''
          }`}
        >
          {/* Drag handle */}
          <button
            type="button"
            aria-label="Drag to reorder"
            className="w-[44px] min-h-[44px] -ml-5 -my-3 self-stretch flex items-center justify-center shrink-0 touch-none cursor-grab active:cursor-grabbing text-text-tertiary hover:text-text-secondary"
            {...dragHandleProps}
            // Capture phase: framer's native row listener fires before React
            // bubble handlers, and a capture stop skips this element's own
            // bubble onPointerDown — hence the manual activator call
            onPointerDownCapture={(e) => {
              ;(dragHandleProps?.onPointerDown as ((e: React.PointerEvent) => void) | undefined)?.(e)
              e.stopPropagation()
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
              <circle cx="9" cy="6" r="1.5" />
              <circle cx="15" cy="6" r="1.5" />
              <circle cx="9" cy="12" r="1.5" />
              <circle cx="15" cy="12" r="1.5" />
              <circle cx="9" cy="18" r="1.5" />
              <circle cx="15" cy="18" r="1.5" />
            </svg>
          </button>

          {priorityColor && (
            <span className="absolute left-0 top-3 bottom-3 w-[3px] rounded-r-full" style={{ backgroundColor: priorityColor }} aria-hidden="true" />
          )}

          <button
            type="button"
            onClick={handleToggle}
            aria-label={checked ? 'Mark incomplete' : 'Mark complete'}
            className="flex size-11 shrink-0 items-center justify-center -mx-[11px] -mt-[9px] -mb-[11px]"
          >
            <span className={`w-[22px] h-[22px] rounded-full border-2 shrink-0 flex items-center justify-center cursor-pointer transition-all duration-200 ${
                checked ? 'bg-accent border-accent scale-110' : 'border-text-quaternary hover:border-accent'
              }`}
            >
              {checked && (
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="animate-[check_0.2s_ease-out]">
                  <path d="m5 12 5 5L20 7" />
                </svg>
              )}
            </span>
          </button>

          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); if (!swiping.current) onSelect(task.id) }}
            className="flex-1 min-w-0 min-h-11 -my-2 py-2.5 text-left"
          >
            <div className="flex items-center gap-2">
              <InlineMarkdown
                text={task.title}
                className={`flex-1 text-[15px] leading-snug truncate ${checked ? 'line-through text-text-tertiary' : 'text-text-primary'}`}
              />
              <div className="flex items-center gap-1.5 shrink-0">
                <PriorityFlag priority={task.priority} size={13} />
                {due && (
                  <span className={`text-[12px] whitespace-nowrap ${due.overdue ? 'text-danger font-medium' : 'text-text-secondary'}`}>
                    {due.text}
                  </span>
                )}
              </div>
            </div>

            {task.description && (
              <InlineMarkdown text={task.description} className="text-[12px] text-text-tertiary block truncate mt-0.5" />
            )}

            {(labels.length > 0 || task.recurrence_rule || subtasks.length > 0) && (
              <div className="flex items-center gap-2 mt-1 flex-wrap">
                {task.recurrence_rule && (
                  <span className="text-[11px] text-text-tertiary flex items-center gap-0.5">
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M17 1l4 4-4 4" /><path d="M3 11V9a4 4 0 0 1 4-4h14" />
                      <path d="M7 23l-4-4 4-4" /><path d="M21 13v2a4 4 0 0 1-4 4H3" />
                    </svg>
                    {task.recurrence_rule}
                  </span>
                )}
                {subtasks.length > 0 && (
                  <span className="text-[11px] text-text-tertiary flex items-center gap-1">
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                      <path d="M9 11l3 3L22 4" /><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
                    </svg>
                    {subtasksDone}/{subtasks.length}
                  </span>
                )}
                {labels.map((label) => (
                  <span
                    key={label.id}
                    className="text-[11px] px-2 py-0.5 rounded-full font-medium"
                    style={{
                      backgroundColor: (label.colour || COLORS.gray) + '1F',
                      color: 'var(--color-text-primary)',
                    }}
                  >
                    {label.name}
                  </span>
                ))}
              </div>
            )}
          </button>
        </div>
      </motion.div>
    </div>
  )
}
