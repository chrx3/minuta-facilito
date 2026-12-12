import type { Transition, Variants } from 'motion/react'

// Same curve as --ease-out in tokens.css: fast start, soft landing.
export const EASE_OUT = [0.22, 1, 0.36, 1] as const

export const enter: Transition = { duration: 0.22, ease: EASE_OUT }
export const exit: Transition = { duration: 0.12, ease: EASE_OUT }

// Whole-view transition: quick fade and short rise in, quicker fade out.
export const viewVariants: Variants = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0, transition: enter },
  exit: { opacity: 0, y: -4, transition: exit },
}

// Lists that appear as a list get a short stagger by index, capped so long lists never feel slow.
// Use with custom={index}; items added later play the same entrance.
export const itemVariants: Variants = {
  initial: { opacity: 0, y: 8 },
  animate: (index: number = 0) => ({ opacity: 1, y: 0, transition: { ...enter, delay: Math.min(index, 8) * 0.04 } }),
  exit: { opacity: 0, transition: exit },
}
