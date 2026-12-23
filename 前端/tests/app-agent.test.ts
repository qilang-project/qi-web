import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AgentStreamAccumulator,
  aiChatStream,
  parseAgentStream,
} from '../src/app/agent';
import { registerBuiltinComponents } from '../src/app/builtins';
import { mount } from '../src/app/directives';
import { scope } from '../src/app/component';
import { qiRich } from '../src/rich';

describe('QiUI agent stream parser & accumulator', () => {
  it('separates intermediate narration and [TOOL ...] blocks from final answer', () => {
    const raw = [
      '我来先看当前组合的持仓估值与风险画像，再逐个做体检。',
      '[TOOL get_portfolio {"portfolio": "组合_c318158"}]',
      '[TOOL inspect_graph_health {}]',
      '组合概览已拿到，下面逐票分析。',
      '[TOOL analyze_history {"asset": "NVDA"}]',
      '[TOOL predict_trend {"asset": "NVDA"}]',
      '### 组合健康体检报告\n\n整体风险可控，建议关注半导体集中度。',
    ].join('\n');

    const parsed = parseAgentStream(raw, {
      streaming: false,
      toolLabels: {
        get_portfolio: { label: '查询持仓概览', target: () => '' },
        inspect_graph_health: '图谱体检',
        analyze_history: '技术面分析',
        predict_trend: '走势推演',
      },
    });

    expect(parsed.hasProcess).toBe(true);
    expect(parsed.toolCount).toBe(4);
    expect(parsed.runningCount).toBe(0);
    expect(parsed.steps.length).toBe(4);
    expect(parsed.steps[0]).toEqual({ kind: 'thought', text: '我来先看当前组合的持仓估值与风险画像，再逐个做体检。' });
    expect(parsed.steps[1].kind).toBe('tools');
    if (parsed.steps[1].kind === 'tools') {
      expect(parsed.steps[1].items.map((t) => t.label)).toEqual(['查询持仓概览', '图谱体检']);
    }
    expect(parsed.steps[2]).toEqual({ kind: 'thought', text: '组合概览已拿到，下面逐票分析。' });
    expect(parsed.steps[3].kind).toBe('tools');
    if (parsed.steps[3].kind === 'tools') {
      expect(parsed.steps[3].items.map((t) => t.target)).toEqual(['NVDA', 'NVDA']);
    }
    expect(parsed.answer).toContain('组合健康体检报告');
    expect(parsed.answer).not.toContain('[TOOL');
  });

  it('hides partial [TOOL ... line and extracts <think> while streaming', () => {
    const raw = '<think>先检查波动率</think>\n[TOOL analyze_history {"asset": "GOOGL"}]\n[TOOL predict_tr';
    const parsed = parseAgentStream(raw, { streaming: true });
    expect(parsed.tools.length).toBe(1);
    expect(parsed.tools[0].status).toBe('running');
    expect(parsed.runningCount).toBe(1);
    expect(parsed.answer).toBe('');
  });

  it('handles structured tool_start / tool_end / delta events in AgentStreamAccumulator', () => {
    const acc = new AgentStreamAccumulator({
      get_portfolio: '查持仓',
      analyze_history: '技术面',
    });
    acc.appendDelta('先查组合');
    acc.startTool('get_portfolio', { portfolio: 'p1' });
    let snap = acc.snapshot('deepseek-flash');
    expect(snap.toolCount).toBe(1);
    expect(snap.runningCount).toBe(1);
    expect(snap.steps[0]).toEqual({ kind: 'thought', text: '先查组合' });
    expect(snap.answer).toBe('');

    acc.endTool('get_portfolio', true, '6只标的');
    acc.appendDelta('最终结论：**整体健康**');
    acc.finish();
    snap = acc.snapshot('deepseek-flash');
    expect(snap.runningCount).toBe(0);
    expect(snap.tools[0].status).toBe('done');
    expect(snap.tools[0].summary).toBe('6只标的');
    expect(snap.answer).toBe('最终结论：**整体健康**');
  });
});

describe('QiUI ai.chatStream transports (SSE + WebSocket)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('consumes structured POST SSE frames (meta / tool_start / delta / done)', async () => {
    const chunks = [
      'event: meta\ndata: {"type":"meta","model":"deepseek-flash"}\n\n',
      'event: delta\ndata: {"type":"delta","t":"先拉持仓。"}\n\n',
      'event: tool_start\ndata: {"type":"tool_start","name":"get_portfolio","args":{"portfolio":"p1"}}\n\n',
      'event: delta\ndata: {"type":"delta","t":"### 总结\\n一切正常"}\n\n',
      'event: done\ndata: {"type":"done"}\n\n',
    ];
    const enc = new TextEncoder();
    const stream = new ReadableStream({
      start(ctrl) {
        chunks.forEach((c) => ctrl.enqueue(enc.encode(c)));
        ctrl.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(stream, { status: 200 })));

    let doneSnap: unknown = null;
    const donePromise = new Promise<void>((resolve) => {
      aiChatStream({
        url: '/api/agent/chat/stream',
        method: 'POST',
        body: { message: '体检' },
        toolLabels: { get_portfolio: '查询持仓' },
        onDone(snap) {
          doneSnap = snap;
          resolve();
        },
      });
    });
    await donePromise;
    expect(doneSnap).toBeTruthy();
    const snap = doneSnap as { model: string; toolCount: number; answer: string; steps: unknown[] };
    expect(snap.model).toBe('deepseek-flash');
    expect(snap.toolCount).toBe(1);
    expect(snap.steps.length).toBe(2);
    expect(snap.answer).toContain('总结');
  });

  it('consumes structured WebSocket frames and supports send()', () => {
    const sent: string[] = [];
    class MockWS {
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      constructor(public url: string) {
        queueMicrotask(() => { if (this.onopen) this.onopen(); });
      }
      send(data: string) { sent.push(data); }
      close() { this.readyState = 3; }
    }
    let lastWs: MockWS | null = null;
    vi.stubGlobal('WebSocket', class extends MockWS {
      constructor(url: string) {
        super(url);
        lastWs = this;
      }
    });

    const handle = aiChatStream({
      url: 'ws://127.0.0.1:43928/api/agent/chat/ws',
      transport: 'ws',
      autoStart: false,
      toolLabels: { analyze_history: '技术面' },
    });
    handle.send('分析 NVDA');
    expect(sent.length).toBe(1);
    expect(JSON.parse(sent[0]).message).toBe('分析 NVDA');

    lastWs!.onmessage!({ data: JSON.stringify({ type: 'meta', model: 'deepseek-flash' }) });
    lastWs!.onmessage!({ data: JSON.stringify({ type: 'tool_start', name: 'analyze_history', args: { asset: 'NVDA' } }) });
    expect(handle.activeTool()?.label).toBe('技术面');
    expect(handle.activeTool()?.target).toBe('NVDA');

    lastWs!.onmessage!({ data: JSON.stringify({ type: 'delta', t: 'NVDA 趋势偏强' }) });
    lastWs!.onmessage!({ data: JSON.stringify({ type: 'done' }) });
    expect(handle.streaming()).toBe(false);
    expect(handle.answer()).toBe('NVDA 趋势偏强');
    expect(handle.tools()[0].status).toBe('done');
  });
});

describe('<qi-agent-message> component & qiRich GFM table', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    registerBuiltinComponents();
  });

  it('renders collapsible process card and markdown GFM table cleanly', () => {
    const raw = [
      '先看组合。',
      '[TOOL analyze_history {"asset": "GOOGL"}]',
      '| 标的 | 评分 |\n| --- | --- |\n| GOOGL | +22 |',
    ].join('\n');

    scope('agentMsgTest', () => ({
      text: raw,
      streaming: false,
      labels: { analyze_history: '技术面分析' },
    }));
    document.body.innerHTML = '<div q-scope="agentMsgTest"><qi-agent-message :text="text" :streaming="streaming" :tool-labels="labels" model="deepseek-flash"></qi-agent-message></div>';
    mount(document.body);

    const head = document.querySelector('.qi-agent-proc-head') as HTMLButtonElement;
    expect(head).toBeTruthy();
    expect(head.textContent).toContain('分析过程 · 1 项工具');
    // 完成后默认收起，不遮挡最终结论
    expect(document.querySelector('.qi-agent-proc-body')).toBeNull();
    // 表格已渲染
    const tds = Array.from(document.querySelectorAll('.qi-agent-answer table td')).map((el) => el.textContent);
    expect(tds).toEqual(['GOOGL', '+22']);

    // 点击展开过程，再点工具芯片查看参数
    head.click();
    const chip = document.querySelector('.qi-tool-chip') as HTMLButtonElement;
    expect(chip).toBeTruthy();
    expect(chip.textContent).toContain('技术面分析');
    expect(chip.textContent).toContain('GOOGL');
    chip.click();
    expect(document.querySelector('.qi-tool-detail-pre')?.textContent).toContain('GOOGL');
  });

  it('renders GFM tables and hr in qiRich', () => {
    const el = document.createElement('div');
    qiRich(el, '---\n| A | B |\n|---|---|\n| 1 | **2** |');
    expect(el.querySelector('hr')).toBeTruthy();
    expect(el.querySelectorAll('table th').length).toBe(2);
    expect(el.querySelector('table td b')?.textContent).toBe('2');
  });

  it('upgrades <qi-agent-message> inside q-for template and updates reactive streaming props', () => {
    let refState: Record<string, unknown> | null = null;
    scope('forAgentTest', ({ onMount }) => {
      onMount((s) => { refState = s; });
      return {
        messages: [] as Array<Record<string, unknown>>,
        labels: { advisor_portfolio_audit: '全组合量化体检' },
      };
    });
    document.body.innerHTML = `
      <div q-scope="forAgentTest">
        <template q-for="m in messages" q-key="m.id">
          <qi-agent-message :steps="m.steps" :answer="m.answer" :text="m.text" :model="m.label" :streaming="m.streaming" :tool-labels="labels"></qi-agent-message>
        </template>
      </div>
    `;
    mount(document.body);
    return Promise.resolve().then(() => {
      const msgs = (refState as { messages: Array<Record<string, unknown>> }).messages;
      msgs.push({
        id: 'a1',
        label: 'deepseek-flash',
        text: '',
        steps: [{ kind: 'tools', items: [{ id: 't1', name: 'advisor_portfolio_audit', label: '全组合量化体检', target: '', argsText: '', status: 'running' }] }],
        answer: '',
        streaming: true,
      });

      expect(document.querySelector('.qi-agent-answer')?.textContent).not.toBe('true');
      expect(document.querySelector('.qi-agent-proc-title')?.textContent).toContain('全组合量化体检');

      // 模拟流式推送最终 Markdown 回答并收尾
      msgs[0].steps = [{ kind: 'tools', items: [{ id: 't1', name: 'advisor_portfolio_audit', label: '全组合量化体检', target: '', argsText: '', status: 'done', summary: '已扫描 6 只持仓' }] }];
      msgs[0].answer = '| 标的 | 建议 |\n|---|---|\n| NVDA | **逢低加仓** |';
      msgs[0].streaming = false;

      const ans = document.querySelector('.qi-agent-answer');
      expect(ans?.textContent).toContain('NVDA');
      expect(ans?.querySelector('table td b')?.textContent).toBe('逢低加仓');
    });
  });
});
