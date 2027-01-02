import AsyncStorage from '@react-native-async-storage/async-storage'
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { EMPTY_AGENT_FILTER, parseAgentFilter, type AgentFilterState } from './shared/agent-filters'

const KEY = 'agent-filters'

interface AgentFilters {
  filter: AgentFilterState
  setFilter: (next: AgentFilterState | ((cur: AgentFilterState) => AgentFilterState)) => void
}

const Ctx = createContext<AgentFilters | null>(null)

/** The agent filter, shared by the Agents list and the other views, and kept between launches. */
export function AgentFilterProvider({ children }: { children: ReactNode }) {
  const [filter, setState] = useState<AgentFilterState>(EMPTY_AGENT_FILTER)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    AsyncStorage.getItem(KEY).then((raw) => { setState(parseAgentFilter(raw)); setLoaded(true) }).catch(() => setLoaded(true))
  }, [])
  const setFilter = useCallback((next: AgentFilterState | ((cur: AgentFilterState) => AgentFilterState)) => {
    setState((cur) => {
      const value = typeof next === 'function' ? next(cur) : next
      AsyncStorage.setItem(KEY, JSON.stringify(value)).catch(() => {})
      return value
    })
  }, [])
  const value = useMemo(() => ({ filter, setFilter }), [filter, setFilter])
  // Hold the children until the saved filter is read, so a filtered list does not flash unfiltered.
  if (!loaded) return null
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useAgentFilter(): AgentFilters {
  const s = useContext(Ctx)
  if (!s) throw new Error('useAgentFilter outside AgentFilterProvider')
  return s
}
