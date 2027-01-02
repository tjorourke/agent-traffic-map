/* Moving cluster boxes and gateways on the flat Topology. Offsets are in the drawing's own units. */
const TD = (() => {
  const states = new WeakMap(), cache = new Map(), touches = new Map();
  let active = null, suppress = false, pinch = false;
  const zero = [0, 0];
  const nums = s => (String(s || '').match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) || []).map(Number);
  const parse = d => {
    const cmds = [], pts = [];
    if (/[a-zHhVvSsQqTtAaZz]/.test(d)) return null;
    for (const m of d.matchAll(/([MCL])([^MCL]*)/g)) {
      const n = nums(m[2]); cmds.push(m[1]);
      for (let i = 0; i + 1 < n.length; i += 2) pts.push([n[i], n[i + 1]]);
    }
    return pts.length ? { cmds: cmds.join(''), pts } : null;
  };
  const rect = el => {
    if (!el) return null;
    return { x: +el.getAttribute('x') || 0, y: +el.getAttribute('y') || 0, w: +el.getAttribute('width') || 0, h: +el.getAttribute('height') || 0 };
  };
  const fmt = n => String(Math.round(n * 100) / 100);
  const load = key => {
    if (cache.has(key)) return cache.get(key);
    let v = {};
    try {
      const saved = JSON.parse(localStorage.getItem(key) || '{}');
      if (saved && typeof saved === 'object' && !Array.isArray(saved))
        for (const [k, p] of Object.entries(saved)) if (Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)) v[k] = p;
    } catch { /* storage blocked or unreadable: default layout */ }
    v = Object.assign(Object.create(null), v);
    cache.set(key, v);
    return v;
  };
  const save = S => {
    try {
      if (Object.keys(S.pos).length) localStorage.setItem(S.key, JSON.stringify(S.pos));
      else localStorage.removeItem(S.key);
    } catch { /* kept for this page */ }
  };
  const keyFor = svg => {
    const m = typeof REPLAY !== 'undefined' && REPLAY ? 'replay' : isLive() ? 'live' : 'simulated';
    return 'afv5.topo-layout.v1:' + [m, m === 'simulated' ? FLEET : 'all', svg.dataset.mode === 'ns' ? 'ns' : 'agents'].join(':');
  };
  const clamp = (S, g, p) => {
    const vb = S.svg.viewBox.baseVal, b = g.bounds;
    const axis = (v, start, size, min, max) => {
      const lo = min + 1 - start, hi = max - 1 - size - start;
      if (lo > hi) return 0;
      return Math.min(hi, Math.max(lo, v));
    };
    return [axis(p[0], b.x, b.w, vb.x, vb.x + vb.width), axis(p[1], b.y, b.h, vb.y, vb.y + vb.height)];
  };

  function collect(svg) {
    const S = { svg, key: '', groups: new Map(), owner: new Map(), agents: new Map(), lines: [], marks: [], seen: new WeakSet(), changed: false, clip: null };
    S.key = keyFor(svg);
    S.pos = load(S.key);
    const add = (id, el, extra = []) => {
      const r = rect(el.querySelector(':scope > rect')); if (!r) return;
      const g = { id, el, box: r, bounds: { ...r }, members: [el] };
      S.groups.set(id, g);
      attach(g, el);
      for (const e of extra) attach(g, e);
      return g;
    };
    const attach = (g, el) => {
      if (el !== g.el) g.members.push(el);
      S.owner.set(el, g);
      el.classList.add('topodrag');
    };
    for (const el of svg.querySelectorAll(':scope > g.kagentbox')) {
      const id = el.dataset.instance, g = add('cluster:' + id, el);
      if (!g) continue;
      for (const a of svg.querySelectorAll(':scope > g[data-open^="agent:"]')) {
        const aid = a.dataset.open.slice(6), info = A[aid];
        if (aid !== 'not-an-agent' && info && String(info.instance || 'default') === id) {
          attach(g, a); S.agents.set(aid, g.id);
        }
      }
    }
    for (const el of svg.querySelectorAll(':scope > g.gwbox')) add('gateway:' + el.dataset.open.slice(8), el);

    const group = id => S.groups.get(id);
    const mark = (el, id, kind = 'move') => { if (id && group(id)) S.marks.push({ el, id, kind, transform: el.getAttribute('transform'), d: el.getAttribute('d'), x: el.getAttribute('x'), y: el.getAttribute('y') }); };
    const gwAt = y => {
      const gs = [...S.groups.values()].filter(g => g.id.startsWith('gateway:'));
      return (gs.find(g => y >= g.box.y - 1 && y <= g.box.y + g.box.h + 1) || gs[0])?.id || null;
    };
    S.gwAt = gwAt;

    for (const el of svg.querySelectorAll(':scope > g.openpill')) {
      const id = S.agents.get(el.dataset.agentOpen);
      if (!id) continue;
      const g = group(id); attach(g, el);
      const next = el.nextElementSibling;
      if (next?.matches('a.extpill')) attach(g, next);
    }
    for (const el of svg.querySelectorAll(':scope > g.credkey')) {
      const [x, y] = nums(el.getAttribute('transform'));
      if (x < 300) mark(el, S.agents.get(el.dataset.a));
      else mark(el, gwAt(y));
    }
    for (const el of svg.querySelectorAll(':scope > .gwpoltip')) mark(el, 'gateway:' + el.dataset.gwpoltip, 'foreign');

    // Keep the Open links beside a moved agent inside the canvas as well.
    for (const g of S.groups.values()) {
      let x1 = g.bounds.x + g.bounds.w;
      for (const el of g.members.slice(1)) {
        if (!el.matches('.openpill, a.extpill')) continue;
        const r = rect(el.querySelector('rect')); if (r) x1 = Math.max(x1, r.x + r.w);
      }
      for (const m of S.marks) if (m.id === g.id && m.el.matches('.credkey')) {
        const [x] = nums(m.transform); x1 = Math.max(x1, x + 9);
      }
      g.bounds.w = x1 - g.bounds.x;
    }
    const clip = svg.querySelector('#offgw path');
    if (clip) S.clip = { el: clip, d: clip.getAttribute('d') };
    return S;
  }

  function scan(S) {
    const svg = S.svg;
    const visible = [...svg.querySelectorAll('path.ln, path.trunk')];
    const byD = new Map();
    const describe = (el, d) => {
      if (el.__gp0 == null) el.__gp0 = d;
      const q = parse(d); if (!q) return null;
      const P = q.pts, c = q.cmds;
      let source = null, gw = null, kinds = P.map(() => ''), direct = false;
      const key = el.dataset.key || el.dataset.open || '';
      direct = key.endsWith(':direct') || el.classList.contains('bypass') || el.classList.contains('egress') ||
        (P.length >= 4 && c.startsWith('MCL') && (P[3][1] === 24 || P[3][1] === 44) && P[3][0] === 372);
      if (direct) {
        source = S.agents.get(el.dataset.a) || null;
        kinds[0] = 's'; if (kinds.length > 1) kinds[1] = 's';
      } else if (c === 'MCLC' || c === 'MCL') {
        source = S.agents.get(el.dataset.a) || null;
        const candidate = el.dataset.gw ? 'gateway:' + el.dataset.gw : S.gwAt(P[3][1]);
        gw = candidate;
        kinds = P.map((_, i) => i <= 1 ? 's' : i <= 5 ? 'g' : '');
      } else if (c === 'MC' && P.length === 4) {
        source = S.agents.get(el.dataset.a) || null;
        gw = el.dataset.gw ? 'gateway:' + el.dataset.gw : S.gwAt(P[3][1]);
        kinds = ['s', 's', 'g', 'g'];
      } else if (c === 'MLC' && P.length === 5) {
        gw = el.dataset.gw ? 'gateway:' + el.dataset.gw : S.gwAt(P[0][1]);
        kinds = ['g', 'g', 'g', '', ''];
      } else return null;
      return { el, d, q, source, gw, kinds, direct };
    };
    const linesByKey = new Map();
    for (const el of visible) {
      if (S.seen.has(el)) {
        const l = S.lines.find(x => x.el === el);
        if (l) { byD.set(l.d, l); linesByKey.set(el.dataset.key, l); }
        continue;
      }
      S.seen.add(el);
      const l = describe(el, el.getAttribute('d') || '');
      if (!l) continue;
      S.lines.push(l); byD.set(l.d, l); linesByKey.set(el.dataset.key, l);
    }
    for (const el of svg.querySelectorAll('path.lnhit')) {
      if (S.seen.has(el)) continue;
      S.seen.add(el);
      const d = el.getAttribute('d') || '';
      const l = byD.get(d) || linesByKey.get(el.dataset.open);
      if (l) S.lines.push({ ...l, el, d, q: parse(d) || l.q });
      else { const own = describe(el, d); if (own) S.lines.push(own); }
    }
    for (const el of svg.querySelectorAll(':scope > path.end, #lodsel > path:not(.ln):not(.lnhit)')) {
      if (S.seen.has(el)) continue;
      S.seen.add(el);
      const d = el.getAttribute('d') || '', n = nums(d);
      if (n.length < 4) continue;
      const x = n[0] + n[2] / 2, y = n[1] + n[3] / 2;
      let id = null;
      if (el.dataset.at) id = 'gateway:' + el.dataset.at;
      else if (x >= TOPO.G1[0] && x <= TOPO.G1[1]) id = S.gwAt(y);
      if (id && S.groups.has(id)) S.marks.push({ el, id, kind: 'move', transform: el.getAttribute('transform'), d, x: null, y: null });
    }
  }

  function apply(S) {
    if (!S) return;
    scan(S);
    const svg = S.svg;
    const off = id => id && S.pos[id] ? (S.groups.has(id) ? clamp(S, S.groups.get(id), S.pos[id]) : zero) : zero;
    const offsets = new Map([...S.groups.keys()].map(id => [id, off(id)]));
    const get = id => (id && offsets.get(id)) || zero;
    const any = [...offsets.values()].some(p => p[0] || p[1]);
    const topo = svg.closest('.topo');
    const reset = topo?.querySelector('[data-topo-reset]');
    if (reset) reset.hidden = !Object.keys(S.pos).length;
    if (!any && !S.changed) return;
    S.changed = any;
    const move = (el, p) => {
      if (p[0] || p[1]) el.setAttribute('transform', 'translate(' + fmt(p[0]) + ',' + fmt(p[1]) + ')');
      else el.removeAttribute('transform');
    };
    for (const g of S.groups.values()) for (const el of g.members) move(el, get(g.id));
    const vb = svg.viewBox.baseVal;
    for (const l of S.lines) {
      if (!l.el.isConnected) continue;
      const s = get(l.source), g = get(l.gw);
      if (!s[0] && !s[1] && !g[0] && !g[1]) { l.el.setAttribute('d', l.d); continue; }
      const pts = l.q.pts.map((p, i) => {
        const o = l.kinds[i] === 's' ? s : l.kinds[i] === 'g' ? g : zero;
        const x = p[0] + o[0], y = p[1] + o[1];
        if (!o[0] && !o[1]) return [p[0], p[1]];
        return [Math.max(vb.x, Math.min(vb.x + vb.width, x)), Math.max(vb.y, Math.min(vb.y + vb.height, y))];
      });
      // Recalculate the horizontal control points so moved lines leave and enter their boxes smoothly.
      let i = 0, prev = 0, d = '';
      for (const c of l.q.cmds) {
        if (c === 'C') {
          const a = pts[prev], b = pts[i + 2], m = (a[0] + b[0]) / 2;
          const c1 = [m, pts[i][1]], c2 = [m, pts[i + 1][1]];
          if (l.direct) { c1[0] = pts[i][0]; c2[0] = pts[i + 1][0]; }
          d += 'C' + [c1, c2, b].map(p => fmt(p[0]) + ',' + fmt(p[1])).join(' ');
          i += 3;
        } else { d += c + fmt(pts[i][0]) + ',' + fmt(pts[i][1]); i++; }
        prev = i - 1;
      }
      l.el.setAttribute('d', d);
    }
    for (const m of S.marks) {
      const p = get(m.id);
      if (m.kind === 'foreign') {
        const x = +m.x + p[0], y = +m.y + p[1], w = +m.el.getAttribute('width'), h = +m.el.getAttribute('height');
        m.el.setAttribute('x', p[0] || p[1] ? fmt(Math.max(vb.x, Math.min(vb.x + vb.width - w, x))) : m.x);
        m.el.setAttribute('y', p[0] || p[1] ? fmt(Math.max(vb.y, Math.min(vb.y + vb.height - h, y))) : m.y);
      } else if (m.el.matches('.credkey')) {
        const [x, y] = nums(m.transform);
        if (p[0] || p[1]) m.el.setAttribute('transform', 'translate(' + fmt(x + p[0]) + ',' + fmt(y + p[1]) + ')');
        else m.el.setAttribute('transform', m.transform);
      } else move(m.el, p);
    }
    if (S.clip) {
      if (!any) S.clip.el.setAttribute('d', S.clip.d);
      else {
        const gs = [...svg.querySelectorAll(':scope > g.gwbox')].map(el => {
          const g = S.owner.get(el), p = get(g.id), b = g.box;
          return 'M' + fmt(b.x + p[0]) + ',' + fmt(b.y + p[1]) + 'H' + fmt(b.x + b.w + p[0]) + 'V' + fmt(b.y + b.h + p[1]) + 'H' + fmt(b.x + p[0]) + 'Z';
        });
        S.clip.el.setAttribute('d', 'M0,0H' + vb.width + 'V' + vb.height + 'H0Z' + gs.join(''));
      }
    }
    if (svg.dataset.mode === 'ns' && typeof lodSample === 'function') lodSample();
    if (window.ready && (manual || motion() === 'off')) topoTick(now);
  }

  const current = () => {
    const svg = page.querySelector('.topo #topo');
    return svg ? states.get(svg) : null;
  };

  function mount() {
    const topo = page.querySelector('.topo'), svg = topo?.querySelector('#topo');
    if (!svg) return;
    let S = states.get(svg);
    if (!S) {
      S = collect(svg);
      // Keep the untouched drawing before a saved drag is applied, for centring.
      for (const el of svg.querySelectorAll('path.ln, path.trunk, path.lnhit, path.end, #offgw path')) {
        if (el.__gp0 == null) el.__gp0 = el.getAttribute('d');
      }
      for (const el of svg.querySelectorAll('g.credkey')) {
        if (el.__gp0 == null) el.__gp0 = el.getAttribute('transform') || '';
      }
      states.set(svg, S);
      {
        const ctl = topo;
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'pill toporeset'; b.dataset.topoReset = '';
        b.textContent = 'Reset layout'; b.title = 'Put the clusters and gateways back where they were';
        b.hidden = !Object.keys(S.pos).length;
        ctl.appendChild(b);
      }
    }
    // A forced redraw during a drag keeps the drag on the new drawing.
    if (active && active.key === S.key) active.S = S;
    apply(S);
  }

  const point = (S, e) => {
    const m = S.svg.getScreenCTM();
    const p = S.svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY;
    return m ? p.matrixTransform(m.inverse()) : { x: e.clientX, y: e.clientY };
  };
  const schedule = () => {
    if (!active || active.frame) return;
    const a = active;
    a.frame = requestAnimationFrame(() => { a.frame = 0; if (typeof pinGateway === 'function' && !a.S.svg.classList.contains('xp') && a.S.svg.querySelector('g.gwbox')) pinGateway(); else apply(a.S); });
  };
  const clear = (S, id) => {
    delete S.pos[id];
  };
  const restore = a => {
    if (a.had) a.S.pos[a.id] = a.saved;
    else clear(a.S, a.id);
    if (a.frame) cancelAnimationFrame(a.frame);
    a.frame = 0;
    apply(a.S);
  };

  addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch') touches.set(e.pointerId, true);
    if (touches.size <= 1) { suppress = false; pinch = false; }
    if (e.pointerType === 'touch' && touches.size > 1) {
      if (active) {
        clearTimeout(active.timer);
        if (active.moved) restore(active);
        active.S.svg.classList.remove('topodragging');
        active = null;
      }
      pinch = true; suppress = true;
      return;
    }
    if (active || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const svg = e.target.closest?.('#topo'); if (!svg) return;
    const S = states.get(svg); if (!S) return;
    let el = e.target, g = null;
    while (el && el !== svg) { g = S.owner.get(el); if (g) break; el = el.parentElement; }
    if (!g) return;
    const p = point(S, e), had = Object.prototype.hasOwnProperty.call(S.pos, g.id);
    active = { S, key: S.key, id: g.id, pointer: e.pointerId, type: e.pointerType, x: e.clientX, y: e.clientY, p: { x: p.x, y: p.y }, had, saved: had ? [...S.pos[g.id]] : null, base: had ? clamp(S, g, S.pos[g.id]) : [0, 0], moved: false, frame: 0 };
    // A touch first scrolls the page. Holding the box for 300 ms starts a drag.
    if (e.pointerType === 'touch') {
      const a = active;
      a.waiting = true;
      a.timer = setTimeout(() => { a.timer = 0; if (active === a) a.waiting = false; }, 300);
    }
  }, true);

  const update = e => {
    const a = active; if (!a) return;
    if (a.waiting) {
      if (Math.hypot(e.clientX - a.x, e.clientY - a.y) >= 8) {
        clearTimeout(a.timer);
        active = null;
      }
      return;
    }
    if (!a.moved && Math.hypot(e.clientX - a.x, e.clientY - a.y) < 5) return;
    const g = a.S.groups.get(a.id); if (!g) return;
    a.moved = true;
    a.S.svg.classList.add('topodragging');
    const m = a.S.svg.getScreenCTM();
    const inv = m ? m.inverse() : { a: 1, b: 0, c: 0, d: 1 };
    const dx = e.clientX - a.x, dy = e.clientY - a.y;
    a.S.pos[a.id] = clamp(a.S, g, [a.base[0] + inv.a * dx + inv.c * dy, a.base[1] + inv.b * dx + inv.d * dy]);
    schedule();
  };
  addEventListener('pointermove', e => {
    if (!active || e.pointerId !== active.pointer) return;
    update(e);
    if (active?.moved && e.cancelable) e.preventDefault();
  }, { capture: true, passive: false });

  const finish = e => {
    if (e.pointerType === 'touch') touches.delete(e.pointerId);
    const a = active;
    if (a && e.pointerId === a.pointer) {
      clearTimeout(a.timer);
      if (e.type === 'pointerup' && !a.waiting) update(e);
      if (a.frame) { cancelAnimationFrame(a.frame); a.frame = 0; }
      if (a.moved) {
        suppress = true;
        if (e.type === 'pointercancel') restore(a);
        else {
          const p = a.S.pos[a.id];
          if (p && !p[0] && !p[1]) clear(a.S, a.id);
          save(a.S); apply(a.S);
          if (a.id.startsWith('gateway:') && typeof gwManual === 'function') {
            const id = a.id.slice(8), manual = gwManual();
            if (!Object.prototype.hasOwnProperty.call(manual, id)) { manual[id] = typeof GP !== 'undefined' ? GP.dy : 0; gwManualSave(manual); }
            if (typeof pinGateway === 'function') pinGateway();
          }
        }
      }
      a.S.svg.classList.remove('topodragging');
      active = null;
    }
    if (!touches.size) pinch = false;
  };
  addEventListener('pointerup', finish, true);
  addEventListener('pointercancel', finish, true);
  addEventListener('blur', () => {
    if (active) {
      clearTimeout(active.timer);
      if (active.moved) restore(active);
      active.S.svg.classList.remove('topodragging');
      active = null;
    }
    touches.clear(); pinch = false;
  });
  addEventListener('touchmove', e => {
    if (active && !active.waiting && e.cancelable && (active.moved || e.touches.length === 1)) {
      // After a long press the finger moves the box, so keep the page still.
      e.preventDefault();
    }
  }, { passive: false });

  addEventListener('contextmenu', e => {
    if (active && active.type === 'touch') e.preventDefault();
  });

  for (const type of ['click', 'dblclick']) addEventListener(type, e => {
    if (!suppress || e.detail === 0) return;
    suppress = false;
    e.preventDefault(); e.stopImmediatePropagation();
  }, true);

  addEventListener('click', e => {
    const b = e.target.closest?.('[data-topo-reset]'); if (!b) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const S = current(); if (!S) return;
    for (const k of Object.keys(S.pos)) delete S.pos[k];
    save(S); apply(S);
    if (typeof clearGwManual === 'function') clearGwManual();
  }, true);

  window.addEventListener('storage', e => {
    if (!e.key || !e.key.startsWith('afv5.topo-layout.v1:')) return;
    cache.delete(e.key);
    const S = current();
    if (S && S.key === e.key && !active) { S.pos = load(S.key); apply(S); }
  });

  return {
    mount,
    refresh() { const S = current(); if (S && Object.keys(S.pos).length) apply(S); },
    rebase(svg) {
      const S = states.get(svg); if (!S) return;
      scan(S);
      for (const l of S.lines) {
        if (!l.el.isConnected) continue;
        const d = l.el.getAttribute('d') || '';
        if (d !== l.d) {
          const q = parse(d);
          if (q) { l.d = d; l.q = q; }
        }
      }
      for (const m of S.marks) {
        if (m.kind === 'foreign') { m.x = m.el.getAttribute('x'); m.y = m.el.getAttribute('y'); }
        else if (m.el.matches('.credkey')) m.transform = m.el.getAttribute('transform');
      }
      if (S.clip) S.clip.d = S.clip.el.getAttribute('d');
      for (const g of S.groups.values()) {
        if (!g.id.startsWith('gateway:')) continue;
        const r = rect(g.el.querySelector(':scope > rect'));
        const dy = r.y - g.box.y;
        if (dy) { g.box.y += dy; g.bounds.y += dy; g.box.x = r.x; }
      }
      if (Object.keys(S.pos).length || S.changed) apply(S);
    },
    dragging: () => !!active,
    active: () => !!active?.moved
  };
})();
