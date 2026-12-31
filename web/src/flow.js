// The flat view's geometry, computed from the stage size. Every connector is one
// straight horizontal or vertical segment in the clear space between boxes.
import { blockedAt, route } from './model.js'
import { isBlocked, isTraffic } from './lib.js'

const box = (x, y, w, h) => ({ x, y, w, h, r: x + w, b: y + h, cx: x + w / 2, cy: y + h / 2 })

// Where each zone and component sits on a stage of w by h.
export function geometry(w, h, roomy, idle) {
  // The column keeps a readable card width when the dock narrows the stage.
  const colW = Math.round(Math.max(w * (roomy ? 0.25 : 0.27), Math.min(roomy ? 360 : 344, w * 0.32)))
  const gwL = colW + 4 + Math.round(Math.max(54, w * 0.05))
  const destL = Math.round(Math.min(w * 0.76, w - Math.min(262, w * 0.25)))
  const gwR = destL - Math.round(Math.max(46, w * 0.045))
  const short = h < 620 // a bottom dock: titles and chips only
  const gwBottom = Math.round(h * (short ? 0.665 : 0.695))
  // The way round agentgateway: a call that bypasses it is drawn along here.
  const egTop = gwBottom + (short ? 34 : 42)
  const gwW = gwR - gwL
  const top = 10
  const zones = {
    substrate: box(10, top, colW, h - top - 10),
    gateway: box(gwL, top, gwW, gwBottom - top),
    dest: box(destL, top, w - destL - 10, gwBottom - top),
    egress: box(gwL, egTop, w - gwL - 10, h - egTop - 10),
  }
  // agentgateway: a rail of three checks on the left, the check's card beside it.
  const gap = short ? 8 : roomy ? 11 : 14
  const first = top + (short ? 54 : 60)
  const cardH = Math.floor((gwBottom - first - gap - 2 * gap) / 3)
  const rail = { x: gwL + 36 }
  // Auth has the most to list and Guard the least, so a skin shares by that.
  const share = roomy ? [1.12, 0.96, 0.92].map((f) => Math.floor(cardH * f)) : [cardH, cardH, cardH]
  const stage = (i) => box(gwL + 72, first + share.slice(0, i).reduce((a, b) => a + b + gap, 0), gwW - 86, share[i])
  // Destinations share the zone by how much each has to list.
  const room = gwBottom - top - 54 - 10 - 2 * 10
  const heights = (roomy ? (idle ? [0.52, 0.2, 0.28] : [0.4, 0.22, 0.38]) : [0.36, 0.22, 0.42]).map((f) => Math.floor(room * f))
  const dest = (i) => box(destL + 10, top + 54 + heights.slice(0, i).reduce((a, b) => a + b + 10, 0), w - destL - 30, heights[i])
  const egHead = roomy && !short ? 46 : 36
  const egH = Math.min(96, Math.floor((zones.egress.h - egHead - 12 - 10) / 2))
  const nodes = {
    auth: stage(0), inject: stage(1), guard: stage(2),
    mcp: dest(0), a2a: dest(1), llm: dest(2),
    allow: box(gwL + 72, egTop + egHead, gwW - 86, egH),
    block: box(gwL + 72, egTop + egHead + 10 + egH, gwW - 86, egH),
    // External APIs share the top and bottom edges of the two egress rows.
    ext: box(destL + 10, egTop + egHead, w - destL - 30, 2 * egH + 10),
  }
  return { w, h, zones, nodes, rail, short, corridor: (gwBottom + egTop) / 2 }
}

// The architectural connectors, as an SVG path and where it ends. Everything
// that leaves the sandboxes leaves from one junction level with the Running
// section of the column, so nothing appears to come from a suspended or idle
// agent: up or across to agentgateway, down to atenet-egress.
export function connectors({ zones, nodes, rail }, [top, bottom] = []) {
  // Into Destinations a connector stops at the panel's edge.
  const straight = (x1, n) => ({ d: `M${x1},${n.cy}H${zones.dest.x - 1}`, x: zones.dest.x, y: n.cy })
  const jx = zones.substrate.r + 18
  // Level with Auth / JWT, unless that falls outside the Running section.
  const level = Math.round(nodes.auth.cy)
  const y = top == null ? level : Math.min(Math.max(level, top + 14), Math.max(top + 14, bottom - 4))
  const fromPool = (n) => ({ d: `M${zones.substrate.r},${y}H${jx}V${n.cy}H${n.x}`, x: n.x, y: n.cy })
  return {
    // Painted in this order, so the shared trunk reads grey under a red branch.
    block: fromPool(nodes.block),
    allow: fromPool(nodes.allow),
    gw: fromPool({ x: rail.x - 18, cy: nodes.auth.cy }),
    mcp: straight(zones.gateway.r, nodes.mcp),
    a2a: straight(zones.gateway.r, nodes.a2a),
    llm: straight(zones.gateway.r, nodes.llm),
    ext: { d: `M${nodes.allow.r},${nodes.allow.cy}H${nodes.ext.x}`, x: nodes.ext.x, y: nodes.allow.cy },
    junction: { x: jx, y },
  }
}

// Where an event's traffic ends up: a component on the stage.
export function destOf(e) {
  if (!isTraffic(e)) return ''
  if (e.hop.startsWith('sandbox>egress')) return isBlocked(e) ? 'block' : 'allow'
  if (e.flowType === 'cred') return 'provider'
  if (e.stage === 'identity' || e.flowType === 'identity') return e.issuerType === 'signin' ? 'kc' : 'idp'
  if (route(e).lane !== 'gateway') return ''
  if (isBlocked(e)) return blockedAt(e)
  return e.flowType === 'a2a' ? 'a2a' : e.flowType === 'llm' ? 'llm' : 'mcp'
}
