import { useState } from 'react'
import * as operations from '../../db/operations'
import { useToast } from '../../hooks/useToast'
import { ColorSwatchRow } from './ColorSwatchRow'
import type { Label } from '../../api/types'
import { PRESET_COLORS, COLORS } from '../../constants'

interface LabelPickerProps {
  allLabels: Label[]
  attachedIds: Set<string>
  taskId: string
}

export function LabelPicker({ allLabels, attachedIds, taskId }: LabelPickerProps) {
  const { toast } = useToast()
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [newColour, setNewColour] = useState<string>(PRESET_COLORS[0])

  const handleToggle = async (label: Label) => {
    try {
      if (attachedIds.has(label.id)) {
        await operations.removeLabel(taskId, label.id)
      } else {
        await operations.addLabel(taskId, label.id)
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error')
    }
  }

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newName.trim()) return
    try {
      await operations.createLabel({ name: newName.trim(), colour: newColour, position: Date.now().toString() })
      setNewName('')
      setCreating(false)
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error')
    }
  }

  return (
    <div className="space-y-1">
      {allLabels.map((label) => (
        <button
          key={label.id}
          type="button"
          onClick={() => handleToggle(label)}
          className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[10px] hover:bg-bg-secondary transition-colors min-h-11 min-w-11 text-text-primary"
        >
          <span
            className="w-3 h-3 rounded-full shrink-0"
            style={{ backgroundColor: label.colour || COLORS.gray }}
          />
          <span className="text-sm flex-1 text-left">{label.name}</span>
          {attachedIds.has(label.id) && (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" className="text-accent">
              <path d="m5 12 5 5L20 7" />
            </svg>
          )}
        </button>
      ))}

      {creating ? (
        <form onSubmit={handleCreate} className="flex items-center gap-2 px-2 py-1.5">
          <ColorSwatchRow value={newColour} onChange={setNewColour} size={16} />
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Label name"
            className="flex-1 text-[16px] outline-none border-b border-separator py-1 bg-transparent text-text-primary placeholder:text-text-tertiary"
            // eslint-disable-next-line jsx-a11y/no-autofocus
            autoFocus
          />
          <button type="submit" className="text-accent text-sm font-semibold">Add</button>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="w-full text-left px-2 py-1.5 text-sm text-accent hover:bg-accent-light rounded-[10px] min-h-11 min-w-11 transition-colors"
        >
          + Create label
        </button>
      )}
    </div>
  )
}
