/**
 * Viewport & Reader Scroll Utilities
 *
 * Unifies programmatic scrolling across:
 *   1. Mobile / touch devices (`#app-scroll-container` with `overflow-y: auto` inside a
 *      locked `100dvh` flex shell so the bottom AudioPlayerBar can never be dragged or
 *      displaced by browser toolbar transitions or rubber-band overscroll).
 *   2. Desktop viewports (`window` scrolling with sticky `.app-header`).
 */

export const APP_SCROLL_CONTAINER_ID = 'app-scroll-container';

let cachedScrollContainerEl: HTMLElement | null = null;
let scrollContainerCacheValid = false;
let scrollCacheListenersBound = false;
let cachedDesktopChromeBounds: { top: number; bottom: number; ts: number } | null = null;

function invalidateScrollContainerCache(): void {
  scrollContainerCacheValid = false;
  cachedScrollContainerEl = null;
  cachedDesktopChromeBounds = null;
}

function bindScrollCacheInvalidationListeners(): boolean {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return false;
  }
  if (scrollCacheListenersBound) return true;
  scrollCacheListenersBound = true;
  window.addEventListener('resize', invalidateScrollContainerCache, { passive: true });
  window.addEventListener('orientationchange', invalidateScrollContainerCache, { passive: true });
  if (typeof window.matchMedia === 'function') {
    try {
      const mq = window.matchMedia('(max-width: 960px), (pointer: coarse)');
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', invalidateScrollContainerCache);
      }
    } catch {
      // Ignore matchMedia listener errors in restricted test environments
    }
  }
  return true;
}

export function getActiveScrollContainer(): HTMLElement | null {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return null;
  }
  const canCache = bindScrollCacheInvalidationListeners();
  if (canCache && scrollContainerCacheValid) {
    if (cachedScrollContainerEl === null || cachedScrollContainerEl.isConnected) {
      return cachedScrollContainerEl;
    }
    scrollContainerCacheValid = false;
  }
  const el = document.getElementById(APP_SCROLL_CONTAINER_ID);
  if (!el) {
    if (canCache) {
      cachedScrollContainerEl = null;
      scrollContainerCacheValid = true;
    }
    return null;
  }
  const overflowY = window.getComputedStyle(el).overflowY;
  const resolved = overflowY === 'auto' || overflowY === 'scroll' ? el : null;
  if (canCache) {
    cachedScrollContainerEl = resolved;
    scrollContainerCacheValid = true;
  }
  return resolved;
}

export interface ReadingViewportBounds {
  top: number;
  bottom: number;
  height: number;
  centerY: number;
  container: HTMLElement | null;
}

export function getReadingViewportBounds(): ReadingViewportBounds {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { top: 0, bottom: 800, height: 800, centerY: 360, container: null };
  }

  const container = getActiveScrollContainer();
  if (container) {
    const rect = container.getBoundingClientRect();
    const height = Math.max(160, rect.height);
    return {
      top: rect.top,
      bottom: rect.bottom,
      height,
      centerY: Math.round(rect.top + height * 0.44),
      container,
    };
  }

  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  let top: number;
  let bottom: number;
  if (cachedDesktopChromeBounds && now - cachedDesktopChromeBounds.ts < 1500) {
    top = cachedDesktopChromeBounds.top;
    bottom = cachedDesktopChromeBounds.bottom;
  } else {
    const headerEl = document.querySelector<HTMLElement>('.app-header');
    const footerEl = document.querySelector<HTMLElement>('.audio-player-bar');
    top = headerEl ? Math.max(0, headerEl.getBoundingClientRect().bottom) : 96;
    bottom = footerEl
      ? Math.min(window.innerHeight, footerEl.getBoundingClientRect().top)
      : window.innerHeight - 84;
    cachedDesktopChromeBounds = { top, bottom, ts: now };
  }
  const height = Math.max(160, bottom - top);

  return {
    top,
    bottom,
    height,
    centerY: Math.round(top + height * 0.44),
    container: null,
  };
}

export interface ScrollToReaderOptions {
  behavior?: ScrollBehavior;
  topGap?: number;
  highlight?: boolean;
  block?: 'start' | 'nearest';
}

export function scrollToReaderElement(
  elOrId: HTMLElement | string | null | undefined,
  options: ScrollToReaderOptions = {}
): boolean {
  if (typeof document === 'undefined' || typeof window === 'undefined' || !elOrId) {
    return false;
  }

  const el = typeof elOrId === 'string' ? document.getElementById(elOrId) : elOrId;
  if (!el) return false;

  const {
    behavior = 'smooth',
    topGap = 12,
    highlight = false,
    block = 'start',
  } = options;

  const bounds = getReadingViewportBounds();
  const elRect = el.getBoundingClientRect();

  if (block === 'nearest') {
    const topThreshold = bounds.top + topGap;
    const bottomThreshold = bounds.bottom - topGap;
    if (elRect.top >= topThreshold && elRect.bottom <= bottomThreshold) {
      return true;
    }
  }

  if (bounds.container) {
    const targetScrollTop = Math.max(
      0,
      bounds.container.scrollTop + (elRect.top - bounds.top) - topGap
    );
    bounds.container.scrollTo({
      top: targetScrollTop,
      left: 0,
      behavior,
    });
  } else {
    const targetWindowTop = Math.max(
      0,
      window.scrollY + elRect.top - bounds.top - topGap
    );
    window.scrollTo({
      top: targetWindowTop,
      left: 0,
      behavior,
    });
  }

  if (highlight) {
    el.classList.remove('is-jump-highlighted');
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        el.classList.add('is-jump-highlighted');
      });
    } else {
      el.classList.add('is-jump-highlighted');
    }
    window.setTimeout(() => {
      el.classList.remove('is-jump-highlighted');
    }, 1700);
  }

  return true;
}

let activeScrollRafId: number | null = null;
let activeScrollCancelCleanup: (() => void) | null = null;

export function cancelProgrammaticScroll(): void {
  if (activeScrollRafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(activeScrollRafId);
    activeScrollRafId = null;
  }
  if (activeScrollCancelCleanup) {
    activeScrollCancelCleanup();
    activeScrollCancelCleanup = null;
  }
}

function getCurrentScrollTop(container: HTMLElement | null): number {
  return container ? container.scrollTop : window.scrollY;
}

function setCurrentScrollTop(container: HTMLElement | null, top: number): void {
  const clamped = Math.max(0, top);
  if (container) {
    container.scrollTop = clamped;
  } else {
    window.scrollTo(0, clamped);
  }
}

export function scrollActiveViewportByDeltaY(
  deltaY: number,
  behavior: ScrollBehavior = 'smooth',
  options?: { durationMs?: number }
): void {
  if (typeof window === 'undefined' || !Number.isFinite(deltaY) || Math.abs(deltaY) < 1) {
    return;
  }
  cancelProgrammaticScroll();

  const container = getActiveScrollContainer();
  const startTop = getCurrentScrollTop(container);
  const maxScrollTop = container
    ? Number.isFinite(container.scrollHeight) && Number.isFinite(container.clientHeight)
      ? Math.max(0, container.scrollHeight - container.clientHeight)
      : 0
    : typeof document !== 'undefined'
      ? Math.max(
          0,
          (document.documentElement?.scrollHeight || document.body?.scrollHeight || 0) -
            window.innerHeight
        )
      : 0;
  const rawTarget = Math.max(0, startTop + deltaY);
  const targetTop = maxScrollTop > 0 ? Math.min(maxScrollTop, rawTarget) : rawTarget;
  const dist = targetTop - startTop;
  if (Math.abs(dist) < 2) {
    return;
  }

  const prefersReducedMotion =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const rafFn =
    typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame.bind(window)
      : null;

  if (
    behavior !== 'smooth' ||
    prefersReducedMotion ||
    !rafFn ||
    typeof performance === 'undefined'
  ) {
    const resolvedBehavior: ScrollBehavior = prefersReducedMotion ? 'auto' : behavior;
    if (container && typeof container.scrollTo === 'function') {
      container.scrollTo({ top: targetTop, left: 0, behavior: resolvedBehavior });
    } else if (typeof window.scrollTo === 'function') {
      window.scrollTo({ top: targetTop, left: 0, behavior: resolvedBehavior });
    } else {
      setCurrentScrollTop(container, targetTop);
    }
    return;
  }

  // Responsive ease-out cubic animation (150ms–260ms): cleanly tracks consecutive short verses
  // without native `behavior: 'smooth'` ease-in restarts or lagging behind audio playback.
  const durationMs =
    options?.durationMs ??
    Math.round(Math.max(150, Math.min(260, 140 + Math.abs(dist) * 0.14)));
  const startTime = performance.now();

  const onUserManualScroll = () => {
    cancelProgrammaticScroll();
  };
  const listenTarget: EventTarget = container || window;
  if (typeof listenTarget.addEventListener === 'function') {
    listenTarget.addEventListener('wheel', onUserManualScroll, { passive: true, once: true });
    listenTarget.addEventListener('touchmove', onUserManualScroll, { passive: true, once: true });
    activeScrollCancelCleanup = () => {
      listenTarget.removeEventListener?.('wheel', onUserManualScroll);
      listenTarget.removeEventListener?.('touchmove', onUserManualScroll);
    };
  }

  const step = (now: number) => {
    const t = Math.min(1, Math.max(0, (now - startTime) / durationMs));
    const eased = 1 - (1 - t) * (1 - t) * (1 - t); // cubic ease-out: immediate responsive motion
    setCurrentScrollTop(container, startTop + dist * eased);
    if (t < 1) {
      activeScrollRafId = rafFn(step);
    } else {
      activeScrollRafId = null;
      if (activeScrollCancelCleanup) {
        activeScrollCancelCleanup();
        activeScrollCancelCleanup = null;
      }
    }
  };

  activeScrollRafId = rafFn(step);
}

export function scrollReaderToTop(behavior: ScrollBehavior = 'auto'): void {
  if (typeof window === 'undefined') return;
  cancelProgrammaticScroll();
  const container = getActiveScrollContainer();
  if (container) {
    container.scrollTo({ top: 0, left: 0, behavior });
  } else {
    window.scrollTo({ top: 0, left: 0, behavior });
  }
}
