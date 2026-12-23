import { describe, it, expect, vi, afterEach } from 'vitest';
import { initTheme, theme } from '../src/app/theme';
import { registerBuiltinComponents } from '../src/app/builtins';
import { enableLiveReload } from '../src/app/live-reload';

describe('QiUI Light/Dark theme & live-reload', () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('Qi.theme 切换 light/dark 并同步 <html data-theme>、.dark 类与 localStorage', () => {
    const bag = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => bag.get(k) ?? null,
        setItem: (k: string, v: string) => { bag.set(k, String(v)); },
      },
    });
    initTheme();
    theme.set('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    theme.toggle();
    expect(theme.resolved()).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(bag.get('qi-theme')).toBe('dark');

    // <qi-theme-toggle> 按钮点击切换主题
    registerBuiltinComponents();
    const host = document.createElement('div');
    host.innerHTML = '<qi-theme-toggle></qi-theme-toggle>';
    document.body.appendChild(host);
    (host.querySelector('button') as HTMLButtonElement).click();
    expect(theme.resolved()).toBe('light');
    document.body.removeChild(host);
  });

  it('live-reload 收到 css_only 更新时热替换 stylesheet 而不整页刷新', async () => {
    vi.useFakeTimers();
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = '/static/app.css';
    document.head.appendChild(link);

    let step = 0;
    globalThis.fetch = vi.fn(async () => {
      step++;
      if (step === 1) {
        return new Response(JSON.stringify({ boot_id: 'b1', version: 1, css_only: false }), { status: 200 });
      }
      return new Response(JSON.stringify({ boot_id: 'b1', version: 2, css_only: true, file: 'app.css' }), { status: 200 });
    }) as typeof fetch;

    const handle = enableLiveReload('/_qi/live-reload', 500);
    await vi.advanceTimersByTimeAsync(520);
    expect(link.getAttribute('href')).toBe('/static/app.css');

    await vi.advanceTimersByTimeAsync(520);
    expect(link.getAttribute('href')).toBe('/static/app.css?_qi_lr=2');

    handle.stop();
    document.head.removeChild(link);
  });

  it('live-reload 遇 404（生产未启用）时自动静默停止轮询', async () => {
    vi.useFakeTimers();
    const mockFetch = vi.fn(async () => new Response('Not Found', { status: 404 }));
    globalThis.fetch = mockFetch as typeof fetch;

    const handle = enableLiveReload('/_qi/live-reload', 200);
    await vi.advanceTimersByTimeAsync(250);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    handle.stop();
  });
});
