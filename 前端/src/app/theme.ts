/**
 * QiUI 默认 Light / Dark / System 主题引擎。
 *
 * 自动同步：
 *   1. <html data-theme="light|dark">  （驱动 qiui.css 与应用自定义 CSS 变量）
 *   2. <html class="dark">             （原生兼容 Tailwind CSS v4 dark:* 工具类）
 *   3. localStorage('qi-theme')        （记住用户偏好）
 *   4. matchMedia('(prefers-color-scheme: dark)') 监听系统切换
 */
import { computed, effect, signal, type ReadonlySignal } from './signals';

export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'qi-theme';

function detectSystemDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

function readInitialMode(): ThemeMode {
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
    } catch { /* ignore */ }
  }
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.getAttribute('data-theme');
    if (attr === 'light' || attr === 'dark' || attr === 'system') return attr;
  }
  return 'system';
}

const systemDark = signal<boolean>(detectSystemDark());
const modeSig = signal<ThemeMode>(readInitialMode());
const resolvedSig: ReadonlySignal<ResolvedTheme> = computed<ResolvedTheme>(() => {
  const m = modeSig();
  if (m === 'light' || m === 'dark') return m;
  return systemDark() ? 'dark' : 'light';
});

let initialized = false;

export function initTheme(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  if (typeof window.matchMedia === 'function') {
    try {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const onChange = (e: MediaQueryListEvent) => systemDark(e.matches);
      if (mq.addEventListener) mq.addEventListener('change', onChange);
    } catch { /* ignore */ }
  }

  effect(() => {
    const res = resolvedSig();
    if (typeof document !== 'undefined') {
      const root = document.documentElement;
      root.setAttribute('data-theme', res);
      root.classList.toggle('dark', res === 'dark');
    }
    try {
      window.dispatchEvent(new CustomEvent('qi:theme', { detail: { mode: modeSig.peek(), resolved: res } }));
    } catch { /* ignore */ }
  });
}

export const theme = {
  mode: modeSig as ReadonlySignal<ThemeMode>,
  resolved: resolvedSig,
  set(next: ThemeMode): void {
    modeSig(next);
    if (typeof window !== 'undefined') {
      try { window.localStorage.setItem(STORAGE_KEY, next); } catch { /* ignore */ }
    }
  },
  toggle(): ResolvedTheme {
    const next: ResolvedTheme = resolvedSig.peek() === 'dark' ? 'light' : 'dark';
    this.set(next);
    return next;
  },
  cycle(): ThemeMode {
    const cur = modeSig.peek();
    const next: ThemeMode = cur === 'light' ? 'dark' : cur === 'dark' ? 'system' : 'light';
    this.set(next);
    return next;
  },
};
