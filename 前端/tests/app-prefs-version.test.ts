import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convert, formatMoney, prefs } from '../src/app/prefs';
import { enableVersionCheck, type VersionCheckHandle } from '../src/app/version-check';
import { aiChatStream, createChatSession, type AgentStreamSnapshot, type ChatSessionMessage } from '../src/app/agent';
import { ApiError, createApi } from '../src/app/protocol';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const origFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = origFetch; });

describe('Qi.prefs', () => {
  it('换算与格式化：缺汇率时保留原币种，不当成同一种钱', () => {
    prefs.apply({ currency: 'CNY', rates: { CNY: 1, USD: 7, HKD: 0.9 } });
    expect(convert(100, 'USD', 'CNY')).toBe(700);
    expect(prefs.money(100, 'USD')).toBe('¥700.00');
    expect(convert(100, 'EUR', 'CNY')).toBeNull();
    expect(prefs.money(100, 'EUR')).toContain('€');
    expect(formatMoney(-12.5, 'USD')).toBe('-$12.50');
    expect(formatMoney(1, 'HKD')).toContain('HK$');
  });

  it('auto 按原币种显示，或按传入的币种', () => {
    prefs.apply({ currency: 'auto', rates: { CNY: 1, USD: 7 } });
    expect(prefs.money(10, 'USD')).toBe('$10.00');
    expect(prefs.money(70, 'CNY', 'USD')).toBe('$10.00');
  });

  it('保存成功才生效；失败抛出原因', async () => {
    prefs.apply({ currency: 'CNY', color_scheme: 'green_up' });
    const bodies: string[] = [];
    globalThis.fetch = vi.fn(async (_u: unknown, init?: RequestInit) => { bodies.push(String(init?.body)); return json({ ok: true }); }) as typeof fetch;
    await prefs.save({ color_scheme: 'red_up' });
    expect(JSON.parse(bodies[0])).toEqual({ currency: 'CNY', color_scheme: 'red_up' });
    expect(document.documentElement.getAttribute('data-updown')).toBe('red_up');
    globalThis.fetch = vi.fn(async () => json({ error: '币种无效' }, 400)) as typeof fetch;
    await expect(prefs.save({ currency: 'xx' })).rejects.toThrow('币种无效');
    expect(prefs.currency()).toBe('CNY');
  });
});

describe('版本检查', () => {
  let h: VersionCheckHandle | null = null;
  let status: Record<string, unknown> = {};
  const bar = () => document.getElementById('qi-version-bar')?.textContent || '';
  beforeEach(() => {
    document.getElementById('qi-version-bar')?.remove();
    status = { server: 'a', files: 'a', stale: false };
    globalThis.fetch = vi.fn(async (u: unknown) => (String(u) === '/_qi/version' ? json(status) : json({ error: 'no' }, 404))) as typeof fetch;
  });
  afterEach(() => h?.stop());

  it('网页文件变了提示刷新', async () => {
    h = enableVersionCheck();
    await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1));
    await h.check();
    expect(bar()).toBe('');
    status = { server: 'a', files: 'b', stale: true };
    await h.check();
    expect(bar()).toContain('页面有新版本');
    expect(document.querySelector('#qi-version-bar button')).not.toBeNull();
  });

  it('接口 404 且服务器旧：提示重启；服务器不旧则不打扰', async () => {
    h = enableVersionCheck();
    await h.check();
    await expect(createApi().get('/api/new')).rejects.toBeInstanceOf(ApiError);
    await new Promise((r) => setTimeout(r, 10));
    expect(bar()).toBe('');
    h.stop();
    status = { server: 'a', files: 'b', stale: true };
    h = enableVersionCheck();
    await h.check();
    await expect(createApi().get('/api/new')).rejects.toBeInstanceOf(ApiError);
    await vi.waitFor(() => expect(bar()).toContain('请重启服务器'));
  });

  it('服务端没开版本检查就停止', async () => {
    const f = vi.fn(async () => json({}, 404));
    globalThis.fetch = f as unknown as typeof fetch;
    h = enableVersionCheck();
    await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 5));
    await h.check();
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe('代理流新事件', () => {
  it('中途出错保留半截回答并注明原因', async () => {
    const frames = [{ type: 'delta', t: '前半' }, { type: 'error', error: 'rate limited' }]
      .map((f) => 'event: ' + f.type + '\ndata: ' + JSON.stringify(f) + '\n\n').join('');
    globalThis.fetch = vi.fn(async () => new Response(frames, { headers: { 'Content-Type': 'text/event-stream' } })) as typeof fetch;
    const list: ChatSessionMessage[] = [];
    const chat = createChatSession({ url: '/x', getMessages: () => list });
    chat.send('问');
    await vi.waitFor(() => expect(chat.isBusy()).toBe(false));
    expect(list).toHaveLength(2);
    expect(list[1].answer).toContain('前半');
    expect(list[1].answer).toContain('rate limited');
  });

  it('usage / output 有专门字段，未知事件不混进正文', async () => {
    const frames = [
      { type: 'tool_start', name: 'probe', args: {} },
      { type: 'tool_end', name: 'probe', ok: true, output: { price: 31 } },
      { type: 'delta', t: '答案' },
      { type: 'usage', prompt: 20, completion: 4, total: 24 },
      { type: 'future_event', t: '不该显示' },
      { type: 'done' },
    ].map((f) => 'event: ' + f.type + '\ndata: ' + JSON.stringify(f) + '\n\n').join('');
    globalThis.fetch = vi.fn(async () => new Response(frames, { headers: { 'Content-Type': 'text/event-stream' } })) as typeof fetch;
    const snap = await new Promise<AgentStreamSnapshot>((done) => {
      const chat = aiChatStream({ url: '/x', transport: 'sse', onDone: (s) => { usage = chat.usage(); done(s); } });
      let usage: unknown;
      chat.send('问');
      void vi.waitFor(() => expect(usage).toEqual({ prompt: 20, completion: 4, total: 24 }));
    });
    expect(snap.answer).toBe('答案');
    expect(snap.tools[0].output).toEqual({ price: 31 });
  });
});
