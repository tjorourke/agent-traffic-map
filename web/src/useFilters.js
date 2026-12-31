import { useEffect, useState } from 'react'
import { NO_FILTERS, TOP_CHOICES } from './model.js'

const KEY = 'afv-filters'
const stored = () => {
  try {
    const f = { ...NO_FILTERS, ...JSON.parse(localStorage.getItem(KEY)) }
    return TOP_CHOICES.includes(f.top) ? f : { ...f, top: NO_FILTERS.top }
  } catch { return NO_FILTERS }
}

export default function useFilters() {
  const [filters, set] = useState(stored)
  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(filters)) } catch { /* private browsing */ }
  }, [filters])
  return {
    filters,
    setFilter: (k, v) => set((f) => ({ ...f, [k]: v })),
    clearFilters: () => set((f) => ({ ...NO_FILTERS, top: f.top })),
  }
}
