import { motion, useReducedMotion } from 'framer-motion'

export function TaskLoadingScreen() {
  const reduceMotion = useReducedMotion()
  return (
    <motion.div
      className="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-bg bg-[radial-gradient(circle_at_50%_42%,var(--color-accent-light),transparent_23rem)]"
      exit={{ opacity: 0 }}
      transition={{ duration: reduceMotion ? 0 : 0.18 }}
    >
      <div className="flex flex-col items-center">
        <div
          aria-hidden="true"
          className="loading-mark relative grid size-20 place-items-center rounded-[22px] bg-linear-to-br from-accent to-accent-hover text-white shadow-fab"
        >
          <svg width="50" height="50" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="24" cy="24" r="20" opacity="0.25" />
            <circle className="loading-ring" cx="24" cy="24" r="20" transform="rotate(-90 24 24)" pathLength="1" />
            <path className="loading-tick" d="M15 24l6 6 12-13" pathLength="1" />
          </svg>
        </div>
        <h1 className="mt-5 text-[32px] font-bold tracking-tight">DoIt</h1>
        <p role="status" className="mt-1 text-[15px] text-text-secondary">Loading tasks…</p>
      </div>
    </motion.div>
  )
}
