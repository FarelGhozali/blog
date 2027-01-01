import gsap from 'gsap';
import gridOverlayCss from '../styles/grid-overlay.css?inline';

function ensureGridStyles() {
  if (document.getElementById('contour-grid-overlay-styles')) return;
  const style = document.createElement('style');
  style.id = 'contour-grid-overlay-styles';
  style.textContent = gridOverlayCss;
  document.head.appendChild(style);
}

interface InspectedTarget {
  el: HTMLElement;
  label: string;
  tier: 'primary' | 'secondary';
  rect: DOMRect;
}

interface PoolSlot {
  el: HTMLDivElement;
  tagEl: HTMLSpanElement;
  dimEl: HTMLSpanElement;
  target: HTMLElement | null;
  visible: boolean;
  lastKey: string;
}

const REG_NODE_POSITIONS = [
  { x: '0%', y: '25%' },
  { x: '25%', y: '25%' },
  { x: '50%', y: '25%' },
  { x: '75%', y: '25%' },
  { x: '100%', y: '25%' },
  { x: '0%', y: '50%' },
  { x: '25%', y: '50%' },
  { x: '75%', y: '50%' },
  { x: '100%', y: '50%' },
  { x: '0%', y: '75%' },
  { x: '25%', y: '75%' },
  { x: '50%', y: '75%' },
  { x: '75%', y: '75%' },
  { x: '100%', y: '75%' },
];

const XRAY_SELECTORS: Array<{ selector: string; label?: string; tier: 'primary' | 'secondary' }> = [
  { selector: 'header.site-header', label: 'HEADER', tier: 'primary' },
  { selector: 'section.hero', label: 'HERO.GRID-12', tier: 'primary' },
  { selector: '.hero__intro', label: 'HERO.INTRO', tier: 'secondary' },
  { selector: 'aside.hero-spec', label: 'SPEC.CARD', tier: 'primary' },
  { selector: 'section.home-section', label: 'SECTION', tier: 'primary' },
  { selector: 'li.note-card', label: 'NOTE.CARD', tier: 'secondary' },
  { selector: '.series-card', label: 'SERIES.CARD', tier: 'secondary' },
  { selector: '.article-wrapper > .ledger-row', label: 'LEDGER.ROW', tier: 'secondary' },
  { selector: '.blog-controls, .tags-section-head', label: 'CONTROLS', tier: 'secondary' },
  { selector: 'article.topic-card', label: 'TOPIC.CARD', tier: 'secondary' },
  { selector: '.post-header', label: 'POST.HEADER', tier: 'primary' },
  { selector: '.audio-player-card', label: 'AUDIO.DECK', tier: 'secondary' },
  { selector: '.post-content', label: 'PROSE.72CH', tier: 'primary' },
  { selector: 'aside.post-sidebar .toc', label: 'TOC.RAIL', tier: 'primary' },
  { selector: '.series-nav', label: 'SERIES.NAV', tier: 'secondary' },
  { selector: '.share-bar', label: 'SHARE.BAR', tier: 'secondary' },
  { selector: '.author-strip', label: 'AUTHOR', tier: 'secondary' },
  { selector: '.related-posts', label: 'RELATED', tier: 'secondary' },
  { selector: 'footer.site-footer', label: 'FOOTER', tier: 'primary' },
  { selector: '.title-block', label: 'TITLE.BLOCK', tier: 'secondary' },
];

const MAX_POOL_SLOTS = 28;
const SCRAMBLE_CHARS = '0123456789ABCDEF×·/';

function buildOverlayElement(): HTMLElement {
  const existing = document.querySelector<HTMLElement>('[data-grid-overlay]');
  if (existing) return existing;

  const regNodesHtml = REG_NODE_POSITIONS.map(
    (pos) => `<span class="gx-node" data-gx-node style="left:${pos.x};top:${pos.y};"></span>`
  ).join('');

  const colsHtml = Array.from({ length: 12 }, (_, idx) => {
    const num = String(idx + 1).padStart(2, '0');
    return (
      `<div class="gx-col" data-gx-col data-col-index="${idx + 1}">` +
      `<span class="gx-col__flash" data-gx-col-flash></span>` +
      `<span class="gx-col__mid"></span>` +
      `<span class="gx-col__badge gx-col__badge--top" data-gx-col-badge>${num}</span>` +
      `<span class="gx-col__badge gx-col__badge--bot" data-gx-col-badge>${num}</span>` +
      `</div>`
    );
  }).join('');

  const overlay = document.createElement('div');
  overlay.className = 'grid-overlay';
  overlay.setAttribute('data-grid-overlay', '');
  overlay.setAttribute('aria-hidden', 'true');
  overlay.innerHTML =
    `<div class="gx-scan" data-gx-scan>` +
    `<div class="gx-scan__h" data-gx-scan-h></div>` +
    `<div class="gx-scan__v" data-gx-scan-v></div>` +
    `</div>` +
    `<div class="gx-guides" data-gx-guides>` +
    `<div class="gx-baseline" data-gx-baseline></div>` +
    `<div class="gx-datum gx-datum--header" data-gx-datum-header><span class="gx-datum__tag">HDR_H</span></div>` +
    `<div class="gx-measure" data-gx-measure><span class="gx-measure__tag gx-measure__tag--top">MEASURE · 72CH</span><span class="gx-measure__tag gx-measure__tag--bot">READING CORRIDOR</span></div>` +
    `<div class="gx-axis gx-axis--x" data-gx-axis-x></div>` +
    `<div class="gx-axis gx-axis--y" data-gx-axis-y></div>` +
    `<div class="gx-reticle" data-gx-reticle><span class="gx-reticle__ring"></span><span class="gx-reticle__cross"></span></div>` +
    `</div>` +
    `<div class="gx-rulers" data-gx-rulers>` +
    `<div class="gx-ruler gx-ruler--top" data-gx-ruler-top><div class="gx-ruler__ticks" data-gx-ruler-top-ticks></div></div>` +
    `<div class="gx-ruler gx-ruler--left" data-gx-ruler-left><div class="gx-ruler__ticks" data-gx-ruler-left-ticks></div></div>` +
    `</div>` +
    `<div class="gx-stage" data-gx-stage>` +
    `<div class="gx-frame" data-gx-frame>` +
    `<span class="gx-bracket gx-bracket--tl" data-gx-bracket></span>` +
    `<span class="gx-bracket gx-bracket--tr" data-gx-bracket></span>` +
    `<span class="gx-bracket gx-bracket--bl" data-gx-bracket></span>` +
    `<span class="gx-bracket gx-bracket--br" data-gx-bracket></span>` +
    `<span class="gx-frame__spec" data-gx-frame-spec>WRAP 90REM · 12-COL</span>` +
    `</div>` +
    `<div class="gx-nodes" data-gx-nodes>${regNodesHtml}</div>` +
    `<div class="grid-12 gx-columns" data-gx-columns>${colsHtml}</div>` +
    `</div>` +
    `<div class="gx-xray" data-gx-xray></div>` +
    `<aside class="gx-hud" data-gx-hud>` +
    `<div class="gx-hud__head"><span class="gx-hud__status"><span class="gx-hud__dot"></span><span>X-RAY // CAD</span></span><span class="gx-hud__hint">[G] EXIT</span></div>` +
    `<div class="gx-hud__grid">` +
    `<div class="gx-hud__cell"><span class="gx-hud__key">VIEWPORT</span><span class="gx-hud__val" data-gx-hud-vp>0000×0000</span></div>` +
    `<div class="gx-hud__cell"><span class="gx-hud__key">GRID SPEC</span><span class="gx-hud__val" data-gx-hud-col>12C · 00PX</span></div>` +
    `<div class="gx-hud__cell"><span class="gx-hud__key">POINTER / SCR</span><span class="gx-hud__val" data-gx-hud-ptr>X0000 Y0000 · 00%</span></div>` +
    `<div class="gx-hud__cell"><span class="gx-hud__key">X-RAY NODE</span><span class="gx-hud__val gx-hud__val--accent" data-gx-hud-node>SCANNING…</span></div>` +
    `</div>` +
    `</aside>`;

  document.body.appendChild(overlay);
  return overlay;
}

let toggleController: ((force?: boolean) => void) | null = null;

function ensureController() {
  if (toggleController) return toggleController;

  ensureGridStyles();
  const root = document.documentElement;
  const overlay = buildOverlayElement();

  const scanH = overlay.querySelector<HTMLElement>('[data-gx-scan-h]');
  const scanV = overlay.querySelector<HTMLElement>('[data-gx-scan-v]');
  const baseline = overlay.querySelector<HTMLElement>('[data-gx-baseline]');
  const datumHeader = overlay.querySelector<HTMLElement>('[data-gx-datum-header]');
  const measureEl = overlay.querySelector<HTMLElement>('[data-gx-measure]');
  const axisX = overlay.querySelector<HTMLElement>('[data-gx-axis-x]');
  const axisY = overlay.querySelector<HTMLElement>('[data-gx-axis-y]');
  const reticle = overlay.querySelector<HTMLElement>('[data-gx-reticle]');
  const rulerTop = overlay.querySelector<HTMLElement>('[data-gx-ruler-top]');
  const rulerLeft = overlay.querySelector<HTMLElement>('[data-gx-ruler-left]');
  const rulerTopTicks = overlay.querySelector<HTMLElement>('[data-gx-ruler-top-ticks]');
  const rulerLeftTicks = overlay.querySelector<HTMLElement>('[data-gx-ruler-left-ticks]');
  const frameSpec = overlay.querySelector<HTMLElement>('[data-gx-frame-spec]');
  const brackets = Array.from(overlay.querySelectorAll<HTMLElement>('[data-gx-bracket]'));
  const nodes = Array.from(overlay.querySelectorAll<HTMLElement>('[data-gx-node]'));
  const cols = Array.from(overlay.querySelectorAll<HTMLElement>('[data-gx-col]'));
  const xrayLayer = overlay.querySelector<HTMLElement>('[data-gx-xray]');
  const hud = overlay.querySelector<HTMLElement>('[data-gx-hud]');
  const hudVp = overlay.querySelector<HTMLElement>('[data-gx-hud-vp]');
  const hudCol = overlay.querySelector<HTMLElement>('[data-gx-hud-col]');
  const hudPtr = overlay.querySelector<HTMLElement>('[data-gx-hud-ptr]');
  const hudNode = overlay.querySelector<HTMLElement>('[data-gx-hud-node]');

  const pool: PoolSlot[] = [];
  if (xrayLayer) {
    const frag = document.createDocumentFragment();
    for (let i = 0; i < MAX_POOL_SLOTS; i++) {
      const box = document.createElement('div');
      box.className = 'gx-box';
      const labelBar = document.createElement('div');
      labelBar.className = 'gx-box__bar';
      const tagEl = document.createElement('span');
      tagEl.className = 'gx-box__tag';
      const dimEl = document.createElement('span');
      dimEl.className = 'gx-box__dim';
      labelBar.append(tagEl, dimEl);
      box.append(labelBar);
      frag.append(box);
      pool.push({ el: box, tagEl, dimEl, target: null, visible: false, lastKey: '' });
    }
    xrayLayer.append(frag);
  }

  let isOpen = false;
  let activeTl: gsap.core.Timeline | null = null;
  let xrayCascadeTween: gsap.core.Tween | null = null;
  let rafId = 0;
  let pointerX = Math.round(window.innerWidth / 2);
  let pointerY = Math.round(window.innerHeight / 2);
  let hoveredSlotIndex = -1;
  let activeTargetsCount = 0;
  let trackedElements: Array<{ el: HTMLElement; label: string; tier: 'primary' | 'secondary' }> = [];
  let resizeObserver: ResizeObserver | null = null;
  let scrambleTimers: number[] = [];
  let isDecodingHud = false;
  let lastRulerW = 0;
  let lastRulerH = 0;

  const prefersReducedMotion = () =>
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function clearScrambleTimers() {
    for (const id of scrambleTimers) window.clearInterval(id);
    scrambleTimers = [];
    isDecodingHud = false;
  }

  function scrambleText(el: HTMLElement | null, targetText: string, durationMs = 280) {
    if (!el) return;
    if (prefersReducedMotion()) {
      el.textContent = targetText;
      return;
    }
    const start = performance.now();
    const len = targetText.length;
    const timer = window.setInterval(() => {
      const progress = Math.min(1, (performance.now() - start) / durationMs);
      const locked = Math.floor(progress * len);
      let out = '';
      for (let i = 0; i < len; i++) {
        const ch = targetText[i];
        if (i < locked || ch === ' ' || ch === '·' || ch === '×') {
          out += ch;
        } else {
          out += SCRAMBLE_CHARS[(Math.random() * SCRAMBLE_CHARS.length) | 0];
        }
      }
      el.textContent = out;
      if (progress >= 1) {
        window.clearInterval(timer);
        el.textContent = targetText;
      }
    }, 28);
    scrambleTimers.push(timer);
  }

  function buildRulerLabels() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (vw === lastRulerW && vh === lastRulerH) return;
    lastRulerW = vw;
    lastRulerH = vh;

    const step = vw < 768 ? 100 : 200;
    if (rulerTopTicks) {
      rulerTopTicks.textContent = '';
      const frag = document.createDocumentFragment();
      for (let x = step; x < vw - 40; x += step) {
        const span = document.createElement('span');
        span.className = 'gx-ruler__num';
        span.style.left = `${x}px`;
        span.textContent = String(x);
        frag.append(span);
      }
      rulerTopTicks.append(frag);
    }

    if (rulerLeftTicks) {
      rulerLeftTicks.textContent = '';
      const frag = document.createDocumentFragment();
      for (let y = 100; y < vh - 40; y += 100) {
        const span = document.createElement('span');
        span.className = 'gx-ruler__num';
        span.style.top = `${y}px`;
        span.textContent = String(y);
        frag.append(span);
      }
      rulerLeftTicks.append(frag);
    }
  }

  function deriveElementLabel(el: HTMLElement, fallbackLabel?: string): string {
    if (fallbackLabel) return fallbackLabel;
    const tag = el.tagName.toUpperCase();
    const firstClass = Array.from(el.classList).find((c) => !c.startsWith('astro-'));
    return firstClass ? `${tag}.${firstClass.toUpperCase()}` : tag;
  }

  function collectPageElements() {
    const seen = new Set<HTMLElement>();
    const collected: Array<{ el: HTMLElement; label: string; tier: 'primary' | 'secondary' }> = [];

    for (const spec of XRAY_SELECTORS) {
      const matches = document.querySelectorAll<HTMLElement>(spec.selector);
      for (const el of matches) {
        if (seen.has(el) || el.closest('[data-grid-overlay]')) continue;
        seen.add(el);
        collected.push({ el, label: deriveElementLabel(el, spec.label), tier: spec.tier });
      }
    }

    if (collected.length < 4) {
      const fallbackNodes = document.querySelectorAll<HTMLElement>(
        'main > section, main > article, main > header, main > div'
      );
      for (const el of fallbackNodes) {
        if (seen.has(el)) continue;
        seen.add(el);
        collected.push({ el, label: deriveElementLabel(el), tier: 'primary' });
      }
    }

    trackedElements = collected;
  }

  function getVisibleTargets(): InspectedTarget[] {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const candidates: InspectedTarget[] = [];

    for (const item of trackedElements) {
      if (!item.el.isConnected) continue;
      const rect = item.el.getBoundingClientRect();
      if (rect.width < 28 || rect.height < 24) continue;
      if (rect.bottom < -20 || rect.top > vh + 20) continue;
      if (rect.right < -20 || rect.left > vw + 20) continue;
      candidates.push({ el: item.el, label: item.label, tier: item.tier, rect });
    }

    const filtered: InspectedTarget[] = [];
    for (const cand of candidates) {
      const duplicate = filtered.some(
        (existing) =>
          Math.abs(existing.rect.left - cand.rect.left) < 10 &&
          Math.abs(existing.rect.top - cand.rect.top) < 10 &&
          Math.abs(existing.rect.width - cand.rect.width) < 12 &&
          Math.abs(existing.rect.height - cand.rect.height) < 12
      );
      if (!duplicate) filtered.push(cand);
      if (filtered.length >= MAX_POOL_SLOTS) break;
    }

    filtered.sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left);
    return filtered;
  }

  function computeHudMetrics() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const colCount = vw <= 767 ? 4 : 12;
    const firstCol = cols[0];
    const secondCol = cols[1];
    const colRect = firstCol?.getBoundingClientRect();
    const colWidth = colRect ? Math.round(colRect.width) : 0;
    let colGap = 0;
    if (colRect && secondCol) {
      const nextRect = secondCol.getBoundingClientRect();
      colGap = Math.max(0, Math.round(nextRect.left - colRect.right));
    }

    const maxScroll = Math.max(1, document.documentElement.scrollHeight - vh);
    const scrollPct = Math.min(100, Math.max(0, Math.round((window.scrollY / maxScroll) * 100)));

    return {
      vpText: `${vw}×${vh}`,
      colText: `${colCount}C · ${colWidth}PX / G${colGap}`,
      ptrText: `X${String(pointerX).padStart(4, '0')} Y${String(pointerY).padStart(4, '0')} · ${String(scrollPct).padStart(2, '0')}%`,
      frameText: `WRAP ${Math.min(vw, 1440)}PX · ${colCount}-COL`,
    };
  }

  function updateHoveredSlot(x: number, y: number) {
    let bestIndex = -1;
    let bestArea = Infinity;

    for (let i = 0; i < pool.length; i++) {
      const slot = pool[i];
      if (!slot.visible || !slot.target) continue;
      const r = slot.target.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
        const area = r.width * r.height;
        if (area < bestArea) {
          bestArea = area;
          bestIndex = i;
        }
      }
    }

    if (bestIndex !== hoveredSlotIndex) {
      if (hoveredSlotIndex >= 0 && pool[hoveredSlotIndex]) {
        pool[hoveredSlotIndex].el.classList.remove('is-active');
      }
      hoveredSlotIndex = bestIndex;
      if (hoveredSlotIndex >= 0 && pool[hoveredSlotIndex]) {
        pool[hoveredSlotIndex].el.classList.add('is-active');
      }
    }

    if (!isDecodingHud && hudNode) {
      if (hoveredSlotIndex >= 0 && pool[hoveredSlotIndex]) {
        const slot = pool[hoveredSlotIndex];
        hudNode.textContent = `${slot.tagEl.textContent} · ${slot.dimEl.textContent}`;
      } else {
        hudNode.textContent = `${String(activeTargetsCount).padStart(2, '0')} BLOCKS LOCKED`;
      }
    }
  }

  function syncXRayLayout() {
    if (!isOpen) return;

    const targets = getVisibleTargets();
    activeTargetsCount = targets.length;

    for (let i = 0; i < pool.length; i++) {
      const slot = pool[i];
      const target = targets[i];
      if (!target) {
        if (slot.visible) {
          slot.visible = false;
          slot.target = null;
          slot.lastKey = '';
          slot.el.classList.remove('is-visible', 'is-active', 'is-primary', 'is-secondary');
        }
        continue;
      }

      const x = Math.round(target.rect.left);
      const y = Math.round(target.rect.top);
      const w = Math.round(target.rect.width);
      const h = Math.round(target.rect.height);
      const dim = `${w}×${h}`;
      const key = `${x},${y},${w},${h},${target.label}`;

      slot.target = target.el;
      if (slot.lastKey !== key) {
        slot.lastKey = key;
        slot.el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        slot.el.style.width = `${w}px`;
        slot.el.style.height = `${h}px`;
        if (slot.tagEl.textContent !== target.label) slot.tagEl.textContent = target.label;
        if (slot.dimEl.textContent !== dim) slot.dimEl.textContent = dim;
      }

      slot.el.classList.toggle('is-primary', target.tier === 'primary');
      slot.el.classList.toggle('is-secondary', target.tier === 'secondary');
      slot.el.classList.toggle('is-label-inside', y < 22);

      if (!slot.visible) {
        slot.visible = true;
        slot.el.classList.add('is-visible');
      }
    }

    const metrics = computeHudMetrics();
    if (frameSpec) frameSpec.textContent = metrics.frameText;
    if (!isDecodingHud) {
      if (hudVp) hudVp.textContent = metrics.vpText;
      if (hudCol) hudCol.textContent = metrics.colText;
      if (hudPtr) hudPtr.textContent = metrics.ptrText;
    }

    updateHoveredSlot(pointerX, pointerY);
  }

  function scheduleSync() {
    if (!isOpen || rafId) return;
    rafId = window.requestAnimationFrame(() => {
      rafId = 0;
      syncXRayLayout();
    });
  }

  const onScroll = () => scheduleSync();
  const onResize = () => {
    buildRulerLabels();
    scheduleSync();
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!isOpen || e.pointerType === 'touch') return;
    pointerX = Math.round(e.clientX);
    pointerY = Math.round(e.clientY);
    if (!isDecodingHud && hudPtr) {
      const vh = window.innerHeight;
      const maxScroll = Math.max(1, document.documentElement.scrollHeight - vh);
      const scrollPct = Math.min(100, Math.max(0, Math.round((window.scrollY / maxScroll) * 100)));
      hudPtr.textContent = `X${String(pointerX).padStart(4, '0')} Y${String(pointerY).padStart(4, '0')} · ${String(scrollPct).padStart(2, '0')}%`;
    }
    updateHoveredSlot(pointerX, pointerY);
  };

  function attachObservers() {
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('pointermove', onPointerMove, { passive: true });

    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver?.disconnect();
      resizeObserver = new ResizeObserver(() => scheduleSync());
      const mainEl = document.querySelector('main');
      if (mainEl) resizeObserver.observe(mainEl);
      resizeObserver.observe(document.body);
    }
  }

  function detachObservers() {
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('pointermove', onPointerMove);
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    resizeObserver?.disconnect();
    resizeObserver = null;
  }

  function animateVisibleXRayBoxes(delay = 0.2) {
    const visibleBoxes = pool.filter((s) => s.visible).map((s) => s.el);
    if (!visibleBoxes.length) return;
    xrayCascadeTween?.kill();

    if (prefersReducedMotion()) {
      gsap.set(visibleBoxes, { opacity: 1 });
      return;
    }

    xrayCascadeTween = gsap.fromTo(
      visibleBoxes,
      { opacity: 0 },
      {
        opacity: 1,
        duration: 0.34,
        delay,
        stagger: { amount: 0.26, from: 'start' },
        ease: 'power3.out',
        overwrite: 'auto',
        clearProps: 'opacity',
      }
    );
  }

  function ensureAttached() {
    ensureGridStyles();
    if (!overlay.isConnected) {
      document.body.appendChild(overlay);
    }
  }

  function playEnter() {
    ensureAttached();
    activeTl?.kill();
    xrayCascadeTween?.kill();
    clearScrambleTimers();

    isOpen = true;
    root.dataset.grid = 'on';
    overlay.classList.add('is-mounted');

    buildRulerLabels();
    collectPageElements();
    syncXRayLayout();
    attachObservers();

    const metrics = computeHudMetrics();
    const visibleCols = cols.filter((c) => getComputedStyle(c).display !== 'none');
    const visibleFlashes = visibleCols
      .map((c) => c.querySelector<HTMLElement>('[data-gx-col-flash]'))
      .filter((el): el is HTMLElement => Boolean(el));
    const visibleBadges = visibleCols.flatMap((c) =>
      Array.from(c.querySelectorAll<HTMLElement>('[data-gx-col-badge]'))
    );

    if (prefersReducedMotion()) {
      gsap.set(overlay, { autoAlpha: 1 });
      gsap.set(visibleCols, { scaleY: 1, opacity: 1 });
      gsap.set([baseline, measureEl, datumHeader, axisX, axisY], {
        clipPath: 'inset(0 0 0% 0)',
        opacity: 1,
        scaleX: 1,
        scaleY: 1,
      });
      gsap.set([rulerTop, rulerLeft], { x: 0, y: 0, opacity: 1 });
      gsap.set(brackets, { x: 0, y: 0, opacity: 1 });
      gsap.set([reticle, ...nodes], { scale: 1, rotation: 0, opacity: 1 });
      gsap.set(visibleBadges, { y: 0, opacity: 1 });
      if (hud) gsap.set(hud, { y: 0, autoAlpha: 1 });
      if (hudVp) hudVp.textContent = metrics.vpText;
      if (hudCol) hudCol.textContent = metrics.colText;
      if (hudPtr) hudPtr.textContent = metrics.ptrText;
      if (hudNode) hudNode.textContent = `${String(activeTargetsCount).padStart(2, '0')} BLOCKS LOCKED`;
      animateVisibleXRayBoxes(0);
      return;
    }

    isDecodingHud = true;

    const tl = gsap.timeline({
      defaults: { overwrite: 'auto' },
      onComplete: () => {
        isDecodingHud = false;
        syncXRayLayout();
      },
    });
    activeTl = tl;

    gsap.set(overlay, { autoAlpha: 1 });
    gsap.set(visibleCols, { scaleY: 0, transformOrigin: 'top center', opacity: 1 });
    gsap.set(visibleFlashes, { opacity: 0 });
    gsap.set(visibleBadges, { opacity: 0, y: -6 });
    if (scanH) gsap.set(scanH, { y: '-8vh', scaleX: 0.2, opacity: 0 });
    if (scanV) gsap.set(scanV, { scaleY: 0, opacity: 0, transformOrigin: 'center center' });
    if (baseline) gsap.set(baseline, { clipPath: 'inset(0 0 100% 0)', opacity: 1 });
    if (measureEl) gsap.set(measureEl, { clipPath: 'inset(0 0 100% 0)', opacity: 1 });
    if (datumHeader) gsap.set(datumHeader, { scaleX: 0, transformOrigin: 'left center', opacity: 0 });
    if (axisX) gsap.set(axisX, { scaleX: 0, transformOrigin: 'center center', opacity: 0 });
    if (axisY) gsap.set(axisY, { scaleY: 0, transformOrigin: 'center center', opacity: 0 });
    if (rulerTop) gsap.set(rulerTop, { y: -14, opacity: 0 });
    if (rulerLeft) gsap.set(rulerLeft, { x: -14, opacity: 0 });
    if (frameSpec) gsap.set(frameSpec, { opacity: 0, y: -6 });
    if (reticle) gsap.set(reticle, { scale: 0.25, rotation: 90, opacity: 0 });
    gsap.set(nodes, { scale: 0.2, rotation: 45, opacity: 0 });
    if (hud) gsap.set(hud, { y: 16, autoAlpha: 0 });

    brackets.forEach((b) => {
      const isLeft = b.classList.contains('gx-bracket--tl') || b.classList.contains('gx-bracket--bl');
      const isTop = b.classList.contains('gx-bracket--tl') || b.classList.contains('gx-bracket--tr');
      gsap.set(b, { x: isLeft ? -14 : 14, y: isTop ? -14 : 14, opacity: 0 });
    });

    if (scanH) {
      tl.to(scanH, { scaleX: 1, opacity: 1, duration: 0.14, ease: 'power2.out' }, 0)
        .to(scanH, { y: '108vh', duration: 0.52, ease: 'power3.inOut' }, 0.04)
        .to(scanH, { opacity: 0, duration: 0.16, ease: 'power2.in' }, 0.44);
    }
    if (scanV) {
      tl.to(scanV, { scaleY: 1, opacity: 0.9, duration: 0.24, ease: 'expo.out' }, 0)
        .to(scanV, { opacity: 0, duration: 0.28, ease: 'power2.out' }, 0.22);
    }

    tl.to(visibleCols, { scaleY: 1, duration: 0.48, stagger: { amount: 0.22, from: 'center' }, ease: 'expo.out' }, 0.04);
    tl.fromTo(visibleFlashes, { opacity: 0.34 }, { opacity: 0, duration: 0.46, stagger: { amount: 0.22, from: 'center' }, ease: 'power2.out' }, 0.08);
    if (baseline) tl.to(baseline, { clipPath: 'inset(0 0 0% 0)', duration: 0.5, ease: 'power3.inOut' }, 0.06);
    if (measureEl) tl.to(measureEl, { clipPath: 'inset(0 0 0% 0)', duration: 0.46, ease: 'power3.inOut' }, 0.1);
    if (datumHeader) tl.to(datumHeader, { scaleX: 1, opacity: 1, duration: 0.36, ease: 'expo.out' }, 0.12);
    if (axisX) tl.to(axisX, { scaleX: 1, opacity: 1, duration: 0.42, ease: 'expo.out' }, 0.14);
    if (axisY) tl.to(axisY, { scaleY: 1, opacity: 1, duration: 0.42, ease: 'expo.out' }, 0.14);
    if (rulerTop) tl.to(rulerTop, { y: 0, opacity: 1, duration: 0.32, ease: 'power3.out' }, 0.14);
    if (rulerLeft) tl.to(rulerLeft, { x: 0, opacity: 1, duration: 0.32, ease: 'power3.out' }, 0.16);
    tl.to(brackets, { x: 0, y: 0, opacity: 1, duration: 0.34, stagger: 0.03, ease: 'expo.out' }, 0.16);
    if (reticle) tl.to(reticle, { scale: 1, rotation: 0, opacity: 1, duration: 0.42, ease: 'back.out(1.6)' }, 0.18);
    tl.to(nodes, { scale: 1, rotation: 0, opacity: 1, duration: 0.32, stagger: { amount: 0.18, from: 'center' }, ease: 'back.out(1.5)' }, 0.2);
    if (frameSpec) tl.to(frameSpec, { opacity: 1, y: 0, duration: 0.28, ease: 'power2.out' }, 0.24);
    tl.to(visibleBadges, { opacity: 1, y: 0, duration: 0.26, stagger: { amount: 0.16, from: 'center' }, ease: 'power2.out' }, 0.24);
    if (hud) tl.to(hud, { y: 0, autoAlpha: 1, duration: 0.34, ease: 'expo.out' }, 0.22);

    tl.call(
      () => {
        const live = computeHudMetrics();
        scrambleText(hudVp, live.vpText, 240);
        scrambleText(hudCol, live.colText, 280);
        scrambleText(hudPtr, live.ptrText, 260);
        scrambleText(hudNode, `${String(activeTargetsCount).padStart(2, '0')} BLOCKS LOCKED`, 320);
      },
      undefined,
      0.24
    );

    animateVisibleXRayBoxes(0.18);
  }

  function playExit() {
    activeTl?.kill();
    xrayCascadeTween?.kill();
    clearScrambleTimers();
    detachObservers();

    isOpen = false;
    hoveredSlotIndex = -1;

    const visibleCols = cols.filter((c) => getComputedStyle(c).display !== 'none');
    const visibleBoxes = pool.filter((s) => s.visible).map((s) => s.el);

    const finishClose = () => {
      root.dataset.grid = 'off';
      overlay.classList.remove('is-mounted');
      gsap.set(overlay, { autoAlpha: 0 });
      for (const slot of pool) {
        slot.visible = false;
        slot.target = null;
        slot.lastKey = '';
        slot.el.classList.remove('is-visible', 'is-active', 'is-primary', 'is-secondary');
      }
    };

    if (prefersReducedMotion()) {
      finishClose();
      return;
    }

    const tl = gsap.timeline({ defaults: { overwrite: 'auto' }, onComplete: finishClose });
    activeTl = tl;

    if (hud) tl.to(hud, { y: 12, autoAlpha: 0, duration: 0.18, ease: 'power2.in' }, 0);
    if (visibleBoxes.length) {
      tl.to(visibleBoxes, { opacity: 0, duration: 0.16, stagger: { amount: 0.08, from: 'end' }, ease: 'power2.in' }, 0);
    }
    if (reticle) tl.to(reticle, { scale: 0.3, rotation: -60, opacity: 0, duration: 0.2, ease: 'power2.in' }, 0.02);
    tl.to(nodes, { scale: 0.2, rotation: -45, opacity: 0, duration: 0.18, ease: 'power2.in' }, 0.02);
    tl.to([...brackets, rulerTop, rulerLeft, frameSpec, datumHeader, axisX, axisY].filter(Boolean), { opacity: 0, duration: 0.18, ease: 'power2.in' }, 0.02);
    if (baseline) tl.to(baseline, { clipPath: 'inset(0 0 100% 0)', duration: 0.24, ease: 'power3.in' }, 0.04);
    if (measureEl) tl.to(measureEl, { clipPath: 'inset(0 0 100% 0)', duration: 0.22, ease: 'power3.in' }, 0.04);
    tl.to(visibleCols, { scaleY: 0, transformOrigin: 'top center', duration: 0.26, stagger: { amount: 0.12, from: 'edges' }, ease: 'power3.in' }, 0.05);
  }

  document.addEventListener('astro:after-swap', () => {
    if (!isOpen) return;
    ensureAttached();
    hoveredSlotIndex = -1;
    for (const slot of pool) {
      slot.visible = false;
      slot.target = null;
      slot.lastKey = '';
      slot.el.classList.remove('is-visible', 'is-active', 'is-primary', 'is-secondary');
    }
    detachObservers();
    collectPageElements();
    buildRulerLabels();
    syncXRayLayout();
    attachObservers();
    animateVisibleXRayBoxes(0.05);
  });

  toggleController = (force?: boolean) => {
    const next = typeof force === 'boolean' ? force : !isOpen;
    if (next === isOpen) return;
    if (next) playEnter();
    else playExit();
  };

  return toggleController;
}

export function toggleGridOverlay(force?: boolean) {
  ensureController()(force);
}
