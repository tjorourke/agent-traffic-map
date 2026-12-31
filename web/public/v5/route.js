/* Replay, the Exploded view and the finance story open inside this page: proto.js reads mode, view, trace and
   span. Solo brand is the only design now, so the skin an old link names is dropped from the address. */
(() => {
  const u = new URL(location.href);
  if (u.searchParams.get('mode') === 'party') {
    u.searchParams.set('story', 'finance');
    for (const key of ['mode', 'fleet', 'incident', 'heat', 'at']) u.searchParams.delete(key);
  }
  u.searchParams.delete('gateways');
  u.searchParams.delete('skin');
  history.replaceState(null, '', u.pathname + u.search + u.hash);
})();
