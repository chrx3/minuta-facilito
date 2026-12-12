import { useState } from 'react'
import { AnimatePresence, motion, type Variants } from 'motion/react'
import { EASE_OUT } from '../../lib/motion'

const SHIFT = 8

// Digits roll up when the number grows and down when it shrinks.
const variants: Variants = {
  enter: (dir: number) => ({ opacity: 0, y: dir * SHIFT, filter: 'blur(2px)' }),
  center: { opacity: 1, y: 0, filter: 'blur(0px)' },
  exit: (dir: number) => ({ opacity: 0, y: -dir * SHIFT, filter: 'blur(2px)' }),
}

export function AnimatedCount({ value, className = 'count' }: { value: number; className?: string }) {
  // Remember the previous value during render (React's "adjust state on prop change" pattern) to know which way to roll.
  const [previous, setPrevious] = useState(value)
  const [direction, setDirection] = useState(1)
  if (value !== previous) {
    setDirection(value > previous ? 1 : -1)
    setPrevious(value)
  }

  return (
    <span className={className}>
      <AnimatePresence mode="popLayout" initial={false} custom={direction}>
        <motion.span
          key={value}
          custom={direction}
          variants={variants}
          initial="enter"
          animate="center"
          exit="exit"
          transition={{ duration: 0.2, ease: EASE_OUT }}
        >
          {value}
        </motion.span>
      </AnimatePresence>
    </span>
  )
}
