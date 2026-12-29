/**
 * LiveView `lang` 下行指令测试：无刷新同步 <html lang>、document.cookie、
 * window.QI_LIVE.sub.lang 与 CustomEvent("qi:lang")。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  sent: string[] = [];

  constructor(_url: string) {
    MockWebSocket.instances.push(this);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
  }
}

describe('LiveView lang 指令', () => {
  beforeEach(() => {
    vi.resetModules();
    MockWebSocket.instances = [];
    delete window.__qiuiLoaded;
    delete window.QI_LIVE;
    delete window.qiLiveStart;
    document.documentElement.setAttribute('lang', 'zh-CN');
    document.body.innerHTML = '<div id="qi-live"></div>';
    document.cookie = 'qi_lang=; path=/; max-age=0';
    vi.stubGlobal('WebSocket', MockWebSocket);
  });

  it('收到 lang 指令时同步 html[lang]、cookie、订阅载荷并派发 qi:lang', async () => {
    const events: unknown[] = [];
    const listener = (e: Event) => events.push((e as CustomEvent).detail);
    window.addEventListener('qi:lang', listener);

    window.QI_LIVE = { ws: '/ws', sub: { lang: 'zh-CN' }, hb: 0 };
    await import('../src/live');

    expect(MockWebSocket.instances.length).toBe(1);
    const ws = MockWebSocket.instances[0];
    ws.onmessage?.({
      data: JSON.stringify({
        commands: [
          {
            type: 'lang',
            value: 'en-US',
            name: 'qi_lang',
            path: '/',
            maxAge: 31536000,
            sameSite: 'Lax',
          },
        ],
      }),
    });

    expect(document.documentElement.getAttribute('lang')).toBe('en-US');
    expect(document.cookie).toContain('qi_lang=en-US');
    expect((window.QI_LIVE.sub as Record<string, unknown>).lang).toBe('en-US');
    expect(events).toEqual([{ lang: 'en-US' }]);

    window.removeEventListener('qi:lang', listener);
  });
});
