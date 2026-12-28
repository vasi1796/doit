import { useState } from 'react'
import { usePopover } from '../../hooks/usePopover'
import { Popover, PickerTrigger } from './Popover'
import { formatDisplayTime } from '../../utils/date'

const HOURS = Array.from({ length: 12 }, (_, i) => i + 1)
const MINUTES = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]

interface TimePickerProps {
  value: string
  onChange: (time: string) => void
  onClear?: () => void
}

export function TimePicker({ value, onChange, onClear }: TimePickerProps) {
  const { open, pos, triggerRef, toggle, close } = usePopover({ contentWidth: 320, contentHeight: 430 })

  const parsed = value ? value.split(':').map(Number) : [9, 0]
  const [selHour, setSelHour] = useState(parsed[0] > 12 ? parsed[0] - 12 : parsed[0] || 12)
  const [selMin, setSelMin] = useState(parsed[1] || 0)
  const [selAmPm, setSelAmPm] = useState(parsed[0] >= 12 ? 'PM' : 'AM')
  const [prevValue, setPrevValue] = useState(value)

  if (value !== prevValue) {
    setPrevValue(value)
    const p = value ? value.split(':').map(Number) : [9, 0]
    setSelHour(p[0] > 12 ? p[0] - 12 : p[0] || 12)
    setSelMin(p[1] || 0)
    setSelAmPm(p[0] >= 12 ? 'PM' : 'AM')
  }

  const applyTime = (h: number, m: number, ampm: string) => {
    let hour24 = h
    if (ampm === 'PM' && h !== 12) hour24 = h + 12
    if (ampm === 'AM' && h === 12) hour24 = 0
    const timeStr = `${hour24.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`
    onChange(timeStr)
  }

  return (
    <>
      <PickerTrigger
        triggerRef={triggerRef}
        onClick={toggle}
        active={!!value}
        label={value ? formatDisplayTime(value) : 'Time'}
        onClear={onClear}
        clearLabel="Clear time"
        icon={
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
          </svg>
        }
      />

      {open && (
        <Popover pos={pos} label="Choose time" onClose={close} className="p-3 w-[312px] max-w-[calc(100vw-16px)] max-h-[calc(100dvh-16px)] overflow-y-auto">
            <div className="flex gap-2 mb-3">
              <div className="flex-1">
                <p className="text-[10px] text-text-tertiary font-semibold uppercase tracking-wider mb-1">Hour</p>
                <div className="grid grid-cols-4 gap-1">
                  {HOURS.map(h => (
                    <button
                      key={h}
                      type="button"
                      onClick={() => { setSelHour(h); applyTime(h, selMin, selAmPm) }}
                      className={`min-h-11 py-1.5 rounded-[8px] text-[13px] font-medium transition-colors ${
                        selHour === h ? 'bg-accent text-bg' : 'hover:bg-bg-secondary text-text-primary'
                      }`}
                    >
                      {h}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="mb-3">
              <p className="text-[10px] text-text-tertiary font-semibold uppercase tracking-wider mb-1">Minute</p>
              <div className="grid grid-cols-6 gap-1">
                {MINUTES.map(m => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => { setSelMin(m); applyTime(selHour, m, selAmPm) }}
                    className={`min-h-11 py-1.5 rounded-[8px] text-[13px] font-medium transition-colors ${
                      selMin === m ? 'bg-accent text-bg' : 'hover:bg-bg-secondary text-text-primary'
                    }`}
                  >
                    {m.toString().padStart(2, '0')}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex gap-1">
              {['AM', 'PM'].map(p => (
                <button
                  key={p}
                  type="button"
                  onClick={() => { setSelAmPm(p); applyTime(selHour, selMin, p) }}
                  className={`flex-1 min-h-11 py-2 rounded-[8px] text-[13px] font-semibold transition-colors ${
                    selAmPm === p ? 'bg-accent text-bg' : 'hover:bg-bg-secondary text-text-primary'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => close()}
              className="w-full mt-2 min-h-11 py-2 text-[13px] font-semibold text-accent hover:bg-accent-light rounded-[8px] transition-colors"
            >
              Done
            </button>
        </Popover>
      )}
    </>
  )
}
