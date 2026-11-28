import { useEffect, useState } from 'react'

/**
 * A value that follows `value` once it has stopped changing for `ms` (while a note is typed into, say), so what is
 * worked out from it is not redone on every key. A new `key` (another note) takes the new value at once.
 */
/** How long typing must pause before the side panel, the status bar and the sidebar's counts catch up. */
export const SETTLE_MS = 250

export function useSettled<T>(value: T, ms: number, key?: unknown): T {
  const [settled, setSettled] = useState(value)
  const [settledFor, setSettledFor] = useState(key)
  const fresh = settledFor !== key
  if (fresh) {
    setSettledFor(key)
    setSettled(value)
  }
  useEffect(() => {
    if (Object.is(settled, value)) return
    const timer = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(timer)
  }, [value, settled, ms])
  return fresh ? value : settled
}
