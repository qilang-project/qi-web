/**
 * QiUI AI 代理流式协议层 —— 统一 SSE（POST fetch / GET EventSource）+ WebSocket 传输，
 * 内置思考过程（<think> 与工具前中间独白）与工具调用（tool_start/tool_end/[TOOL ...]）结构化解析。
 */
import { batch, onCleanup, signal, type ReadonlySignal } from './signals';

export type ToolStatus = 'running' | 'done' | 'error';

export type ToolDescriptor =
  | string
  | {
      label: string;
      target?: (args: Record<string, unknown>) => string;
    };

export type ToolLabelMap = Record<string, ToolDescriptor>;

export interface AgentToolCall {
  id: string;
  name: string;
  label: string;
  target: string;
  args: Record<string, unknown> | null;
  argsText: string;
  status: ToolStatus;
  summary?: string;
  /** 工具完整返回；服务端打开 配置流事件带工具输出 才有 */
  output?: unknown;
}

export interface AgentUsage {
  prompt: number;
  completion: number;
  total: number;
}

export type AgentStep =
  | { kind: 'thought'; text: string }
  | { kind: 'tools'; items: AgentToolCall[] };

export interface ParsedAgentMessage {
  steps: AgentStep[];
  tools: AgentToolCall[];
  answer: string;
  hasProcess: boolean;
  toolCount: number;
  runningCount: number;
}

export interface AgentStreamSnapshot extends ParsedAgentMessage {
  model: string;
  rawText: string;
  streaming: boolean;
  activeTool: AgentToolCall | null;
  error: string | null;
}

export interface AgentChatStreamOptions {
  url: string;
  transport?: 'auto' | 'sse' | 'eventsource' | 'ws';
  method?: 'POST' | 'GET';
  headers?: Record<string, string>;
  body?: unknown;
  model?: string;
  toolLabels?: ToolLabelMap;
  autoStart?: boolean;
  onUsage?: (usage: AgentUsage) => void;
  onMeta?: (meta: Record<string, unknown>) => void;
  onTool?: (tool: AgentToolCall) => void;
  onUpdate?: (snap: AgentStreamSnapshot) => void;
  onDone?: (snap: AgentStreamSnapshot) => void;
  onError?: (err: Error) => void;
}

export interface AgentChatStreamHandle {
  readonly model: ReadonlySignal<string>;
  readonly steps: ReadonlySignal<AgentStep[]>;
  readonly tools: ReadonlySignal<AgentToolCall[]>;
  readonly answer: ReadonlySignal<string>;
  readonly rawText: ReadonlySignal<string>;
  readonly streaming: ReadonlySignal<boolean>;
  readonly activeTool: ReadonlySignal<AgentToolCall | null>;
  readonly error: ReadonlySignal<string | null>;
  readonly usage: ReadonlySignal<AgentUsage | null>;
  readonly connected: ReadonlySignal<boolean>;
  send(message: string, extra?: Record<string, unknown>): void;
  abort(): void;
}

function tryParseJsonObj(raw: string): Record<string, unknown> | null {
  const s = (raw || '').trim();
  if (!s || s[0] !== '{') return null;
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function defaultTargetFromArgs(args: Record<string, unknown> | null): string {
  if (!args) return '';
  const candidate = args.asset || args.symbol || args.query || args.target || args.title || args.path || args.id;
  if (candidate === undefined || candidate === null) return '';
  const s = String(candidate).trim();
  if (!s) return '';
  return s.length > 26 ? s.slice(0, 26) + '…' : s;
}

export function formatToolCall(
  name: string,
  argsInput: Record<string, unknown> | string | null | undefined,
  status: ToolStatus,
  toolLabels?: ToolLabelMap,
  id?: string,
  summary?: string,
): AgentToolCall {
  let args: Record<string, unknown> | null = null;
  let argsText = '';
  if (typeof argsInput === 'string') {
    argsText = argsInput.trim();
    args = tryParseJsonObj(argsText);
  } else if (argsInput && typeof argsInput === 'object') {
    args = argsInput;
    try {
      argsText = JSON.stringify(argsInput);
    } catch {
      argsText = '';
    }
  }
  const desc = toolLabels ? toolLabels[name] : undefined;
  let label = name;
  let target = '';
  if (typeof desc === 'string') {
    label = desc;
    target = defaultTargetFromArgs(args);
  } else if (desc && typeof desc === 'object') {
    label = desc.label || name;
    target = desc.target && args ? String(desc.target(args) || '') : defaultTargetFromArgs(args);
  } else {
    target = defaultTargetFromArgs(args);
  }
  return {
    id: id || ('t_' + name + '_' + Math.random().toString(36).slice(2, 7)),
    name,
    label,
    target,
    args,
    argsText: argsText === '{}' ? '' : argsText,
    status,
    summary,
  };
}

/**
 * 解析包含 <think>...</think> 与 [TOOL name {json}] 的纯文本流，
 * 把工具调用与调用前中间独白归入可折叠过程 steps，保留真正最终回答在 answer。
 */
export function parseAgentStream(
  rawText: string,
  opts: { streaming?: boolean; toolLabels?: ToolLabelMap } = {},
): ParsedAgentMessage {
  const streaming = Boolean(opts.streaming);
  const toolLabels = opts.toolLabels;
  let src = String(rawText || '');

  const steps: AgentStep[] = [];
  const tools: AgentToolCall[] = [];
  let seq = 0;

  const pushThought = (txt: string) => {
    const clean = txt.trim();
    if (!clean) return;
    const last = steps[steps.length - 1];
    if (last && last.kind === 'thought') {
      last.text = last.text + '\n\n' + clean;
    } else {
      steps.push({ kind: 'thought', text: clean });
    }
  };

  const pushTool = (tc: AgentToolCall) => {
    tools.push(tc);
    const last = steps[steps.length - 1];
    if (last && last.kind === 'tools') {
      last.items.push(tc);
    } else {
      steps.push({ kind: 'tools', items: [tc] });
    }
  };

  // 1. 提取 <think>...</think>（支持流式未闭合标签）
  src = src.replace(/<think>([\s\S]*?)(<\/think>|$)/gi, (_m, inner: string) => {
    pushThought(inner);
    return '';
  });

  // 2. 流式防抖：藏掉行尾尚未收尾的半截 "[TOOL ..." 片段，避免闪烁原始 JSON
  if (streaming) {
    const pendingIdx = src.lastIndexOf('[TOOL');
    if (pendingIdx >= 0) {
      const tail = src.slice(pendingIdx);
      if (tail.indexOf(']') < 0 && tail.indexOf('\n') < 0) {
        src = src.slice(0, pendingIdx);
      }
    }
  }

  // 3. 按 [TOOL <name> <args>] 分段：凡是出现在工具调用之前的正文归为中间思考过程
  const toolRe = /^[ \t]*\[TOOL[ \t]+([^\s\]]+)(?:[ \t]+([^\n]*?))?\][ \t]*$/gm;
  let cursor = 0;
  let m: RegExpExecArray | null;
  let sawTool = false;

  while ((m = toolRe.exec(src)) !== null) {
    const before = src.slice(cursor, m.index).trim();
    if (before) pushThought(before);
    const name = m[1];
    const argsRaw = (m[2] || '').trim();
    const tc = formatToolCall(name, argsRaw, 'done', toolLabels, 't_' + (++seq));
    pushTool(tc);
    sawTool = true;
    cursor = toolRe.lastIndex;
  }

  let answer = src.slice(cursor).trim();

  // 4. 若流尚未结束且最后一批工具之后尚未出现回答正文，则该批工具标记为 running
  if (streaming && sawTool && !answer) {
    const last = steps[steps.length - 1];
    if (last && last.kind === 'tools') {
      last.items.forEach((it) => { it.status = 'running'; });
    }
  }

  const runningCount = tools.filter((t) => t.status === 'running').length;
  return {
    steps,
    tools,
    answer,
    hasProcess: steps.length > 0,
    toolCount: tools.length,
    runningCount,
  };
}

/**
 * 增量流式累加器：同时兼容结构化事件（tool_start/tool_end/thought/delta）
 * 与纯文本内嵌 [TOOL ...] / <think> 标记。
 */
export class AgentStreamAccumulator {
  private readonly toolLabels?: ToolLabelMap;
  private steps: AgentStep[] = [];
  private tools: AgentToolCall[] = [];
  private currentText = '';
  private rawText = '';
  private seq = 0;
  private streaming = true;

  constructor(toolLabels?: ToolLabelMap) {
    this.toolLabels = toolLabels;
  }

  reset(): void {
    this.steps = [];
    this.tools = [];
    this.currentText = '';
    this.rawText = '';
    this.seq = 0;
    this.streaming = true;
  }

  private markPendingToolsDone(): void {
    for (let i = this.tools.length - 1; i >= 0; i--) {
      if (this.tools[i].status === 'running') this.tools[i].status = 'done';
    }
  }

  private pushThought(text: string): void {
    const clean = text.trim();
    if (!clean) return;
    const last = this.steps[this.steps.length - 1];
    if (last && last.kind === 'thought') {
      last.text = last.text + '\n\n' + clean;
    } else {
      this.steps.push({ kind: 'thought', text: clean });
    }
  }

  private pushToolCall(tc: AgentToolCall): void {
    this.tools.push(tc);
    const last = this.steps[this.steps.length - 1];
    if (last && last.kind === 'tools') {
      last.items.push(tc);
    } else {
      this.steps.push({ kind: 'tools', items: [tc] });
    }
  }

  addThought(text: string): void {
    if (!text) return;
    this.pushThought(text);
  }

  startTool(name: string, args?: Record<string, unknown> | string | null): AgentToolCall {
    // 工具调用之前的当前文本属于中间计划/独白，自动折叠进思考过程
    const pending = this.currentText.trim();
    if (pending) {
      this.pushThought(pending);
      this.currentText = '';
    }
    const tc = formatToolCall(name, args, 'running', this.toolLabels, 't_' + (++this.seq));
    this.pushToolCall(tc);
    return tc;
  }

  endTool(name: string, ok = true, summary?: string, output?: unknown): void {
    for (let i = this.tools.length - 1; i >= 0; i--) {
      const t = this.tools[i];
      if (t.name === name && t.status === 'running') {
        t.status = ok ? 'done' : 'error';
        if (summary) t.summary = summary;
        if (output !== undefined) t.output = output;
        return;
      }
    }
  }

  appendDelta(chunk: string): void {
    if (!chunk) return;
    this.rawText += chunk;

    // 若后端发送的是一整行 [TOOL name args]，直接转成结构化工具调用
    const trimmed = chunk.trim();
    const directTool = trimmed.match(/^\[TOOL[ \t]+([^\s\]]+)(?:[ \t]+([\s\S]*))?\]$/);
    if (directTool && trimmed.indexOf('\n') < 0) {
      this.startTool(directTool[1], directTool[2] || '');
      return;
    }

    if (trimmed.length > 0) {
      this.markPendingToolsDone();
    }
    this.currentText += chunk;

    // 兼容跨块拼接形成的完整 [TOOL ...] 行
    const lineToolRe = /(?:^|\n)[ \t]*\[TOOL[ \t]+([^\s\]]+)(?:[ \t]+([^\n]*?))?\][ \t]*(?:\n|$)/;
    let m: RegExpExecArray | null;
    while ((m = lineToolRe.exec(this.currentText)) !== null) {
      const before = this.currentText.slice(0, m.index).trim();
      if (before) this.pushThought(before);
      const tc = formatToolCall(m[1], m[2] || '', 'running', this.toolLabels, 't_' + (++this.seq));
      this.pushToolCall(tc);
      this.currentText = this.currentText.slice(m.index + m[0].length);
    }

    // 兼容完整的 <think>...</think> 块
    const thinkRe = /<think>([\s\S]*?)<\/think>/i;
    let tm: RegExpExecArray | null;
    while ((tm = thinkRe.exec(this.currentText)) !== null) {
      const before = this.currentText.slice(0, tm.index);
      this.pushThought(tm[1]);
      this.currentText = before + this.currentText.slice(tm.index + tm[0].length);
    }
  }

  finish(): void {
    this.streaming = false;
    this.markPendingToolsDone();
    // 收尾未闭合 <think>
    const openThink = this.currentText.match(/<think>([\s\S]*)$/i);
    if (openThink) {
      this.pushThought(openThink[1]);
      this.currentText = this.currentText.slice(0, openThink.index || 0);
    }
  }

  snapshot(model = '', error: string | null = null): AgentStreamSnapshot {
    let answer = this.currentText;
    const extraSteps: AgentStep[] = [];

    if (this.streaming) {
      // 流式中未闭合的 <think> 实时放入思考区
      const openThink = answer.match(/<think>([\s\S]*)$/i);
      if (openThink) {
        const thoughtNow = openThink[1].trim();
        if (thoughtNow) extraSteps.push({ kind: 'thought', text: thoughtNow });
        answer = answer.slice(0, openThink.index || 0);
      }
      // 隐藏尾部尚未闭合的半截 [TOOL ... 防止闪烁
      const pendingTool = answer.lastIndexOf('[TOOL');
      if (pendingTool >= 0) {
        const tail = answer.slice(pendingTool);
        if (tail.indexOf(']') < 0 && tail.indexOf('\n') < 0) {
          answer = answer.slice(0, pendingTool);
        }
      }
    }

    const stepsClone: AgentStep[] = this.steps
      .map((s) =>
        s.kind === 'thought'
          ? ({ kind: 'thought', text: s.text } as AgentStep)
          : ({ kind: 'tools', items: s.items.map((it) => ({ ...it })) } as AgentStep),
      )
      .concat(extraSteps);
    const toolsClone = this.tools.map((it) => ({ ...it }));
    let activeTool: AgentToolCall | null = null;
    for (let i = toolsClone.length - 1; i >= 0; i--) {
      if (toolsClone[i].status === 'running') {
        activeTool = toolsClone[i];
        break;
      }
    }
    const runningCount = toolsClone.filter((t) => t.status === 'running').length;

    return {
      model,
      rawText: this.rawText,
      steps: stepsClone,
      tools: toolsClone,
      answer: answer.trim(),
      hasProcess: stepsClone.length > 0,
      toolCount: toolsClone.length,
      runningCount,
      streaming: this.streaming,
      activeTool,
      error,
    };
  }
}

function toWsUrl(url: string): string {
  if (/^wss?:\/\//i.test(url)) return url;
  if (/^https?:\/\//i.test(url)) return url.replace(/^http/i, 'ws');
  const proto = typeof location !== 'undefined' && location.protocol === 'https:' ? 'wss://' : 'ws://';
  const host = typeof location !== 'undefined' ? location.host : 'localhost';
  return proto + host + (url.startsWith('/') ? url : '/' + url);
}

/**
 * 统一 AI 代理流式客户端：支持 POST SSE、GET EventSource 与 WebSocket 长连接。
 */
export function aiChatStream(opts: AgentChatStreamOptions): AgentChatStreamHandle {
  const model = signal<string>(opts.model || '');
  const steps = signal<AgentStep[]>([]);
  const tools = signal<AgentToolCall[]>([]);
  const answer = signal<string>('');
  const rawText = signal<string>('');
  const streaming = signal<boolean>(false);
  const activeTool = signal<AgentToolCall | null>(null);
  const error = signal<string | null>(null);
  const usage = signal<AgentUsage | null>(null);
  const connected = signal<boolean>(false);

  const acc = new AgentStreamAccumulator(opts.toolLabels);
  let abortCtrl: AbortController | null = null;
  let es: EventSource | null = null;
  let ws: WebSocket | null = null;
  let finished = false;

  const syncSignals = (notifyDone = false) => {
    const snap = acc.snapshot(model.peek(), error.peek());
    batch(() => {
      steps(snap.steps);
      tools(snap.tools);
      answer(snap.answer);
      rawText(snap.rawText);
      streaming(snap.streaming);
      activeTool(snap.activeTool);
    });
    if (opts.onUpdate) opts.onUpdate(snap);
    if (notifyDone && opts.onDone) opts.onDone(snap);
  };

  const handleEvent = (evName: string, rawData: string) => {
    if (evName === 'done' || rawData === '[DONE]') {
      // Ignore trailing done frames after an error already terminated this turn.
      if (!streaming.peek()) return true;
      acc.finish();
      syncSignals(true);
      return true;
    }

    let parsed: Record<string, unknown> | null = null;
    if (rawData && rawData[0] === '{') {
      try {
        const obj = JSON.parse(rawData);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          parsed = obj as Record<string, unknown>;
        }
      } catch {
        parsed = null;
      }
    }

    const type = (parsed && typeof parsed.type === 'string' ? parsed.type : '') || evName || 'delta';

    if (type === 'pong') return false;
    if (type === 'done') {
      if (!streaming.peek()) return true;
      acc.finish();
      syncSignals(true);
      return true;
    }
    if (type === 'meta' && parsed) {
      if (typeof parsed.model === 'string' && parsed.model) model(parsed.model);
      if (opts.onMeta) opts.onMeta(parsed);
      syncSignals(false);
      return false;
    }
    if (type === 'thought') {
      const t = parsed && typeof parsed.t === 'string' ? parsed.t : rawData;
      acc.addThought(t);
      syncSignals(false);
      return false;
    }
    if (type === 'tool_start' && parsed) {
      const name = String(parsed.name || 'tool');
      const argsVal = (parsed.args as Record<string, unknown> | undefined)
        ?? (typeof parsed.args_raw === 'string' ? parsed.args_raw : null);
      const tc = acc.startTool(name, argsVal);
      if (opts.onTool) opts.onTool(tc);
      syncSignals(false);
      return false;
    }
    if (type === 'tool_end' && parsed) {
      const name = String(parsed.name || '');
      const ok = parsed.ok !== false;
      const summary = typeof parsed.summary === 'string' ? parsed.summary : undefined;
      acc.endTool(name, ok, summary, parsed.output);
      syncSignals(false);
      return false;
    }
    if (type === 'error') {
      const msg = (parsed && typeof parsed.error === 'string' ? parsed.error : '') || rawData || '流式请求失败';
      error(msg);
      acc.finish();
      syncSignals(false);
      if (opts.onError) opts.onError(new Error(msg));
      return true;
    }

    if (type === 'usage' && parsed) {
      const u = {
        prompt: Number(parsed.prompt || 0),
        completion: Number(parsed.completion || 0),
        total: Number(parsed.total || 0),
      };
      usage(u);
      if (opts.onUsage) opts.onUsage(u);
      return false;
    }
    // 不认识的事件不能当正文显示
    if (parsed && typeof parsed.type === 'string' && type !== 'delta' && type !== 'message') return false;

    // delta / message
    const chunk = parsed && typeof parsed.t === 'string' ? parsed.t : rawData;
    if (chunk) {
      acc.appendDelta(chunk);
      syncSignals(false);
    }
    return false;
  };

  const detectedTransport = opts.transport && opts.transport !== 'auto'
    ? opts.transport
    : /^wss?:\/\//i.test(opts.url)
      ? 'ws'
      : opts.method === 'GET' && opts.body === undefined
        ? 'eventsource'
        : 'sse';

  const startPostSse = async (payloadOverride?: unknown) => {
    acc.reset();
    finished = false;
    error(null);
    usage(null);
    streaming(true);
    syncSignals(false);

    abortCtrl = new AbortController();
    const method = opts.method || (payloadOverride !== undefined || opts.body !== undefined ? 'POST' : 'GET');
    const headers: Record<string, string> = { ...(opts.headers || {}) };
    const bodyVal = payloadOverride !== undefined ? payloadOverride : opts.body;
    const init: RequestInit = {
      method,
      credentials: 'same-origin',
      headers,
      signal: abortCtrl.signal,
    };
    if (bodyVal !== undefined && method !== 'GET') {
      if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
      init.body = typeof bodyVal === 'string' ? bodyVal : JSON.stringify(bodyVal);
    }

    try {
      const res = await fetch(opts.url, init);
      if (!res.ok) {
        const txt = await res.text();
        let msg = 'HTTP ' + res.status;
        try {
          const j = JSON.parse(txt);
          if (j && typeof j.error === 'string') msg = j.error;
        } catch {
          if (txt.trim()) msg = txt.trim();
        }
        throw new Error(msg);
      }

      const reader = res.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null;
      if (!reader) {
        const txt = await res.text();
        try {
          const j = JSON.parse(txt);
          if (j && typeof j.reply === 'string') acc.appendDelta(j.reply);
          else acc.appendDelta(txt);
        } catch {
          acc.appendDelta(txt);
        }
        acc.finish();
        finished = true;
        syncSignals(true);
        return;
      }

      const dec = new TextDecoder();
      let buf = '';
      let curEv = 'message';
      let curData: string[] = [];

      const flushFrame = () => {
        if (curData.length === 0) return false;
        const payload = curData.join('\n');
        const ev = curEv;
        curEv = 'message';
        curData = [];
        return handleEvent(ev, payload);
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const raw of lines) {
          const line = raw.replace(/\r$/, '');
          if (line === '') {
            if (flushFrame()) {
              finished = true;
              break;
            }
          } else if (line.startsWith('event:')) {
            curEv = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            curData.push(line.slice(5).replace(/^ /, ''));
          }
        }
        if (finished) break;
      }
      if (!finished) {
        flushFrame();
        if (streaming.peek()) {
          acc.finish();
          finished = true;
          syncSignals(true);
        }
      }
    } catch (e) {
      if ((e as { name?: string })?.name === 'AbortError') {
        acc.finish();
        syncSignals(false);
        return;
      }
      const err = e instanceof Error ? e : new Error(String(e));
      error(err.message);
      acc.finish();
      syncSignals(false);
      if (opts.onError) opts.onError(err);
    }
  };

  const startEventSource = () => {
    acc.reset();
    finished = false;
    error(null);
    usage(null);
    streaming(true);
    syncSignals(false);

    es = new EventSource(opts.url);
    const bind = (ev: string) => {
      es!.addEventListener(ev, (e) => {
        const done = handleEvent(ev, String((e as MessageEvent).data ?? ''));
        if (done && es) {
          es.close();
          es = null;
        }
      });
    };
    ['message', 'meta', 'thought', 'tool_start', 'tool_end', 'usage', 'delta', 'error', 'done'].forEach(bind);
    es.onerror = () => {
      if (streaming.peek()) {
        const err = new Error('SSE 连接中断');
        error(err.message);
        acc.finish();
        syncSignals(false);
        if (opts.onError) opts.onError(err);
      }
      if (es) {
        es.close();
        es = null;
      }
    };
  };

  const pendingWsPayloads: string[] = [];

  const ensureWs = () => {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    ws = new WebSocket(toWsUrl(opts.url));
    ws.onopen = () => {
      connected(true);
      while (pendingWsPayloads.length > 0 && ws && ws.readyState === WebSocket.OPEN) {
        ws.send(pendingWsPayloads.shift()!);
      }
    };
    ws.onmessage = (e) => {
      handleEvent('message', String(e.data ?? ''));
    };
    ws.onerror = () => {
      const err = new Error('WebSocket 连接异常');
      error(err.message);
      if (streaming.peek()) {
        acc.finish();
        syncSignals(false);
      }
      if (opts.onError) opts.onError(err);
    };
    ws.onclose = () => {
      connected(false);
      if (streaming.peek()) {
        acc.finish();
        syncSignals(false);
      }
    };
  };

  const send = (message: string, extra?: Record<string, unknown>) => {
    const payload = { message, ...(extra || {}) };
    if (detectedTransport === 'ws') {
      acc.reset();
      error(null);
      usage(null);
      streaming(true);
      syncSignals(false);
      const frame = JSON.stringify(payload);
      ensureWs();
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(frame);
      else pendingWsPayloads.push(frame);
      return;
    }
    void startPostSse(payload);
  };

  const abort = () => {
    if (abortCtrl) {
      abortCtrl.abort();
      abortCtrl = null;
    }
    if (es) {
      es.close();
      es = null;
    }
    if (ws) {
      ws.close();
      ws = null;
      connected(false);
    }
    if (streaming.peek()) {
      acc.finish();
      syncSignals(false);
    }
  };

  if (opts.autoStart !== false) {
    if (detectedTransport === 'ws') {
      ensureWs();
      if (opts.body !== undefined) {
        const payload = typeof opts.body === 'string' ? { message: opts.body } : (opts.body as Record<string, unknown>);
        send(String(payload.message || ''), payload);
      }
    } else if (detectedTransport === 'eventsource') {
      startEventSource();
    } else {
      void startPostSse();
    }
  }

  onCleanup(abort);

  return {
    model,
    steps,
    tools,
    answer,
    rawText,
    streaming,
    activeTool,
    error,
    usage,
    connected,
    send,
    abort,
  };
}

export interface ChatSessionMessage {
  id: string;
  role: 'user' | 'assistant';
  label: string;
  text: string;
  steps?: AgentStep[];
  answer?: string;
  streaming?: boolean;
}

export interface ChatSessionOptions {
  url: string;
  method?: 'POST' | 'GET';
  toolLabels?: ToolLabelMap;
  scrollSelector?: string;
  getModel?: () => string;
  getMessages: () => ChatSessionMessage[];
  setBusy?: (busy: boolean) => void;
  onDone?: (snap: AgentStreamSnapshot) => void;
}

export interface ChatSessionController {
  send(userDisplayText: string, body?: unknown): boolean;
  abort(): void;
  isBusy(): boolean;
  waitingFirstByte(): boolean;
}

/**
 * 复用型 AI 流式对话会话控制器：自动维护消息数组、首字等待态、工具步骤累加、滚底与中止。
 */
export function createChatSession(opts: ChatSessionOptions): ChatSessionController {
  let activeStream: AgentChatStreamHandle | null = null;
  let busy = false;

  const setBusy = (v: boolean) => {
    busy = v;
    if (opts.setBusy) opts.setBusy(v);
  };

  const scrollDown = () => {
    if (!opts.scrollSelector || typeof document === 'undefined') return;
    queueMicrotask(() => {
      const el = document.querySelector(opts.scrollSelector!);
      if (el) el.scrollTop = el.scrollHeight;
    });
  };

  const abort = () => {
    if (activeStream) {
      activeStream.abort();
      activeStream = null;
    }
    setBusy(false);
  };

  const send = (userDisplayText: string, body?: unknown): boolean => {
    const msg = String(userDisplayText || '').trim();
    if (!msg || busy) return false;
    const list = opts.getMessages();
    list.push({ id: 'u' + Date.now() + '_' + Math.random().toString(36).slice(2, 5), role: 'user', label: '', text: msg });
    scrollDown();
    setBusy(true);

    const replyId = 'a' + Date.now() + '_' + Math.random().toString(36).slice(2, 5);
    let replyIdx = -1;
    const fallbackModel = (opts.getModel && opts.getModel()) || 'AI';

    const ensureReply = (snap: Partial<AgentStreamSnapshot>) => {
      if (replyIdx < 0) {
        replyIdx = list.length;
        list.push({
          id: replyId,
          role: 'assistant',
          label: snap.model || fallbackModel,
          text: snap.rawText || '',
          steps: snap.steps || [],
          answer: snap.answer || '',
          streaming: Boolean(snap.streaming),
        });
      } else {
        const m = list[replyIdx];
        if (!m) return;
        m.label = snap.model || m.label;
        m.text = snap.rawText || '';
        m.steps = snap.steps || [];
        m.answer = snap.answer || '';
        m.streaming = Boolean(snap.streaming);
      }
      scrollDown();
    };

    activeStream = aiChatStream({
      url: opts.url,
      method: opts.method || 'POST',
      body: body !== undefined ? body : { message: msg },
      model: fallbackModel,
      toolLabels: opts.toolLabels,
      onUpdate(snap) {
        if (snap.hasProcess || snap.answer || snap.rawText) ensureReply(snap);
      },
      onDone(snap) {
        ensureReply({
          ...snap,
          answer: (replyIdx < 0 && !snap.answer && !snap.hasProcess) ? '（未收到模型回复）' : snap.answer,
          streaming: false,
        });
        activeStream = null;
        setBusy(false);
        scrollDown();
        if (opts.onDone) opts.onDone(snap);
      },
      onError(err) {
        const got = replyIdx >= 0 ? list[replyIdx] : null;
        const reason = err.message || '请求失败';
        // 已经收到的步骤和半截回答留着，后面注明中断原因
        ensureReply(
          got && (got.answer || (got.steps && got.steps.length))
            ? {
                rawText: got.text,
                steps: got.steps,
                answer: got.answer ? got.answer + '\n\n> 回答中断：' + reason : '请求失败：' + reason,
                streaming: false,
              }
            : { model: '提示', rawText: '', steps: [], answer: reason, streaming: false },
        );
        activeStream = null;
        setBusy(false);
        scrollDown();
      },
    });
    return true;
  };

  return {
    send,
    abort,
    isBusy: () => busy,
    waitingFirstByte: () => {
      if (!busy) return false;
      const list = opts.getMessages();
      if (!list.length) return true;
      return list[list.length - 1].role === 'user';
    },
  };
}
