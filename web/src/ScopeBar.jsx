// What a dock tab is narrowed to, one chip each. A click in a tab adds a chip
// and leaves you on the tab; going anywhere else is a link of its own.
import IdDot from './Identity.jsx'

const Chip = ({ kind, id, name, dot, onClear }) => (
  <span className="chip-scope" data-chip={id}>
    {kind}: {dot && <IdDot name={name} />}<b>{name}</b>
    <button aria-label={`Clear ${kind} filter ${name}`} title="Clear this filter" onClick={onClear}>×</button>
  </span>
)

export default function ScopeBar({ scope }) {
  const { agent, server, tool, trace } = scope
  if (!agent && !server && !trace) return null
  return (
    <div className="scopebar" role="status" aria-label="Filtered to">
      {agent && (
        <>
          <Chip kind="Agent" id="agent" name={agent} dot onClear={scope.clearAgent} />
          <button className="link open-activity" onClick={() => scope.openActivity(agent)}>Open in Activity</button>
        </>
      )}
      {server && <Chip kind="MCP" id="server" name={tool ? `${server} · ${tool}` : server} onClear={scope.clearServer} />}
      {trace && (
        <>
          <Chip kind="Trace" id="trace" name={trace.slice(0, 12)} onClear={scope.clearTrace} />
          <button className="link open-inspector" onClick={scope.openInspector}>Open in Inspector</button>
        </>
      )}
    </div>
  )
}
