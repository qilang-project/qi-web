/**
 * QiUI 后端协议原生层 —— 深度对接 qi-web / qi-harness / qi-graph：
 *   1. qi.api        带签名 Cookie 的 REST/JSON 客户端，内置 401 鉴权拦截、SHACL 400 解析、
 *                    响应式 resource() 与 action()；
 *   2. qi.live       封装 qi-web 实时 JSON 轨（WS + RFC 6902 Patch / SSE）为响应式 Signal；
 *   3. qi.ai         原生消费 qi-harness SSE 流（渐进 Markdown + 工具进度 + 富卡片）与
 *                    HITL 持久化工作流中断/恢复状态机。
 */
import { batch, effect, onCleanup, signal, type ReadonlySignal, type Signal } from './signals';
import { applyPatch, type Operation } from '../json-patch';
import { qiLiveJson, qiLiveJsonSSE, type LiveJsonOpts, type LiveJsonSseOpts } from '../live-json';
import { qiRich } from '../rich';
import {
  AgentStreamAccumulator,
  aiChatStream,
  createChatSession,
  formatToolCall,
  parseAgentStream,
} from './agent';

export type {
  AgentChatStreamHandle,
  AgentChatStreamOptions,
  AgentStep,
  AgentStreamSnapshot,
  AgentToolCall,
  ParsedAgentMessage,
  ToolDescriptor,
  ToolLabelMap,
  ToolStatus,
} from './agent';

// ── 1. qi.api ─────────────────────────────────────────────────────

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly data: unknown;

  constructor(status: number, message: string, code = '', data: unknown = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export interface ApiClientOptions {
  baseUrl?: string;
  headers?: Record<string, string>;
  onUnauthorized?: (err: ApiError) => void;
  onError?: (err: ApiError) => void;
}

export interface RequestOptions {
  headers?: Record<string, string>;
  signal?: AbortSignal;
  silent?: boolean;
}

export interface ResourceHandle<T> {
  readonly data: ReadonlySignal<T | null>;
  readonly loading: ReadonlySignal<boolean>;
  readonly error: ReadonlySignal<ApiError | null>;
  reload(): Promise<T | null>;
  mutate(next: T | null): void;
}

export interface ActionHandle<A extends unknown[], R> {
  readonly loading: ReadonlySignal<boolean>;
  readonly error: ReadonlySignal<ApiError | null>;
  readonly data: ReadonlySignal<R | null>;
  run(...args: A): Promise<R>;
}

export interface ApiClient {
  request<T = unknown>(method: string, url: string, body?: unknown, opts?: RequestOptions): Promise<T>;
  get<T = unknown>(url: string, opts?: RequestOptions): Promise<T>;
  post<T = unknown>(url: string, body?: unknown, opts?: RequestOptions): Promise<T>;
  put<T = unknown>(url: string, body?: unknown, opts?: RequestOptions): Promise<T>;
  patch<T = unknown>(url: string, body?: unknown, opts?: RequestOptions): Promise<T>;
  del<T = unknown>(url: string, opts?: RequestOptions): Promise<T>;
  resource<T = unknown>(urlOrFn: string | (() => string | null), initial?: T | null): ResourceHandle<T>;
  action<A extends unknown[], R>(fn: (...args: A) => Promise<R>): ActionHandle<A, R>;
  onUnauthorized(handler: (err: ApiError) => void): void;
  onError(handler: (err: ApiError) => void): void;
}

export function createApi(config: ApiClientOptions = {}): ApiClient {
  const base = (config.baseUrl || '').replace(/\/+$/, '');
  const defaultHeaders = config.headers || {};
  let unauthHandler = config.onUnauthorized || null;
  let errorHandler = config.onError || null;

  async function request<T = unknown>(
    method: string,
    url: string,
    body?: unknown,
    opts: RequestOptions = {},
  ): Promise<T> {
    const fullUrl = url.indexOf('http://') === 0 || url.indexOf('https://') === 0 ? url : base + url;
    const headers: Record<string, string> = { ...defaultHeaders, ...(opts.headers || {}) };
    const init: RequestInit = {
      method,
      credentials: 'same-origin',
      headers,
      signal: opts.signal,
    };
    if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
      if (typeof FormData !== 'undefined' && body instanceof FormData) {
        init.body = body;
      } else {
        if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
        init.body = typeof body === 'string' ? body : JSON.stringify(body);
      }
    }

    const res = await fetch(fullUrl, init);
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }

    if (!res.ok) {
      const obj = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
      const msg = (obj && typeof obj.error === 'string' && obj.error)
        || (obj && typeof obj.message === 'string' && obj.message)
        || (typeof parsed === 'string' && parsed.trim())
        || ('HTTP ' + res.status);
      const code = (obj && typeof obj.error_code === 'string' && obj.error_code)
        || (obj && typeof obj.code === 'string' && obj.code)
        || '';
      const err = new ApiError(res.status, msg, code, parsed);

      if (res.status === 401) {
        if (unauthHandler) unauthHandler(err);
        try { window.dispatchEvent(new CustomEvent('qi:unauthorized', { detail: err })); } catch { /* ignore */ }
      }
      // 同源接口不存在：可能是网页比服务器新，交给版本检查判断
      if (res.status === 404 && url.indexOf('http') !== 0) {
        try { window.dispatchEvent(new CustomEvent('qi:api-missing', { detail: err })); } catch { /* ignore */ }
      }
      if (!opts.silent && errorHandler) errorHandler(err);
      throw err;
    }

    return parsed as T;
  }

  function resource<T = unknown>(
    urlOrFn: string | (() => string | null),
    initial: T | null = null,
  ): ResourceHandle<T> {
    const data = signal<T | null>(initial);
    const loading = signal<boolean>(false);
    const error = signal<ApiError | null>(null);
    let seq = 0;

    const loadUrl = async (targetUrl: string | null): Promise<T | null> => {
      if (!targetUrl) return null;
      const ticket = ++seq;
      loading(true);
      error(null);
      try {
        const res = await request<T>('GET', targetUrl, undefined, { silent: true });
        if (ticket === seq) {
          batch(() => {
            data(res);
            loading(false);
          });
        }
        return res;
      } catch (e) {
        if (ticket === seq) {
          const apiErr = e instanceof ApiError ? e : new ApiError(0, String(e));
          batch(() => {
            error(apiErr);
            loading(false);
          });
        }
        return null;
      }
    };

    if (typeof urlOrFn === 'function') {
      effect(() => {
        const u = urlOrFn();
        void loadUrl(u);
      });
    } else {
      void loadUrl(urlOrFn);
    }

    return {
      data,
      loading,
      error,
      reload() {
        const u = typeof urlOrFn === 'function' ? urlOrFn() : urlOrFn;
        return loadUrl(u);
      },
      mutate(next: T | null) {
        data(next);
      },
    };
  }

  function action<A extends unknown[], R>(fn: (...args: A) => Promise<R>): ActionHandle<A, R> {
    const loading = signal<boolean>(false);
    const error = signal<ApiError | null>(null);
    const data = signal<R | null>(null);

    return {
      loading,
      error,
      data,
      async run(...args: A): Promise<R> {
        batch(() => {
          loading(true);
          error(null);
        });
        try {
          const res = await fn(...args);
          batch(() => {
            data(res);
            loading(false);
          });
          return res;
        } catch (e) {
          const apiErr = e instanceof ApiError ? e : new ApiError(0, String(e));
          batch(() => {
            error(apiErr);
            loading(false);
          });
          throw apiErr;
        }
      },
    };
  }

  return {
    request,
    get: <T = unknown>(url: string, opts?: RequestOptions) => request<T>('GET', url, undefined, opts),
    post: <T = unknown>(url: string, body?: unknown, opts?: RequestOptions) => request<T>('POST', url, body, opts),
    put: <T = unknown>(url: string, body?: unknown, opts?: RequestOptions) => request<T>('PUT', url, body, opts),
    patch: <T = unknown>(url: string, body?: unknown, opts?: RequestOptions) => request<T>('PATCH', url, body, opts),
    del: <T = unknown>(url: string, opts?: RequestOptions) => request<T>('DELETE', url, undefined, opts),
    resource,
    action,
    onUnauthorized(h) { unauthHandler = h; },
    onError(h) { errorHandler = h; },
  };
}

export const api = createApi();

// ── 2. qi.live / qi.liveSSE（把实时 JSON 轨封装成响应式 Signal）──

export interface ReactiveLiveHandle<T> {
  readonly state: ReadonlySignal<T | null>;
  readonly connected: ReadonlySignal<boolean>;
  readonly denied: ReadonlySignal<string | null>;
  readonly lastPatch: ReadonlySignal<Operation[]>;
  push(event: string, payload?: Record<string, unknown>): void;
  close(): void;
}

export function live<T = unknown>(
  wsPathOrOpts: string | (Omit<LiveJsonOpts, 'onState' | 'onPatch'> & { initial?: T | null }),
  extra?: Partial<LiveJsonOpts> & { initial?: T | null },
): ReactiveLiveHandle<T> {
  const opts = typeof wsPathOrOpts === 'string'
    ? { ws: wsPathOrOpts, ...(extra || {}) }
    : wsPathOrOpts;

  const state: Signal<T | null> = signal<T | null>((opts.initial ?? null) as T | null);
  const connected = signal<boolean>(false);
  const denied = signal<string | null>(null);
  const lastPatch = signal<Operation[]>([]);

  const handle = qiLiveJson({
    ws: opts.ws,
    sub: opts.sub,
    hb: opts.hb,
    onOpen() {
      connected(true);
      if (opts.onOpen) opts.onOpen();
    },
    onClose() {
      connected(false);
      if (opts.onClose) opts.onClose();
    },
    onDenied(reason) {
      batch(() => {
        denied(reason);
        connected(false);
      });
      if (opts.onDenied) opts.onDenied(reason);
    },
    onState(next) {
      // 克隆顶层引用以保证 Signal 判定值变化
      const cloned = next && typeof next === 'object'
        ? (Array.isArray(next) ? next.slice() : { ...(next as Record<string, unknown>) })
        : next;
      state(cloned as T);
    },
    onPatch(ops) {
      lastPatch(ops);
    },
    onCommands: opts.onCommands,
  });

  onCleanup(() => handle.close());

  return {
    state,
    connected,
    denied,
    lastPatch,
    push: (ev, payload) => handle.push(ev, payload),
    close: () => handle.close(),
  };
}

export interface ReactiveSseHandle<T> {
  readonly state: ReadonlySignal<T | null>;
  readonly lastPatch: ReadonlySignal<Operation[]>;
  close(): void;
}

export function liveSSE<T = unknown>(
  urlOrOpts: string | (Omit<LiveJsonSseOpts, 'onState' | 'onPatch'> & { initial?: T | null }),
): ReactiveSseHandle<T> {
  const opts = typeof urlOrOpts === 'string' ? { url: urlOrOpts } : urlOrOpts;
  const state = signal<T | null>((opts.initial ?? null) as T | null);
  const lastPatch = signal<Operation[]>([]);

  const handle = qiLiveJsonSSE({
    url: opts.url,
    onState(next) {
      const cloned = next && typeof next === 'object'
        ? (Array.isArray(next) ? next.slice() : { ...(next as Record<string, unknown>) })
        : next;
      state(cloned as T);
    },
    onPatch(ops) {
      lastPatch(ops);
    },
    onCommands: opts.onCommands,
    onHtml: opts.onHtml,
    onError: opts.onError,
  });

  const close = () => { if (handle) handle.close(); };
  onCleanup(close);
  return { state, lastPatch, close };
}

// ── 3. qi.ai（原生对接 qi-harness 流式 SSE 与 HITL 工作流）─────────

export interface AiStreamOptions {
  url: string;
  target?: HTMLElement | null;
  actionUrl?: string;
  onChunk?: (chunk: string, fullText: string) => void;
  onDone?: (fullText: string) => void;
  onError?: (err: Event) => void;
}

export interface AiStreamHandle {
  readonly text: ReadonlySignal<string>;
  readonly streaming: ReadonlySignal<boolean>;
  readonly activeTool: ReadonlySignal<string>;
  readonly error: ReadonlySignal<boolean>;
  abort(): void;
}

function parseToolName(line: string): string {
  const m = line.match(/\[TOOL\s+([^\s{\]]+)/);
  return m ? m[1] : '';
}

export function aiStream(opts: AiStreamOptions): AiStreamHandle {
  const text = signal<string>('');
  const streaming = signal<boolean>(true);
  const activeTool = signal<string>('');
  const error = signal<boolean>(false);

  const es = new EventSource(opts.url);
  let closed = false;

  const finish = () => {
    if (closed) return;
    closed = true;
    es.close();
    batch(() => {
      streaming(false);
      activeTool('');
    });
    if (opts.onDone) opts.onDone(text.peek());
  };

  es.addEventListener('message', (e) => {
    const data = String((e as MessageEvent).data ?? '');
    if (data === '[DONE]') {
      finish();
      return;
    }
    if (data.indexOf('[TOOL') >= 0) {
      activeTool(parseToolName(data));
      return;
    }
    const next = text.peek() + data;
    batch(() => {
      activeTool('');
      text(next);
    });
    if (opts.target) qiRich(opts.target, next, opts.actionUrl || '');
    if (opts.onChunk) opts.onChunk(data, next);
  });

  es.addEventListener('done', finish);
  es.onerror = (ev) => {
    error(true);
    finish();
    if (opts.onError) opts.onError(ev);
  };

  const abort = () => finish();
  onCleanup(abort);
  return { text, streaming, activeTool, error, abort };
}

export interface WorkflowOptions {
  runUrl: string;
  resumeUrl: string;
  client?: ApiClient;
}

export interface WorkflowStateResponse {
  ok?: boolean;
  run_id?: string;
  interrupted?: boolean;
  interrupt_question?: string;
  state?: Record<string, unknown>;
}

export interface WorkflowHandle {
  readonly running: ReadonlySignal<boolean>;
  readonly interrupted: ReadonlySignal<boolean>;
  readonly runId: ReadonlySignal<string>;
  readonly question: ReadonlySignal<string>;
  readonly state: ReadonlySignal<Record<string, unknown> | null>;
  readonly error: ReadonlySignal<string | null>;
  run(payload?: Record<string, unknown>): Promise<WorkflowStateResponse>;
  resume(decision: string, extra?: Record<string, unknown>): Promise<WorkflowStateResponse>;
  reset(): void;
}

export function aiWorkflow(opts: WorkflowOptions): WorkflowHandle {
  const client = opts.client || api;
  const running = signal<boolean>(false);
  const interrupted = signal<boolean>(false);
  const runId = signal<string>('');
  const question = signal<string>('');
  const state = signal<Record<string, unknown> | null>(null);
  const error = signal<string | null>(null);

  const applyResp = (res: WorkflowStateResponse) => {
    batch(() => {
      runId(res.run_id || runId.peek());
      interrupted(Boolean(res.interrupted));
      question(res.interrupt_question || '');
      state(res.state || null);
      running(false);
    });
  };

  return {
    running,
    interrupted,
    runId,
    question,
    state,
    error,
    async run(payload: Record<string, unknown> = {}) {
      batch(() => {
        running(true);
        error(null);
      });
      try {
        const res = await client.post<WorkflowStateResponse>(opts.runUrl, payload);
        applyResp(res);
        return res;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        batch(() => {
          error(msg);
          running(false);
        });
        throw e;
      }
    },
    async resume(decision: string, extra: Record<string, unknown> = {}) {
      batch(() => {
        running(true);
        error(null);
      });
      try {
        const res = await client.post<WorkflowStateResponse>(opts.resumeUrl, {
          run_id: runId.peek(),
          decision,
          ...extra,
        });
        applyResp(res);
        return res;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        batch(() => {
          error(msg);
          running(false);
        });
        throw e;
      }
    },
    reset() {
      batch(() => {
        running(false);
        interrupted(false);
        runId('');
        question('');
        state(null);
        error(null);
      });
    },
  };
}

export const ai = {
  stream: aiStream,
  chatStream: aiChatStream,
  createChatSession,
  parseAgentStream,
  formatToolCall,
  AgentStreamAccumulator,
  workflow: aiWorkflow,
  rich: qiRich,
  patch: applyPatch,
};
