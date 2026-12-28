import { useState } from 'react'
import { useNavigate } from 'react-router'
import { motion, AnimatePresence } from 'framer-motion'
import {
  DndContext,
  closestCenter,
  PointerSensor,
  TouchSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import { SortableContext, verticalListSortingStrategy, sortableKeyboardCoordinates } from '@dnd-kit/sortable'
import { computeDropPosition, healMissingPositions } from '../../utils/reorder'
import * as operations from '../../db/operations'
import { signOut } from '../../session'
import type { TaskCounts } from '../../hooks/useLayoutContext'
import { useToast } from '../../hooks/useToast'
import { ConfirmDialog } from '../common/ConfirmDialog'
import { ContextMenu } from '../common/ContextMenu'
import { EditNameColourDialog } from '../common/EditNameColourDialog'
import { LONG_PRESS_MS } from '../../hooks/useLongPress'
import { SyncStatus } from '../common/SyncStatus'
import { CalendarFeedLink } from '../common/CalendarFeedLink'
import { ColorSwatchRow } from '../common/ColorSwatchRow'
import { ThemeToggle } from '../common/ThemeToggle'
import { NavItem } from './NavItem'
import { NotificationToggle } from './NotificationToggle'
import { SortableEntityRow } from './SidebarEntityRow'
import type { List, Label } from '../../api/types'
import { PRESET_COLORS } from '../../constants'

const NAV_ITEMS = [
  { to: '/inbox', label: 'Inbox', icon: 'M22 12h-6l-2 3h-4l-2-3H2M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z' },
  { to: '/today', label: 'Today', icon: 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z' },
  { to: '/upcoming', label: 'Upcoming', icon: 'M13 17l5-5-5-5M6 17l5-5-5-5' },
  { to: '/matrix', label: 'Matrix', icon: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z' },
  { to: '/calendar', label: 'Calendar', icon: 'M8 2v4M16 2v4M3 10h18M21 6v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z' },
]

const BOTTOM_ITEMS = [
  { to: '/completed', label: 'Completed', icon: 'M9 12l2 2 4-4m6 2a9 9 0 1 1-18 0 9 9 0 0 1 18 0z' },
  { to: '/trash', label: 'Trash', icon: 'M19 7l-.867 12.142A2 2 0 0 1 16.138 21H7.862a2 2 0 0 1-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v3M4 7h16' },
]

type EntityKind = 'list' | 'label'
type Entity = { kind: EntityKind; id: string; name: string; colour?: string }
type Point = { x: number; y: number }
type SidebarAction =
  | { type: 'menu'; entity: Entity; position: Point }
  | { type: 'edit' | 'delete'; entity: Entity }

const update = { list: operations.updateList, label: operations.updateLabel }

export interface SidebarProps {
  lists: List[]
  labels: Label[]
  taskCounts: TaskCounts
  onSearchOpen: () => void
}

export function Sidebar({ lists, labels, taskCounts, onSearchOpen }: SidebarProps) {
  const { toast } = useToast()
  const navigate = useNavigate()
  const [addingList, setAddingList] = useState(false)
  const [newListName, setNewListName] = useState('')
  const [newListColour, setNewListColour] = useState<string>(PRESET_COLORS[0])
  const [labelsCollapsed, setLabelsCollapsed] = useState(false)
  const [action, setAction] = useState<SidebarAction | null>(null)

  function rowActions(kind: EntityKind, { id, name, colour }: List | Label) {
    const entity = { kind, id, name, colour }
    return {
      onDelete: () => setAction({ type: 'delete', entity }),
      onOpenMenu: (position: Point) => setAction({ type: 'menu', entity, position }),
    }
  }

  const pointerSensor = useSensor(PointerSensor, {
    activationConstraint: { distance: 8 },
  })
  const touchSensor = useSensor(TouchSensor, {
    activationConstraint: { delay: LONG_PRESS_MS, tolerance: 5 },
  })
  const keyboardSensor = useSensor(KeyboardSensor, {
    coordinateGetter: sortableKeyboardCoordinates,
  })
  const sensors = useSensors(pointerSensor, touchSensor, keyboardSensor)

  function handleDrop(kind: EntityKind, { active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return
    const id = String(active.id)
    function savePosition(itemId: string, position: string) {
      update[kind](itemId, { position }).catch((err: unknown) => {
        toast(err instanceof Error ? err.message : 'Failed to reorder', 'error')
      })
    }
    // Legacy labels may lack positions. Preserve their displayed order before
    // computing the drop, skipping the row about to receive its new position.
    const rows = kind === 'list' ? lists : healMissingPositions(labels, savePosition, id)
    const position = computeDropPosition(rows, id, String(over.id))
    if (position) savePosition(id, position)
  }

  async function handleEditSave(changes: { name?: string; colour?: string }) {
    if (action?.type !== 'edit') return
    const { kind, id } = action.entity
    setAction(null)
    if (Object.keys(changes).length === 0) return
    try {
      await update[kind](id, changes)
      toast(kind === 'list' ? 'List updated' : 'Label updated', 'success')
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to update', 'error')
    }
  }

  async function confirmDelete() {
    if (action?.type !== 'delete') return
    const { kind, id } = action.entity
    setAction(null)
    try {
      if (kind === 'list') await operations.deleteList(id)
      else await operations.deleteLabel(id)
      toast(kind === 'list' ? 'List deleted' : 'Label deleted', 'success')
      navigate('/inbox')
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to delete', 'error')
    }
  }

  const handleCreateList = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newListName.trim()) return
    try {
      await operations.createList({
        name: newListName.trim(),
        colour: newListColour,
        position: Date.now().toString(),
      })
      setNewListName('')
      setAddingList(false)
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error')
    }
  }

  return (
    <aside
      className="frosted-sidebar h-screen border-r border-separator flex flex-col shrink-0 overflow-y-auto pb-[60px] md:pb-0"
      style={{ width: 'var(--sidebar-width)' }}
    >
      {/* App title */}
      <div className="px-5 pt-5 pb-2 flex items-center gap-3">
        <div
          className="w-7 h-7 rounded-[6px] bg-accent flex items-center justify-center text-white font-bold text-[14px]"
          aria-hidden="true"
        >
          D
        </div>
        <h1 className="text-[20px] font-semibold text-text-primary tracking-tight">DoIt</h1>
      </div>

      {/* Search */}
      <div className="px-3 mt-3 mb-2">
        <button
          type="button"
          onClick={onSearchOpen}
          className="flex items-center gap-2 px-3 min-h-[36px] w-full rounded-[6px] bg-bg-tertiary hover:bg-separator-opaque text-[13px] text-text-tertiary transition-colors"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <span className="flex-1 text-left">Search</span>
          <kbd className="hidden md:inline-block font-mono text-[11px] text-text-quaternary bg-bg border border-separator rounded px-1.5 py-px">⌘K</kbd>
        </button>
      </div>

      {/* Smart lists */}
      <nav aria-label="Views" className="px-2 space-y-0.5">
        {NAV_ITEMS.map((item) => {
          const countMap: Record<string, number> = {
            '/inbox': taskCounts.inbox,
            '/today': taskCounts.today,
            '/upcoming': taskCounts.upcoming,
          }
          return (
            <NavItem
              key={item.to}
              {...item}
              count={countMap[item.to]}
              badgeTone={item.to === '/today' && taskCounts.today > 0 ? 'danger' : 'default'}
            />
          )
        })}
      </nav>

      {/* Divider */}
      <div className="mx-5 my-3 border-t border-separator" />

      {/* User lists */}
      <div className="px-2 flex-1">
        <div className="flex items-center justify-between px-3 mb-1">
          <p className="text-[11px] font-semibold text-text-tertiary uppercase tracking-wider">Lists</p>
          <button
            type="button"
            onClick={() => setAddingList(!addingList)}
            className="w-6 h-6 flex items-center justify-center rounded-[6px] text-text-tertiary hover:text-accent hover:bg-accent-light transition-colors"
            aria-label={addingList ? 'Cancel new list' : 'New list'}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
        </div>
        <AnimatePresence initial={false}>
        {addingList && (
          <motion.form
            onSubmit={handleCreateList}
            className="mx-1 mb-2 rounded-[14px] bg-bg-elevated border border-separator shadow-card overflow-hidden"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.2, ease: 'easeOut' }}
          >
            <div className="px-3 pt-3 pb-2">
              <input
                type="text"
                value={newListName}
                onChange={(e) => setNewListName(e.target.value)}
                placeholder="List name"
                className="w-full text-[16px] font-medium outline-none bg-transparent text-text-primary placeholder:text-text-tertiary"
                // eslint-disable-next-line jsx-a11y/no-autofocus
                autoFocus
              />
            </div>
            <div className="px-3 pb-2">
              <ColorSwatchRow value={newListColour} onChange={setNewListColour} />
            </div>
            <div className="flex border-t border-separator">
              <button
                type="button"
                onClick={() => { setNewListName(''); setAddingList(false) }}
                className="flex-1 text-sm text-text-secondary font-medium py-2.5 hover:bg-bg-secondary transition-colors min-h-[44px]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!newListName.trim()}
                className="flex-1 text-sm text-accent font-semibold py-2.5 hover:bg-accent-light transition-colors border-l border-separator min-h-[44px] disabled:opacity-30"
              >
                Create
              </button>
            </div>
          </motion.form>
        )}
        </AnimatePresence>
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={event => handleDrop('list', event)}
        >
          <SortableContext items={lists.map((l) => l.id)} strategy={verticalListSortingStrategy}>
            <div className="space-y-0.5">
              {lists.map((list) => (
                <SortableEntityRow
                  key={list.id}
                  id={list.id}
                  to={`/lists/${list.id}`}
                  name={list.name}
                  colour={list.colour}
                  shape="circle"
                  count={taskCounts.byList[list.id] || 0}
                  entityLabel="list"
                  {...rowActions('list', list)}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>
      </div>

      {/* Labels */}
      {labels.length > 0 && (
        <div className="px-2 mt-2">
          <div className="mx-3 mb-2 border-t border-separator" />
          <button
            type="button"
            onClick={() => setLabelsCollapsed((v) => !v)}
            className="flex items-center gap-1.5 w-full px-3 py-1 text-[11px] font-semibold text-text-tertiary uppercase tracking-wider mb-1 hover:text-text-secondary transition-colors"
            aria-expanded={!labelsCollapsed}
            aria-controls="sidebar-labels-list"
          >
            <svg
              width="10"
              height="10"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              className={`shrink-0 transition-transform ${labelsCollapsed ? '-rotate-90' : ''}`}
              aria-hidden="true"
            >
              <polyline points="6 9 12 15 18 9" />
            </svg>
            <span>Labels</span>
          </button>
          <AnimatePresence initial={false}>
            {!labelsCollapsed && (
              <motion.div
                id="sidebar-labels-list"
                className="space-y-0.5 overflow-hidden"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.2, ease: 'easeOut' }}
              >
                <DndContext
                  sensors={sensors}
                  collisionDetection={closestCenter}
                  onDragEnd={event => handleDrop('label', event)}
                >
                  <SortableContext items={labels.map((l) => l.id)} strategy={verticalListSortingStrategy}>
                    {labels.map((label) => (
                      <SortableEntityRow
                        key={label.id}
                        id={label.id}
                        to={`/labels/${label.id}`}
                        name={label.name}
                        colour={label.colour}
                        shape="square"
                        entityLabel="label"
                        {...rowActions('label', label)}
                      />
                    ))}
                  </SortableContext>
                </DndContext>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}

      {/* Bottom section */}
      <nav aria-label="Archive" className="px-2 pb-2 space-y-0.5">
        <div className="mx-3 mb-2 border-t border-separator" />
        {BOTTOM_ITEMS.map((item) => (
          <NavItem key={item.to} {...item} />
        ))}
      </nav>

      {/* Sync status */}
      <SyncStatus />

      {/* Notification toggle */}
      <NotificationToggle />

      {/* Calendar feed */}
      <CalendarFeedLink />

      {/* Theme toggle */}
      <ThemeToggle />

      {/* Logout */}
      <div className="px-2 pb-4">
        <button
          type="button"
          onClick={async () => {
            try {
              await signOut()
            } catch (err) {
              toast(err instanceof Error ? err.message : 'Failed to sign out', 'error')
            }
          }}
          className="flex items-center gap-3 px-3 min-h-[44px] rounded-[10px] text-[13px] text-text-secondary hover:bg-black/[0.04] w-full transition-colors"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
            <polyline points="16 17 21 12 16 7" />
            <line x1="21" y1="12" x2="9" y2="12" />
          </svg>
          Sign out
        </button>
      </div>
      {action?.type === 'menu' && (
        <ContextMenu
          open
          position={action.position}
          items={[
            { label: 'Edit', onSelect: () => setAction({ type: 'edit', entity: action.entity }) },
            { label: 'Delete', danger: true, onSelect: () => setAction({ type: 'delete', entity: action.entity }) },
          ]}
          onClose={() => setAction(null)}
        />
      )}
      {action?.type === 'edit' && (
        <EditNameColourDialog
          key={action.entity.id}
          open
          title={action.entity.kind === 'list' ? 'Edit List' : 'Edit Label'}
          initialName={action.entity.name}
          initialColour={action.entity.colour ?? ''}
          onSave={handleEditSave}
          onCancel={() => setAction(null)}
        />
      )}
      {action?.type === 'delete' && (
        <ConfirmDialog
          open
          title={action.entity.kind === 'list' ? 'Delete List' : 'Delete Label'}
          message={action.entity.kind === 'list'
            ? `"${action.entity.name}" will be deleted. Tasks in this list will be moved to Inbox.`
            : `"${action.entity.name}" will be removed from all tasks.`}
          onConfirm={confirmDelete}
          onCancel={() => setAction(null)}
        />
      )}
    </aside>
  )
}
