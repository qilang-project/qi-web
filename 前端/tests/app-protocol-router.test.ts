import { describe, it, expect, vi, afterEach } from 'vitest';
import { ApiError, aiWorkflow, createApi, live } from '../src/app/protocol';
import { createRouter } from '../src/app/router';
import { toast } from '../src/app/ui';

describe('QiUI protocol (api / live / ai.workflow) & router', () => {
  const origFetch = globalThis.fetch;
  const origWs = globalThis.WebSocket;

  afterEach(() => {
    globalThis.fetch = origFetch;
    globalThis.WebSocket = origWs;
    vi.restoreAllMocks();
  });

  it('api 解析 SHACL 400 constraint_violation 并在 401 时触发鉴权守卫', async () => {
    const onUnauth = vi.fn();
    const client = createApi({ onUnauthorized: onUnauth });

    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
      const s = String(url);
      if (s.includes('/bad')) {
        return new Response(
          JSON.stringify({ ok: false, error_code: 'constraint_violation', error: '现价必须大于0' }),
          { status: 400 },
        );
      }
      if (s.includes('/secret')) {
        return new Response(JSON.stringify({ error: '请先登录' }), { status: 401 });
      }
      return new Response(JSON.stringify({ ok: true, count: 42 }), { status: 200 });
    }) as typeof fetch;

    const ok = await client.get<{ ok: boolean; count: number }>('/api/ok');
    expect(ok.count).toBe(42);

    await expect(client.post('/api/bad', { price: -1 })).rejects.toMatchObject({
      status: 400,
      code: 'constraint_violation',
      message: '现价必须大于0',
    });

    try {
      await client.get('/api/secret');
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      expect((e as ApiError).status).toBe(401);
    }
    expect(onUnauth).toHaveBeenCalledTimes(1);
  });

  it('qi.live 把 WebSocket 首帧 json 与增量 RFC 6902 jsonpatch 转为响应式 Signal', () => {
    let instance: {
      readyState: number;
      onopen?: () => void;
      onmessage?: (e: { data: string }) => void;
      onclose?: () => void;
      send: ReturnType<typeof vi.fn>;
      close: ReturnType<typeof vi.fn>;
    } | null = null;

    class MockWS {
      readyState = 1;
      onopen?: () => void;
      onmessage?: (e: { data: string }) => void;
      onclose?: () => void;
      send = vi.fn();
      close = vi.fn();
      constructor() { instance = this; }
    }
    globalThis.WebSocket = MockWS as unknown as typeof WebSocket;

    const handle = live<{ total: number; items: string[] }>('/ws/portfolio');
    instance!.onopen?.();
    expect(handle.connected()).toBe(true);

    instance!.onmessage?.({ data: JSON.stringify({ json: { total: 100, items: ['NVDA'] } }) });
    expect(handle.state()).toEqual({ total: 100, items: ['NVDA'] });

    instance!.onmessage?.({
      data: JSON.stringify({
        jsonpatch: [
          { op: 'replace', path: '/total', value: 150 },
          { op: 'add', path: '/items/-', value: 'TSM' },
        ],
      }),
    });
    expect(handle.state()).toEqual({ total: 150, items: ['NVDA', 'TSM'] });

    handle.push('rebalance', { asset: 'NVDA' });
    expect(instance!.send).toHaveBeenCalledWith(JSON.stringify({ event: 'rebalance', payload: { asset: 'NVDA' } }));
    handle.close();
  });

  it('qi.ai.workflow 完整驱动 HITL 中断 -> 审批恢复状态机', async () => {
    const client = createApi();
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes('/run')) {
        return new Response(JSON.stringify({
          ok: true,
          run_id: 'wf_1',
          interrupted: true,
          interrupt_question: 'NVDA 超限，是否减仓？',
          state: { focus_asset: 'NVDA' },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        ok: true,
        run_id: 'wf_1',
        interrupted: false,
        state: { final_summary: '已批准减仓至30%' },
      }), { status: 200 });
    }) as typeof fetch;

    const wf = aiWorkflow({ runUrl: '/api/wf/run', resumeUrl: '/api/wf/resume', client });
    await wf.run({ asset: 'NVDA' });
    expect(wf.interrupted()).toBe(true);
    expect(wf.question()).toContain('NVDA');

    await wf.resume('批准减仓');
    expect(wf.interrupted()).toBe(false);
    expect((wf.state() as { final_summary: string }).final_summary).toContain('30%');
  });

  it('createRouter 支持动态 :param、query 解析与 beforeEach 守卫重定向', () => {
    let authed = false;
    const router = createRouter({
      mode: 'hash',
      routes: [
        { path: '/', name: 'home' },
        { path: '/login', name: 'login' },
        { path: '/assets/:code', name: 'asset-detail' },
      ],
      beforeEach(to) {
        if (to.name === 'asset-detail' && !authed) return '/login';
      },
    });

    router.push('/assets/NVDA?range=20d');
    expect(router.route().name).toBe('login');

    authed = true;
    router.push('/assets/NVDA?range=20d');
    expect(router.route().name).toBe('asset-detail');
    expect(router.route().params.code).toBe('NVDA');
    expect(router.route().query.range).toBe('20d');
    router.destroy();
  });

  it('toast 在页面挂载通知元素', () => {
    toast('持仓已同步', 'ok', 0);
    const el = document.querySelector('#qi-toast-stack .qi-toast-ok');
    expect(el?.textContent).toBe('持仓已同步');
  });
});
