import type { Agent } from './model'

const CLUSTER_B = new Set(['fraud-screener', 'ticket-router'])

/** The same assignment as the web app's simulated finance fleet. */
export function sampleInstance(name: string): string {
  return CLUSTER_B.has(name) ? 'cluster-b' : 'cluster-a'
}

export interface InstanceGroup {
  instance: string
  agents: Agent[]
  nameClash: boolean
}

export function groupInstances(agents: Agent[], all: Agent[] = agents): InstanceGroup[] {
  const by = new Map<string, Agent[]>()
  for (const a of agents) {
    const key = a.kagentInstance ?? 'default'
    if (!by.has(key)) by.set(key, [])
    by.get(key)!.push(a)
  }
  return [...by].sort(([a], [b]) => a.localeCompare(b)).map(([instance, members]) => ({
    instance,
    agents: members,
    nameClash: members.some((a) => all.some((b) => b.kagentInstance !== a.kagentInstance && b.namespace === a.namespace && b.name === a.name)),
  }))
}
