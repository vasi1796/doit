import { useCallback, useImperativeHandle, useRef, useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { MarkdownEditor } from '../common/MarkdownEditor'
import * as operations from '../../db/operations'
import { useReturnFocus } from '../../hooks/useReturnFocus'
import { useToast } from '../../hooks/useToast'
import { PriorityPicker } from '../common/PriorityPicker'
import { DatePicker } from '../common/DatePicker'
import { TimePicker } from '../common/TimePicker'
import { RecurrencePicker } from '../common/RecurrencePicker'
import { ListSelect } from '../common/ListSelect'
import { InlineLabelCreator } from '../common/InlineLabelCreator'
import type { List, Label, Priority } from '../../api/types'
import { COLORS } from '../../constants'

interface QuickAddProps {
  ref?: React.Ref<{ focus: () => void }>
  listId?: string
  dueDate?: string
  labelId?: string
  lists?: List[]
  labels?: Label[]
  onCreated?: () => void
  initialExpanded?: boolean
}

function newDraft({ listId = '', dueDate = '', labelId }: QuickAddProps) {
  return {
    title: '',
    description: '',
    priority: 0 as Priority,
    dueDate,
    dueTime: '',
    recurrence: '',
    selectedListId: listId,
    selectedLabelIds: labelId ? [labelId] : [],
  }
}

export function QuickAdd(props: QuickAddProps) {
  const { ref, listId, lists, labels, onCreated, initialExpanded } = props
  const { toast } = useToast()
  const [draft, setDraft] = useState(() => newDraft(props))
  const { title, description, priority, dueDate, dueTime, recurrence, selectedListId, selectedLabelIds } = draft
  const [expanded, setExpanded] = useState(initialExpanded ?? false)
  const [submitting, setSubmitting] = useState(false)
  const [creatingLabel, setCreatingLabel] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const { triggerRef, requestFocus } = useReturnFocus()

  // AnimatePresence waits for the old control to exit before mounting its
  // replacement. Focus the new control when it exists, even with reduced motion.
  const focusTitle = useCallback((input: HTMLInputElement | null) => {
    inputRef.current = input
    input?.focus()
  }, [])

  useImperativeHandle(ref, () => ({
    focus() {
      setExpanded(true)
      inputRef.current?.focus()
    },
  }), [])

  function change(fields: Partial<typeof draft>) {
    setDraft(previous => ({ ...previous, ...fields }))
  }

  function resetForm() {
    setDraft(newDraft(props))
    setCreatingLabel(false)
  }

  function cancel() {
    resetForm()
    if (!initialExpanded) requestFocus()
    setExpanded(false)
    if (initialExpanded) onCreated?.()
  }

  const handleSubmit = async () => {
    const trimmed = title.trim()
    if (!trimmed) {
      toast('Task title is required', 'error')
      inputRef.current?.focus()
      return
    }
    if (submitting) return

    setSubmitting(true)
    try {
      await operations.createTask({
        title: trimmed,
        description: description.trim() || undefined,
        priority,
        due_date: dueDate || undefined,
        due_time: dueTime || undefined,
        list_id: selectedListId || undefined,
        position: Date.now().toString(),
      }, { recurrenceRule: recurrence, labelIds: selectedLabelIds })

      resetForm()
      toast('Task created', 'success')
      if (onCreated) {
        onCreated()
      } else {
        inputRef.current?.focus()
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to create task', 'error')
    } finally {
      setSubmitting(false)
    }
  }

  function toggleLabel(id: string) {
    setDraft(previous => {
      const ids = previous.selectedLabelIds
      return {
        ...previous,
        selectedLabelIds: ids.includes(id) ? ids.filter(label => label !== id) : [...ids, id],
      }
    })
  }

  return (
    <AnimatePresence mode="wait" initial={false}>
      {!expanded ? (
        <motion.button
          key="collapsed"
          type="button"
          ref={triggerRef}
          onClick={() => setExpanded(true)}
          className="mx-4 my-3 flex items-center gap-3 px-4 py-3 rounded-[14px] bg-bg-secondary hover:bg-bg-tertiary transition-colors text-[15px] text-text-secondary w-[calc(100%-32px)]"
          initial={{ opacity: 0, scale: 0.97 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.97 }}
          transition={{ duration: 0.15 }}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="text-accent">
            <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
          </svg>
          New task...
        </motion.button>
      ) : (
        <motion.div
          key="expanded"
          className="mx-4 my-3 bg-bg-elevated rounded-[14px] shadow-popover border border-separator overflow-hidden"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: 'auto' }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: 0.2, ease: 'easeOut' }}
        >
          <div className="flex items-center justify-between px-4 py-2 border-b border-separator">
            <button
              type="button"
              onClick={cancel}
              className="text-sm text-text-secondary hover:text-text-primary min-h-11 min-w-11 px-1 transition-colors"
            >
              Cancel
            </button>
            <span className="text-sm font-semibold text-text-primary">New Task</span>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={!title.trim() || submitting}
              className="text-sm font-semibold text-accent min-h-11 min-w-11 px-1 disabled:opacity-30"
            >
              {submitting ? 'Adding…' : 'Add'}
            </button>
          </div>

          <div className="px-4 pt-3 pb-1">
            <input
              ref={focusTitle}
              type="text"
              value={title}
              onChange={e => change({ title: e.target.value })}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing) {
                  e.stopPropagation()
                  return
                }
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  cancel()
                } else if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  handleSubmit()
                }
              }}
              placeholder="Task name"
              aria-label="Task name"
              className="w-full text-[17px] font-medium outline-none bg-transparent text-text-primary placeholder:text-text-tertiary"
            />
          </div>

          <div className="px-4 pb-3">
            <MarkdownEditor
              value={description}
              onChange={description => change({ description })}
              placeholder="Notes"
              minHeight="48px"
            />
          </div>

          <div className="border-t border-separator">
            <div className="flex items-center px-1 border-b border-separator">
              <DatePicker value={dueDate} onChange={dueDate => change({ dueDate })} onClear={() => change({ dueDate: '' })} />
              <TimePicker value={dueTime} onChange={dueTime => change({ dueTime })} onClear={() => change({ dueTime: '' })} />
            </div>

            <div className="flex items-center px-1 border-b border-separator">
              <RecurrencePicker value={recurrence} onChange={recurrence => change({ recurrence })} />
              {lists && !listId && (
                <ListSelect
                  value={selectedListId}
                  lists={lists}
                  onChange={selectedListId => change({ selectedListId })}
                />
              )}
            </div>

            <div className="px-4 py-2.5 border-b border-separator">
              <p className="text-[11px] text-text-tertiary font-semibold uppercase tracking-wider mb-1.5">Priority</p>
              <PriorityPicker value={priority} onChange={priority => change({ priority })} compact />
            </div>

            {labels && (
              <div className="px-4 py-2.5 flex flex-wrap gap-1.5 items-center">
                {labels.map((label) => {
                  const selected = selectedLabelIds.includes(label.id)
                  return (
                    <button
                      key={label.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleLabel(label.id)}
                      className={`text-[12px] px-2.5 py-1 rounded-full font-medium transition-all ${
                        selected ? 'ring-1 ring-offset-1' : 'opacity-40 hover:opacity-70'
                      }`}
                      style={{
                        backgroundColor: (label.colour || COLORS.gray) + (selected ? '2B' : '14'),
                        color: 'var(--color-text-primary)',
                      }}
                    >
                      {selected && '✓ '}{label.name}
                    </button>
                  )
                })}
                {creatingLabel ? (
                  <InlineLabelCreator
                    onCreated={(labelId) => {
                      toggleLabel(labelId)
                      setCreatingLabel(false)
                    }}
                    onCancel={() => setCreatingLabel(false)}
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setCreatingLabel(true)}
                    className="text-[12px] px-2.5 py-1 rounded-full font-medium text-accent bg-accent-light hover:bg-accent-medium transition-all"
                  >
                    + New
                  </button>
                )}
              </div>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
