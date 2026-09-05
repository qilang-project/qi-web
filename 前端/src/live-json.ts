/**
 * qi-web 实时 JSON 轨客户端（对应服务端 实时JSON.qi / 实时广播.qi 的 SSE 订阅）。
 *
 * 与 live.ts 是两份独立产物：这里不碰 DOM、不 morph，只维护一份本地 state，
 * 把服务端推来的 {"json":…} / {"jsonpatch":[…]} 落到 state 上，再回调给页面。
 *
 *   const live = window.qiLiveJson({
 *     ws: '/api/counter/ws',        // 路径或完整 ws(s):// 地址
 *     sub: null,                    // 带准入的路由：首帧 __订阅__ 的载荷
 *     hb: 30000,                    // 心跳毫秒，0 = 关
 *     onState(state) {},            // 首帧、每次补丁应用后都调
 *     onPatch(ops, state) {},       // 只在补丁帧调
 *     onCommands(cmds) {},          // {"commands":[…]}（同 HTML 轨的指令对象）
 *     onDenied(reason) {},          // 准入被拒，已停止重连
 *   });
 *   live.push('加一', {});          // 上行 {"event":"加一","payload":{}}
 *   live.getState(); live.close();
 *
 *   const sse = window.qiLiveJsonSSE({ url: '/api/counter/sse', onState, onPatch, onCommands });
 *   // 只下行：event: json / patch / commands / html；上行自己发 fetch POST
 */
import { applyPatch, type Operation } from './json-patch';

export interface LiveJsonOpts {
  ws: string;
  sub?: Record<string, unknown> | null;
  hb?: number;
  onState?: (state: unknown) => void;
  onPatch?: (ops: Operation[], state: unknown) => void;
  onCommands?: (cmds: unknown[]) => void;
  onDenied?: (reason: string) => void;
  onOpen?: () => void;
  onClose?: () => void;
}

export interface LiveJsonHandle {
  push(event: string, payload?: Record<string, unknown>): void;
  getState(): unknown;
  close(): void;
}

export interface LiveJsonSseOpts {
  url: string;
  onState?: (state: unknown) => void;
  onPatch?: (ops: Operation[], state: unknown) => void;
  onCommands?: (cmds: unknown[]) => void;
  onHtml?: (html: string) => void;
  onError?: (e: Event) => void;
}

export interface LiveJsonSseHandle {
  getState(): unknown;
  close(): void;
}

interface JsonFrame {
  json?: unknown;
  jsonpatch?: Operation[];
  commands?: unknown[];
  denied?: string;
}

function wsUrl(path: string): string {
  if (path.indexOf('ws://') === 0 || path.indexOf('wss://') === 0) return path;
  const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
  return proto + location.host + path;
}

/** 身份字段自动并进每个事件载荷 —— 与 live.ts 同一约定 */
function ident(sub: Record<string, unknown> | null | undefined, p: Record<string, unknown>): Record<string, unknown> {
  if (sub) {
    for (const k of ['token', 'nick', 'memberId']) {
      if (sub[k] !== undefined && p[k] === undefined) p[k] = sub[k];
    }
  }
  return p;
}

export function qiLiveJson(opts: LiveJsonOpts): LiveJsonHandle {
  let ws: WebSocket | null = null;
  let state: unknown = null;
  let delay = 500;
  let denied = false;
  let closed = false;
  let hbTimer: number | null = null;

  function sendRaw(event: string, payload: Record<string, unknown>): void {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ event, payload }));
  }

  function apply(m: JsonFrame): void {
    if (m.denied !== undefined) {
      denied = true;
      if (opts.onDenied) opts.onDenied(m.denied);
      if (ws) { try { ws.close(); } catch { /* 已关 */ } }
      return;
    }
    if (m.json !== undefined) {
      state = m.json;
      if (opts.onState) opts.onState(state);
    }
    if (m.jsonpatch !== undefined) {
      state = applyPatch(state, m.jsonpatch);
      if (opts.onPatch) opts.onPatch(m.jsonpatch, state);
      if (opts.onState) opts.onState(state);
    }
    if (m.commands !== undefined && opts.onCommands) opts.onCommands(m.commands);
  }

  function connect(): void {
    if (closed) return;
    ws = new WebSocket(wsUrl(opts.ws));
    ws.onopen = () => {
      delay = 500;
      if (opts.sub) sendRaw('__订阅__', opts.sub);
      if (hbTimer) clearInterval(hbTimer);
      if (opts.hb && opts.hb > 0) {
        hbTimer = setInterval(() => sendRaw('__心跳__', {}), opts.hb) as unknown as number;
      }
      if (opts.onOpen) opts.onOpen();
    };
    ws.onmessage = (e) => {
      let m: JsonFrame;
      try { m = JSON.parse(e.data); } catch { return; }
      apply(m);
    };
    ws.onclose = () => {
      if (hbTimer) clearInterval(hbTimer);
      hbTimer = null;
      if (opts.onClose) opts.onClose();
      if (denied || closed) return;
      setTimeout(connect, delay);
      delay = Math.min(delay * 2, 8000);
    };
  }

  connect();

  return {
    push(event: string, payload?: Record<string, unknown>): void {
      sendRaw(event, ident(opts.sub, payload ? { ...payload } : {}));
    },
    getState(): unknown { return state; },
    close(): void {
      closed = true;
      if (hbTimer) clearInterval(hbTimer);
      if (ws) { try { ws.close(); } catch { /* 已关 */ } }
    },
  };
}

export function qiLiveJsonSSE(opts: LiveJsonSseOpts): LiveJsonSseHandle | null {
  if (typeof EventSource === 'undefined') return null;
  let state: unknown = null;
  const es = new EventSource(opts.url);
  const parse = (e: MessageEvent): unknown => {
    try { return JSON.parse(e.data); } catch { return undefined; }
  };
  es.addEventListener('json', (e) => {
    const v = parse(e as MessageEvent);
    if (v === undefined) return;
    state = v;
    if (opts.onState) opts.onState(state);
  });
  es.addEventListener('patch', (e) => {
    const ops = parse(e as MessageEvent) as Operation[] | undefined;
    if (!ops) return;
    state = applyPatch(state, ops);
    if (opts.onPatch) opts.onPatch(ops, state);
    if (opts.onState) opts.onState(state);
  });
  es.addEventListener('commands', (e) => {
    const cmds = parse(e as MessageEvent) as unknown[] | undefined;
    if (cmds && opts.onCommands) opts.onCommands(cmds);
  });
  es.addEventListener('html', (e) => {
    if (opts.onHtml) opts.onHtml((e as MessageEvent).data as string);
  });
  if (opts.onError) es.onerror = opts.onError;
  return {
    getState(): unknown { return state; },
    close(): void { es.close(); },
  };
}

declare global {
  interface Window {
    qiLiveJson?: (opts: LiveJsonOpts) => LiveJsonHandle;
    qiLiveJsonSSE?: (opts: LiveJsonSseOpts) => LiveJsonSseHandle | null;
    qiJsonPatch?: (doc: unknown, ops: Operation[]) => unknown;
  }
}

if (typeof window !== 'undefined') {
  window.qiLiveJson = qiLiveJson;
  window.qiLiveJsonSSE = qiLiveJsonSSE;
  window.qiJsonPatch = applyPatch;
}
