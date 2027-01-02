/* Explore: keep names and numbers in table cells on one line, and give every
   code block a copy button and a compact view when it is long. */
(function () {
  const expanded = new Set();
  const numeric = /^[-+]?[$]?\d[\d,]*(?:\.\d+)?(?:\s?(?:%|ms|s|m|h|k|K|M|MB|GB|KiB|MiB|GiB))?$/;
  const nameColumns = /^(team|agent|agents|model|pool|namespace|from|to|destination|object|given as|secret|worker|user|policy|trace|time|when|last seen)$/i;
  const numberColumns = /^(calls|tokens|tokens so far|per day|month-end forecast|cost|cost forecast|per minute|tokens per minute|allowed|blocked|workers|slots|used|used now|tokens down the chain|cost down the chain)$/i;

  function keepTokens(el) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const parent = node.parentElement;
      if (!parent || parent.closest('.fx-keep,input,select,textarea,svg,button,.fx-chip')) continue;
      const text = node.nodeValue || '';
      const re = /[^\s,;]+/g;
      let m, last = 0, frag = null;
      while ((m = re.exec(text))) {
        const token = m[0];
        if (token.length > 80 || !(/[0-9]/.test(token) || /[A-Za-z0-9][-_./:][A-Za-z0-9]/.test(token))) continue;
        frag ||= document.createDocumentFragment();
        frag.append(text.slice(last, m.index));
        const span = document.createElement('span');
        span.className = 'fx-keep';
        span.textContent = token;
        frag.append(span);
        last = m.index + token.length;
      }
      if (frag) {
        frag.append(text.slice(last));
        node.replaceWith(frag);
      }
    }
  }

  function enhanceTable(t) {
    if (t.dataset.readable) return;
    t.dataset.readable = '1';
    const heads = t.tHead ? [...t.tHead.rows[0].cells] : [];
    const labels = heads.map(h => h.textContent.trim());
    heads.forEach((h, i) => {
      if (/^(status|state)$/i.test(labels[i])) h.classList.add('fx-status');
      if (labels[i].includes('-') && h.children.length === 0) {
        const words = labels[i].split(/(\s+)/);
        h.replaceChildren(...words.map(word => {
          if (!word.includes('-')) return document.createTextNode(word);
          const span = document.createElement('span');
          span.className = 'fx-keep';
          span.textContent = word;
          return span;
        }));
      }
      if (/^planning figure$/i.test(labels[i])) h.classList.add('fx-planning');
    });
    for (const body of t.tBodies) for (const row of body.rows) {
      [...row.cells].forEach((td, i) => {
        if (td.colSpan > 1) return;
        const label = labels[i] || '';
        const text = td.textContent.trim();
        if (/^(status|state)$/i.test(label)) td.classList.add('fx-status');
        if (/^planning figure$/i.test(label)) td.classList.add('fx-planning');
        const single = text && !/\s/.test(text) && text.length <= 80;
        if (numeric.test(text) || single || (numberColumns.test(label) && text.length <= 24) ||
            (nameColumns.test(label) && text.length <= 32 && !/,/.test(text))) {
          td.classList.add('fx-nowrap');
        } else if (text.length > 60) {
          td.classList.add('fx-long');
        }
        td.querySelectorAll('.fx-chip').forEach(c => {
          if (c.textContent.length > 36 && !/^(status|state)$/i.test(label)) c.classList.add('fx-chip-long');
        });
        keepTokens(td);
      });
    }
    const wrap = t.parentElement;
    if (wrap && wrap.classList.contains('fx-scroll') && !wrap.hasAttribute('tabindex')) {
      wrap.tabIndex = 0;
      wrap.setAttribute('role', 'region');
      wrap.setAttribute('aria-label', labels.filter(Boolean).join(', ') || 'Table');
    }
  }

  function hash(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36);
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return; }
    } catch { /* fall back to a selection */ }
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    if (!ok) throw new Error('copy failed');
  }

  function enhanceCode(pre) {
    if (pre.closest('.fx-code')) return;
    const isFixDiff = pre.classList.contains('fix-diff');
    const isDiff = isFixDiff || pre.classList.contains('fx-diff') || pre.classList.contains('eg-diff');
    const original = isDiff && !isFixDiff ? [...pre.children].map(s => s.textContent).join('\n') : pre.textContent;
    const lines = original.replace(/\n$/, '').split('\n');
    const key = (pre.id || pre.dataset.egs || '') + ':' + hash((isDiff ? 'diff:' : 'code:') + original);
    const long = lines.length > 25;
    const wrap = document.createElement('div');
    wrap.className = 'fx-code';
    const bar = document.createElement('div');
    bar.className = 'fx-code-bar';
    const label = document.createElement('span');
    label.textContent = (isDiff ? 'Diff' : pre.id === 'asksql' ? 'SQL' : pre.classList.contains('appr-args') ? 'Arguments' : pre.classList.contains('fix-cmd') ? 'Command' : 'YAML') + ' · ' + lines.length + (lines.length === 1 ? ' line' : ' lines');
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'fx-btn';
    copy.dataset.fxCodeCopy = '';
    copy.textContent = 'Copy';
    copy.setAttribute('aria-label', isDiff ? 'Copy diff' : 'Copy code');
    copy.addEventListener('click', async e => {
      e.stopPropagation();
      try {
        await copyText(original);
        copy.textContent = 'Copied';
      } catch {
        copy.textContent = 'Copy failed';
      }
      setTimeout(() => { copy.textContent = 'Copy'; }, 1500);
    });
    bar.append(label, copy);

    const old = isDiff ? [...pre.children] : [];
    const frag = document.createDocumentFragment();
    lines.forEach((l, i) => {
      const line = document.createElement('span');
      const kind = isFixDiff ? (/^\+(?!\+\+)/.test(l) ? 'add' : /^-(?!--)/.test(l) ? 'del' : l.startsWith('@@') ? 'at' : '') : isDiff ? (old[i]?.className || '') : '';
      line.className = ('fx-code-line ' + kind).trim();
      const gutter = document.createElement('span');
      gutter.className = 'fx-code-gutter';
      gutter.setAttribute('aria-hidden', 'true');
      const marked = isDiff && (kind === 'add' || kind === 'del' || (kind === '' && l[0] === ' '));
      gutter.textContent = isDiff ? (marked ? l[0] : '') : String(i + 1);
      const text = document.createElement('span');
      text.className = 'fx-code-text';
      const content = marked ? l.slice(1) : l;
      text.textContent = content || ' ';
      const indent = content.match(/^ */)[0].length;
      text.style.setProperty('--code-indent', Math.min(indent + 2, 12) + 'ch');
      line.append(gutter, text);
      frag.append(line);
    });
    pre.replaceChildren(frag);
    pre.tabIndex = 0;
    pre.before(wrap);
    wrap.append(bar, pre);
    if (long) {
      const foot = document.createElement('div');
      foot.className = 'fx-code-foot';
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'fx-btn';
      more.dataset.fxCodeMore = '';
      const paint = () => {
        const open = expanded.has(key);
        [...pre.children].forEach((line, i) => { line.hidden = !open && i >= 25; });
        more.textContent = open ? 'Show fewer' : 'Show all (' + lines.length + ' lines)';
        more.setAttribute('aria-expanded', String(open));
      };
      more.addEventListener('click', e => {
        e.stopPropagation();
        if (expanded.has(key)) expanded.delete(key); else expanded.add(key);
        paint();
      });
      foot.append(more);
      wrap.append(foot);
      paint();
    }
  }

  function enhance() {
    const body = document.getElementById('fxbody');
    if (!body) { document.querySelectorAll("pre.yaml,pre.appr-args,pre.fix-diff,pre.fix-yaml,pre.fix-cmd").forEach(enhanceCode); return; }
    body.querySelectorAll('table.fx-t').forEach(enhanceTable);
    body.querySelectorAll('pre.fx-pre,pre.eg-diff').forEach(enhanceCode);
    document.querySelectorAll('pre.yaml,pre.appr-args,pre.fix-diff,pre.fix-yaml,pre.fix-cmd').forEach(enhanceCode);
    body.querySelectorAll('.fx-wf,.fx-row').forEach(el => {
      if (el.dataset.readable) return;
      el.dataset.readable = '1';
      keepTokens(el);
    });
    body.querySelectorAll('.fx-tile > b').forEach(el => {
      const text = el.textContent.trim();
      if (/\s/.test(text) && !numeric.test(text)) el.classList.add('fx-tile-long');
    });
  }

  function start() {
    let queued = false;
    const observer = new MutationObserver(records => {
      if (queued) return;
      if (!records.some(r => r.addedNodes.length)) return;
      queued = true;
      queueMicrotask(() => { queued = false; enhance(); });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    enhance();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
