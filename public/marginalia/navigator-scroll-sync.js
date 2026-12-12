const SCROLL_EPSILON = 1.5;

// Both axes are scroll offsets, including their viewport-center adjustment.
// Endpoints stay authoritative even when several rows share a source anchor.
export function buildNavigatorScrollMap({ anchors = [], sourceMax = 0, navigatorMax = 0 } = {}) {
  sourceMax = Math.max(0, finiteNumber(sourceMax));
  navigatorMax = Math.max(0, finiteNumber(navigatorMax));
  const samples = anchors.filter((anchor) => (
    Number.isFinite(anchor.source) && Number.isFinite(anchor.navigator)
    && anchor.source > 0 && anchor.source < sourceMax
    && anchor.navigator > 0 && anchor.navigator < navigatorMax
  )).sort((a, b) => a.source - b.source || a.navigator - b.navigator);
  const points = [{ source: 0, navigator: 0 }];
  for (let index = 0; index < samples.length;) {
    const source = samples[index].source;
    let total = 0;
    let count = 0;
    while (index < samples.length && samples[index].source === source) {
      total += samples[index].navigator;
      count += 1;
      index += 1;
    }
    const navigator = total / count;
    // Unresolved or stale ordering must never make either direction run backwards.
    if (navigator > points.at(-1).navigator) points.push({ source, navigator });
  }
  points.push({ source: sourceMax, navigator: navigatorMax });
  return points;
}

export function interpolateNavigatorScroll(points, position, from = 'source') {
  const to = from === 'navigator' ? 'source' : 'navigator';
  if (!points?.length || !(points.at(-1)[from] > 0)) return 0;
  const value = Math.min(points.at(-1)[from], Math.max(0, finiteNumber(position)));
  let low = 0;
  let high = points.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (points[middle][from] <= value) low = middle;
    else high = middle;
  }
  const start = points[low];
  const end = points[high];
  const span = end[from] - start[from];
  return span > 0 ? start[to] + (end[to] - start[to]) * (value - start[from]) / span : start[to];
}

// Source anchors and row layout change independently as PDF pages load.
// Ordinary scrolling needs only the current offset and a cached map.
export function createNavigatorScrollSync({
  scroller,
  getSourceTop,
  getSourceGeometry,
  scrollSource,
  isEnabled,
  onNavigateStart = () => {}
}) {
  const doc = scroller.ownerDocument;
  const view = doc.defaultView;
  const reducedMotion = view.matchMedia?.('(prefers-reduced-motion: reduce)');
  let frame = 0;
  let pending = null;
  let rows = null;
  let viewportHeight = 0;
  let navigatorMax = 0;
  let sourceGeometry = null;
  let points = [];
  let previousTarget = null;
  let lastTarget = null;
  let expectedNavigator = null;
  let expectedSource = null;
  let navigatorInput = false;
  let destroyed = false;
  let linked = true;
  let renderedDocument;
  let renderedView;
  const detachedOffsets = new Map();

  const enabled = () => linked && !destroyed && doc.visibilityState !== 'hidden' && isEnabled();
  const schedule = (direction) => {
    if (!enabled()) return;
    pending = direction;
    if (!frame) frame = view.requestAnimationFrame(flush);
  };

  function measureRows() {
    const scrollerRect = scroller.getBoundingClientRect();
    const scale = scrollerRect.height && scroller.offsetHeight ? scrollerRect.height / scroller.offsetHeight : 1;
    const offset = scroller.scrollTop - scroller.clientTop;
    viewportHeight = scroller.clientHeight;
    navigatorMax = scroller.scrollHeight - viewportHeight;
    rows = [];
    for (const row of scroller.querySelectorAll('.note-card[data-annotation-id]')) {
      const rect = (row.querySelector('.note-card-header') || row).getBoundingClientRect();
      const top = (rect.top - scrollerRect.top) / scale + offset;
      const navigator = top + (Math.min(rect.height / scale, viewportHeight) - viewportHeight) / 2;
      rows.push({ key: anchorKey(row.dataset), navigator });
    }
  }

  function rebuildMap(source) {
    const positions = new Map();
    for (const anchor of source.anchors) {
      if (Number.isFinite(anchor.documentY)) positions.set(anchorKey(anchor), anchor.documentY);
    }
    const anchors = [];
    for (const row of rows) {
      const y = positions.get(row.key);
      if (y != null) anchors.push({ source: y - source.clientHeight / 2, navigator: row.navigator });
    }
    points = buildNavigatorScrollMap({
      anchors,
      sourceMax: source.scrollHeight - source.clientHeight,
      navigatorMax
    });
  }

  function resetMotion() {
    previousTarget = lastTarget = null;
  }

  // Average three frame targets. A steady stream trails by one frame and
  // the final sample reaches its exact position in at most two more frames.
  function follow(target, immediate) {
    const current = scroller.scrollTop;
    let next = target;
    if (lastTarget != null && (target - lastTarget) * (lastTarget - current) < 0) resetMotion();
    const jump = Math.abs(target - (lastTarget ?? current)) >= viewportHeight / 2;
    const settled = previousTarget === target && lastTarget === target;
    if (!immediate && !reducedMotion?.matches && !jump && !settled && Math.abs(target - current) > 1) {
      next = (target + (lastTarget ?? current) + (previousTarget ?? current)) / 3;
      previousTarget = lastTarget ?? current;
      lastTarget = target;
      schedule('settle');
    } else resetMotion();
    if (Math.abs(current - next) <= 0.1) return;
    scroller.scrollTop = next;
    expectedNavigator = scroller.scrollTop;
  }

  function flush() {
    frame = 0;
    const direction = pending;
    pending = null;
    if (!direction || !enabled()) return;
    const remeasure = !rows;
    if (remeasure || sourceGeometry) {
      const geometry = sourceGeometry ?? getSourceGeometry();
      if (!geometry || !scroller.clientHeight) return;
      if (remeasure) measureRows();
      rebuildMap(geometry);
      sourceGeometry = null;
    }
    if (direction === 'navigator') {
      resetMotion();
      expectedSource = interpolateNavigatorScroll(points, scroller.scrollTop, 'navigator');
      if (Math.abs(getSourceTop() - expectedSource) > 0.1) scrollSource(expectedSource);
      else expectedSource = null;
      return;
    }
    // Keep a title's editor and selection stationary during background updates.
    if (scroller.contains(doc.activeElement) && doc.activeElement?.isContentEditable) return resetMotion();
    const target = direction === 'settle' ? lastTarget : interpolateNavigatorScroll(points, getSourceTop());
    follow(target, remeasure);
  }

  function syncFromSource() {
    if (!enabled()) return;
    if (expectedSource != null && Math.abs(getSourceTop() - expectedSource) <= SCROLL_EPSILON) {
      expectedSource = null;
      return;
    }
    expectedSource = null;
    schedule('source');
  }

  function sourceInput() {
    expectedSource = null;
    navigatorInput = false;
    if (pending === 'navigator') pending = null;
  }

  function onNavigatorScroll() {
    if (!enabled()) return;
    if (!navigatorInput && (!rows || (expectedNavigator != null
      && Math.abs(scroller.scrollTop - expectedNavigator) <= SCROLL_EPSILON))) return;
    const claimedByInput = navigatorInput;
    navigatorInput = false;
    expectedNavigator = null;
    if (!claimedByInput) onNavigateStart();
    schedule('navigator');
  }

  function onNavigatorInput(event) {
    if (!enabled()) return;
    if (event.type === 'pointerdown' && event.target !== scroller) return;
    if (event.type === 'keydown' && (event.target !== scroller
      || !['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key))) return;
    navigatorInput = true;
    expectedNavigator = null;
    onNavigateStart();
    // Cancel a queued follow before the browser applies this wheel/key/drag.
    resetMotion();
    if (pending !== 'navigator') pending = null;
    if (event.type === 'keydown' && ['Home', 'End'].includes(event.key)) {
      event.preventDefault();
      scroller.scrollTop = event.key === 'Home' ? 0 : Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    }
  }

  function invalidate() {
    rows = null;
    if (!linked) return;
    expectedNavigator = scroller.scrollTop;
    if (pending !== 'navigator') schedule('source');
  }

  function updateSourceGeometry(geometry) {
    if (!enabled()) return;
    sourceGeometry = geometry;
    if (pending !== 'navigator') schedule('source');
  }

  const resizeObserver = typeof view.ResizeObserver === 'function'
    ? new view.ResizeObserver(invalidate)
    : null;
  function observeRows() {
    if (!linked || destroyed) return;
    resizeObserver?.disconnect();
    resizeObserver?.observe(scroller);
    scroller.querySelectorAll('.note-card').forEach((row) => resizeObserver?.observe(row));
    invalidate();
  }
  const mutationObserver = typeof view.MutationObserver === 'function'
    ? new view.MutationObserver(observeRows)
    : null;
  mutationObserver?.observe(scroller, { childList: true, subtree: true });
  observeRows();
  scroller.addEventListener('scroll', onNavigatorScroll, { passive: true });
  const inputEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
  for (const type of inputEvents) {
    scroller.addEventListener(type, onNavigatorInput, type === 'keydown' ? undefined : { passive: true });
  }
  scroller.addEventListener('focusout', invalidate);
  doc.addEventListener('visibilitychange', onVisibilityChange);

  function suspend() {
    if (frame) view.cancelAnimationFrame(frame);
    frame = 0;
    pending = null;
    expectedSource = null;
    expectedNavigator = null;
    navigatorInput = false;
    resetMotion();
    rows = null;
    sourceGeometry = null;
  }

  function onVisibilityChange() {
    if (doc.visibilityState === 'hidden') suspend();
    else invalidate();
  }

  function setLinked(value) {
    const next = Boolean(value);
    if (destroyed || linked === next) return;
    suspend();
    linked = next;
    detachedOffsets.clear();
    // Rebuild against current geometry and follow the source, never the old list offset.
    if (linked) observeRows();
    else resizeObserver?.disconnect();
  }

  // Both tabs reuse one scroller. Remember their independent positions before
  // replacing rows, including when split-window state refreshes in the background.
  function beforeListRender(docId, viewName) {
    if (docId !== renderedDocument) detachedOffsets.clear();
    else if (!linked) detachedOffsets.set(renderedView, scroller.scrollTop);
    renderedDocument = docId;
    renderedView = viewName;
    if (linked) return;
    const top = detachedOffsets.get(viewName) ?? 0;
    return () => { scroller.scrollTop = top; };
  }

  return {
    setLinked,
    beforeListRender,
    invalidate,
    updateSourceGeometry,
    syncFromSource,
    sourceInput,
    suspend,
    destroy() {
      suspend();
      destroyed = true;
      mutationObserver?.disconnect();
      resizeObserver?.disconnect();
      scroller.removeEventListener('scroll', onNavigatorScroll);
      for (const type of inputEvents) scroller.removeEventListener(type, onNavigatorInput);
      scroller.removeEventListener('focusout', invalidate);
      doc.removeEventListener('visibilitychange', onVisibilityChange);
    }
  };
}

function anchorKey(anchor) {
  return JSON.stringify([anchor.annotationId, anchor.targetIndex == null ? null : Number(anchor.targetIndex)]);
}

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}
