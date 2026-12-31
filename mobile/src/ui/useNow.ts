import { useEffect, useState } from 'react'

/** The time, refreshed every so often, so "2 min ago" does not go stale on an open screen. */
export function useNow(everyMs = 30000): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs)
    return () => clearInterval(t)
  }, [everyMs])
  return now
}
