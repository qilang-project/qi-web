/**
 * qi-web LiveView 加载指示器（对标 Phoenix LiveView topbar + HTMX hx-indicator）：
 *   1. 顶部细进度条（#qi-live-bar）：事件 / 轻路由耗时超过 120ms 自动浮现，回帧时滑至 100% 淡出；
 *      可通过 <html data-qi-indicator="off"> 或 window.QI_LIVE.indicator = 0 关闭。
 *   2. 全局忙态与生命周期事件：body.qi-busy + window CustomEvent 'qi:loading-start' / 'qi:loading-stop'。
 *   3. 定向指示器（data-indicator="#id" / ".cls"）：事件发出期间给目标节点挂 .qi-indicator-active
 *      与 aria-busy="true"，回帧后自动摘除；配合 .qi-indicator / .qi-indicator-show 与骨架屏使用。
 */
import { attr, closestFrom } from './dom';

export type LoadingKind = 'event' | 'patch' | 'connect';

const BAR_ID = 'qi-live-bar';
const BAR_DELAY_MS = 120;

let activeCount = 0;
let barDelayTimer: ReturnType<typeof setTimeout> | null = null;
let barHideTimer: ReturnType<typeof setTimeout> | null = null;
let activeTargets: Element[] = [];
let disabledByCfg = false;

export function setIndicatorDisabled(disabled: boolean): void {
  disabledByCfg = disabled;
}

function isTopbarEnabled(): boolean {
  if (disabledByCfg || typeof document === 'undefined') return false;
  const htmlAttr = (document.documentElement.getAttribute('data-qi-indicator') || '').trim().toLowerCase();
  if (htmlAttr === 'off' || htmlAttr === 'none' || htmlAttr === 'false' || htmlAttr === '0') return false;
  const bodyAttr = document.body
    ? (document.body.getAttribute('data-qi-indicator') || '').trim().toLowerCase()
    : '';
  if (bodyAttr === 'off' || bodyAttr === 'none' || bodyAttr === 'false' || bodyAttr === '0') return false;
  return true;
}

function ensureBar(): HTMLElement | null {
  if (typeof document === 'undefined' || !document.body) return null;
  let bar = document.getElementById(BAR_ID);
  if (!bar) {
    bar = document.createElement('div');
    bar.id = BAR_ID;
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-hidden', 'true');
    document.body.appendChild(bar);
  }
  return bar;
}

function showTopbar(): void {
  if (!isTopbarEnabled()) return;
  if (barHideTimer !== null) {
    clearTimeout(barHideTimer);
    barHideTimer = null;
  }
  const bar = ensureBar();
  if (!bar) return;
  bar.classList.remove('is-done');
  bar.classList.add('is-active');
  bar.removeAttribute('aria-hidden');
}

function finishTopbar(): void {
  if (barDelayTimer !== null) {
    clearTimeout(barDelayTimer);
    barDelayTimer = null;
  }
  if (typeof document === 'undefined') return;
  const bar = document.getElementById(BAR_ID);
  if (!bar || !bar.classList.contains('is-active')) return;
  bar.classList.add('is-done');
  bar.setAttribute('aria-hidden', 'true');
  if (barHideTimer !== null) clearTimeout(barHideTimer);
  barHideTimer = setTimeout(() => {
    barHideTimer = null;
    bar.classList.remove('is-active', 'is-done');
  }, 240);
}

function resolveTargets(el: Element | null): Element[] {
  if (!el || typeof document === 'undefined') return [];
  const holder = closestFrom(el, 'data-indicator');
  if (!holder) return [];
  const sel = (attr(holder, 'data-indicator') || '').trim();
  if (!sel) return [];
  try {
    if (sel.indexOf('closest ') === 0) {
      const target = holder.closest(sel.slice(8).trim());
      return target ? [target] : [];
    }
    return Array.from(document.querySelectorAll(sel));
  } catch {
    return [];
  }
}

export function startLoading(el: Element | null, kind: LoadingKind = 'event', eventName = ''): void {
  if (typeof document === 'undefined') return;
  const targets = resolveTargets(el);
  for (const t of targets) {
    t.classList.add('qi-indicator-active');
    t.setAttribute('aria-busy', 'true');
    activeTargets.push(t);
  }

  activeCount += 1;
  if (activeCount === 1) {
    if (document.body) document.body.classList.add('qi-busy');
    try {
      window.dispatchEvent(new CustomEvent('qi:loading-start', { detail: { kind, event: eventName } }));
    } catch { /* 旧浏览器 */ }
    if (isTopbarEnabled() && barDelayTimer === null) {
      barDelayTimer = setTimeout(() => {
        barDelayTimer = null;
        if (activeCount > 0) showTopbar();
      }, BAR_DELAY_MS);
    }
  }
}

export function stopLoading(kind: LoadingKind = 'event'): void {
  if (typeof document === 'undefined') return;
  for (const t of activeTargets) {
    try {
      t.classList.remove('qi-indicator-active');
      t.removeAttribute('aria-busy');
    } catch { /* 已移除 */ }
  }
  activeTargets = [];

  if (activeCount === 0) return;
  activeCount = 0;
  if (document.body) document.body.classList.remove('qi-busy');
  finishTopbar();
  try {
    window.dispatchEvent(new CustomEvent('qi:loading-stop', { detail: { kind } }));
  } catch { /* 旧浏览器 */ }
}

export function resetIndicatorState(): void {
  if (barDelayTimer !== null) {
    clearTimeout(barDelayTimer);
    barDelayTimer = null;
  }
  if (barHideTimer !== null) {
    clearTimeout(barHideTimer);
    barHideTimer = null;
  }
  activeCount = 0;
  activeTargets = [];
  disabledByCfg = false;
  if (typeof document !== 'undefined') {
    if (document.body) document.body.classList.remove('qi-busy');
    const bar = document.getElementById(BAR_ID);
    if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
  }
}
