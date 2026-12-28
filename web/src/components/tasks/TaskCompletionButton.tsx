interface TaskCompletionButtonProps {
  checked: boolean
  disabled: boolean
  onClick: () => void
  variant: 'row' | 'detail'
}

export function TaskCompletionButton({ checked, disabled, onClick, variant }: TaskCompletionButtonProps) {
  const row = variant === 'row'
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={checked ? 'Mark incomplete' : 'Mark complete'}
      className={`flex size-11 shrink-0 items-center justify-center ${
        row ? 'relative z-10 -mx-[11px] -mt-[9px] -mb-[11px]' : '-m-3'
      }`}
    >
      <span className={`rounded-full border-2 shrink-0 flex items-center justify-center transition-all duration-200 ${
        row ? 'size-[22px]' : 'size-5'
      } ${checked ? 'bg-accent border-accent scale-110' : 'border-text-quaternary hover:border-accent'}`}>
        {checked && (
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="animate-[check_0.2s_ease-out]">
            <path d="m5 12 5 5L20 7" />
          </svg>
        )}
      </span>
    </button>
  )
}
