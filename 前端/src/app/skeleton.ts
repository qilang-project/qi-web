/**
 * QiUI 骨架屏运行时控制器（window.Qi.skeleton）：
 *   - 接管服务端注入的首屏骨架屏（#qi-boot-skeleton）或按 <html data-qi-skeleton="dashboard|page|card|list|detail"> 客户端启动；
 *   - 默认在 Qi.mount() 完成（移除 q-cloak）后自动平滑淡出；
 *   - 声明 <html data-qi-skeleton-manual> 时保持骨架屏，待业务首屏数据就绪后调用 Qi.skeleton.hide() 撤除；
 *   - 可选 <html data-qi-skeleton-timeout="12000"> 设定兜底自动关闭毫秒数，防止异常卡死。
 */
import { signal, type ReadonlySignal } from './signals';
import { theme } from './theme';

export type SkeletonPreset = 'dashboard' | 'page' | 'card' | 'list' | 'detail';

export interface SkeletonController {
  readonly visible: ReadonlySignal<boolean>;
  readonly presets: readonly SkeletonPreset[];
  show(presetOrHtml?: SkeletonPreset | string): void;
  hide(immediate?: boolean): void;
}

export const SKELETON_PRESETS: readonly SkeletonPreset[] = [
  'dashboard',
  'page',
  'card',
  'list',
  'detail',
] as const;

const BOOT_ID = 'qi-boot-skeleton';

const _visible = signal<boolean>(false);
let _removeTimer: ReturnType<typeof setTimeout> | null = null;
let _timeoutTimer: ReturnType<typeof setTimeout> | null = null;

function clearTimers(): void {
  if (_removeTimer !== null) {
    clearTimeout(_removeTimer);
    _removeTimer = null;
  }
  if (_timeoutTimer !== null) {
    clearTimeout(_timeoutTimer);
    _timeoutTimer = null;
  }
}

function isDarkNow(): boolean {
  if (typeof document === 'undefined') return false;
  const dt = document.documentElement.getAttribute('data-theme');
  if (dt === 'dark') return true;
  if (dt === 'light') return false;
  if (document.documentElement.classList.contains('dark')) return true;
  try {
    return theme.resolved.peek() === 'dark';
  } catch {
    return false;
  }
}

function renderPresetMarkup(presetOrHtml?: string): string {
  const raw = (presetOrHtml || 'page').trim();
  if (raw.charAt(0) === '<') return raw;
  const key = raw.toLowerCase();

  if (key === 'dashboard') {
    return (
      '<div class="qi-bsk-dash">'
      + '<aside class="qi-bsk-side">'
      + '<div class="qi-bsk-brand"><span class="qi-skel qi-skel-circle" style="width:28px;height:28px"></span><span class="qi-skel" style="width:108px;height:18px"></span></div>'
      + '<div class="qi-bsk-nav">'
      + '<span class="qi-skel" style="height:34px;width:100%"></span>'
      + '<span class="qi-skel" style="height:34px;width:88%"></span>'
      + '<span class="qi-skel" style="height:34px;width:92%"></span>'
      + '<span class="qi-skel" style="height:34px;width:82%"></span>'
      + '<span class="qi-skel" style="height:34px;width:76%;margin-top:16px"></span>'
      + '</div>'
      + '</aside>'
      + '<main class="qi-bsk-main">'
      + '<div class="qi-bsk-top"><span class="qi-skel" style="width:180px;height:24px"></span><div class="qi-bsk-actions"><span class="qi-skel" style="width:84px;height:32px"></span><span class="qi-skel" style="width:84px;height:32px"></span></div></div>'
      + '<div class="qi-bsk-kpis">'
      + '<div class="qi-bsk-card"><span class="qi-skel" style="width:45%;height:12px"></span><span class="qi-skel" style="width:72%;height:26px"></span><span class="qi-skel" style="width:55%;height:12px"></span></div>'
      + '<div class="qi-bsk-card"><span class="qi-skel" style="width:45%;height:12px"></span><span class="qi-skel" style="width:68%;height:26px"></span><span class="qi-skel" style="width:50%;height:12px"></span></div>'
      + '<div class="qi-bsk-card"><span class="qi-skel" style="width:45%;height:12px"></span><span class="qi-skel" style="width:76%;height:26px"></span><span class="qi-skel" style="width:48%;height:12px"></span></div>'
      + '<div class="qi-bsk-card"><span class="qi-skel" style="width:45%;height:12px"></span><span class="qi-skel" style="width:64%;height:26px"></span><span class="qi-skel" style="width:58%;height:12px"></span></div>'
      + '</div>'
      + '<div class="qi-bsk-card qi-bsk-table">'
      + '<div class="qi-bsk-row"><span class="qi-skel" style="width:160px;height:18px"></span><span class="qi-skel" style="width:96px;height:28px"></span></div>'
      + '<span class="qi-skel" style="height:40px;width:100%"></span>'
      + '<span class="qi-skel" style="height:40px;width:100%"></span>'
      + '<span class="qi-skel" style="height:40px;width:100%"></span>'
      + '<span class="qi-skel" style="height:40px;width:100%"></span>'
      + '<span class="qi-skel" style="height:40px;width:94%"></span>'
      + '</div>'
      + '</main>'
      + '</div>'
    );
  }

  if (key === 'list') {
    return (
      '<div class="qi-bsk-page">'
      + '<div class="qi-bsk-top"><span class="qi-skel" style="width:160px;height:24px"></span><span class="qi-skel" style="width:120px;height:34px"></span></div>'
      + '<div class="qi-bsk-card">'
      + '<div class="qi-bsk-list-row"><span class="qi-skel qi-skel-circle" style="width:36px;height:36px"></span><div class="qi-bsk-col"><span class="qi-skel" style="width:42%;height:15px"></span><span class="qi-skel" style="width:74%;height:12px"></span></div></div>'
      + '<div class="qi-bsk-list-row"><span class="qi-skel qi-skel-circle" style="width:36px;height:36px"></span><div class="qi-bsk-col"><span class="qi-skel" style="width:50%;height:15px"></span><span class="qi-skel" style="width:66%;height:12px"></span></div></div>'
      + '<div class="qi-bsk-list-row"><span class="qi-skel qi-skel-circle" style="width:36px;height:36px"></span><div class="qi-bsk-col"><span class="qi-skel" style="width:38%;height:15px"></span><span class="qi-skel" style="width:80%;height:12px"></span></div></div>'
      + '<div class="qi-bsk-list-row"><span class="qi-skel qi-skel-circle" style="width:36px;height:36px"></span><div class="qi-bsk-col"><span class="qi-skel" style="width:46%;height:15px"></span><span class="qi-skel" style="width:62%;height:12px"></span></div></div>'
      + '</div>'
      + '</div>'
    );
  }

  if (key === 'detail') {
    return (
      '<div class="qi-bsk-page">'
      + '<div class="qi-bsk-top"><span class="qi-skel" style="width:220px;height:26px"></span><span class="qi-skel" style="width:92px;height:32px"></span></div>'
      + '<div class="qi-bsk-card"><span class="qi-skel" style="width:100%;height:200px"></span></div>'
      + '<div class="qi-bsk-card">'
      + '<span class="qi-skel" style="width:38%;height:18px"></span>'
      + '<span class="qi-skel" style="width:100%;height:14px"></span>'
      + '<span class="qi-skel" style="width:96%;height:14px"></span>'
      + '<span class="qi-skel" style="width:78%;height:14px"></span>'
      + '</div>'
      + '</div>'
    );
  }

  // 默认 'page' / 'card'
  return (
    '<div class="qi-bsk-page">'
    + '<div class="qi-bsk-top"><span class="qi-skel" style="width:170px;height:24px"></span><span class="qi-skel" style="width:96px;height:32px"></span></div>'
    + '<div class="qi-bsk-grid">'
    + '<div class="qi-bsk-card"><span class="qi-skel" style="width:48%;height:16px"></span><span class="qi-skel" style="width:100%;height:13px"></span><span class="qi-skel" style="width:84%;height:13px"></span></div>'
    + '<div class="qi-bsk-card"><span class="qi-skel" style="width:44%;height:16px"></span><span class="qi-skel" style="width:100%;height:13px"></span><span class="qi-skel" style="width:76%;height:13px"></span></div>'
    + '</div>'
    + '<div class="qi-bsk-card">'
    + '<span class="qi-skel" style="width:32%;height:18px"></span>'
    + '<span class="qi-skel" style="width:100%;height:14px"></span>'
    + '<span class="qi-skel" style="width:95%;height:14px"></span>'
    + '<span class="qi-skel" style="width:68%;height:14px"></span>'
    + '</div>'
    + '</div>'
  );
}

function show(presetOrHtml: SkeletonPreset | string = 'page'): void {
  if (typeof document === 'undefined') return;
  clearTimers();
  let el = document.getElementById(BOOT_ID);
  if (!el) {
    el = document.createElement('div');
    el.id = BOOT_ID;
    el.setAttribute('data-qi-boot-skeleton', '1');
    el.setAttribute('role', 'status');
    el.setAttribute('aria-busy', 'true');
    el.setAttribute('aria-label', '页面加载中');
    const host = document.body || document.documentElement;
    if (host.firstChild) {
      host.insertBefore(el, host.firstChild);
    } else {
      host.appendChild(el);
    }
  }
  el.classList.remove('is-leaving');
  el.removeAttribute('aria-hidden');
  if (isDarkNow()) el.classList.add('qi-skel-dark');
  else el.classList.remove('qi-skel-dark');
  el.innerHTML = renderPresetMarkup(presetOrHtml);
  _visible(true);
}

function hide(immediate = false): void {
  if (typeof document === 'undefined') return;
  clearTimers();
  _visible(false);
  const el = document.getElementById(BOOT_ID);
  if (!el) return;
  el.setAttribute('aria-hidden', 'true');
  el.removeAttribute('aria-busy');
  if (immediate) {
    if (el.parentNode) el.parentNode.removeChild(el);
    return;
  }
  el.classList.add('is-leaving');
  _removeTimer = setTimeout(() => {
    _removeTimer = null;
    if (el.parentNode) el.parentNode.removeChild(el);
  }, 220);
}

export function isManualSkeleton(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.hasAttribute('data-qi-skeleton-manual');
}

export function initBootSkeleton(): void {
  if (typeof document === 'undefined') return;
  const existing = document.getElementById(BOOT_ID);
  if (existing) {
    if (isDarkNow()) existing.classList.add('qi-skel-dark');
    _visible(true);
  } else {
    const attr = document.documentElement.getAttribute('data-qi-skeleton');
    if (attr !== null) {
      const val = attr.trim().toLowerCase();
      if (val !== 'off' && val !== 'none' && val !== 'false') {
        show(val || 'page');
      }
    }
  }

  // 可选兜底超时（例如 data-qi-skeleton-timeout="12000"），防止手动模式下异常永久遮挡
  const rawTimeout = document.documentElement.getAttribute('data-qi-skeleton-timeout');
  if (rawTimeout && _visible.peek()) {
    const ms = Number(rawTimeout);
    if (Number.isFinite(ms) && ms > 0) {
      _timeoutTimer = setTimeout(() => {
        _timeoutTimer = null;
        if (_visible.peek()) hide();
      }, ms);
    }
  }
}

export function autoHideBootSkeletonIfAllowed(): void {
  if (!_visible.peek()) return;
  if (isManualSkeleton()) return;
  hide();
}

export const skeleton: SkeletonController = {
  visible: _visible as ReadonlySignal<boolean>,
  presets: SKELETON_PRESETS,
  show,
  hide,
};
