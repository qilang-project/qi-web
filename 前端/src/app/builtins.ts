/**
 * QiUI 开箱即用基础组件集（Light DOM Web Components —— 完整继承并可被 Tailwind CSS 覆写）：
 *   <qi-card title="..." subtitle="...">  带 header / 默认 / footer 具名插槽的卡片
 *   <qi-badge variant="accent|ok|warn|danger|plain">  语义标签
 *   <qi-modal :open="show" title="..." @close="show = false">  支持 Esc 与遮罩关闭的弹窗
 *   <qi-tabs :value="tab" :items="[{id,label}]" @change="tab = $event.detail">  标签页切换栏
 */
import { define } from './component';
import { each, html } from './template';
import { theme } from './theme';
import { signal } from './signals';
import { qiRich } from '../rich';
import {
  parseAgentStream,
  type AgentStep,
  type AgentToolCall,
  type ParsedAgentMessage,
  type ToolLabelMap,
} from './agent';

let registered = false;

export function registerBuiltinComponents(): void {
  if (registered || typeof customElements === 'undefined') return;
  registered = true;

  // 1. <qi-card>
  define<{ title?: string; subtitle?: string }>('qi-card', (props, { slots }) => html`
    <section class="qi-panel">
      ${() => (props.title || slots.has('header')) ? html`
        <header class="qi-between" style="margin-bottom:10px">
          <div>
            ${() => props.title ? html`<h3 style="margin:0;color:var(--qi-ink)">${() => props.title}</h3>` : null}
            ${() => props.subtitle ? html`<div class="qi-muted" style="font-size:12px">${() => props.subtitle}</div>` : null}
          </div>
          <slot name="header"></slot>
        </header>
      ` : null}
      <div><slot></slot></div>
      ${() => slots.has('footer') ? html`<footer style="margin-top:12px;padding-top:10px;border-top:1px solid var(--qi-line)"><slot name="footer"></slot></footer>` : null}
    </section>
  `);

  // 2. <qi-badge>
  define<{ variant?: string }>('qi-badge', (props) => html`<span class=${() => {
    const v = String(props.variant || 'accent');
    return 'qi-badge' + (v === 'ok' ? ' ok' : v === 'plain' ? ' plain' : v === 'solid' ? ' solid' : '');
  }} style=${() => {
    const v = String(props.variant || '');
    if (v === 'danger') return { background: 'var(--qi-danger-soft)', color: 'var(--qi-danger)' };
    if (v === 'warn') return { background: '#fef3c7', color: '#b45309' };
    return {};
  }}><slot></slot></span>`);

  // 3. <qi-modal>
  define<{ open?: boolean; title?: string }>('qi-modal', (props, { emit, onCleanup, slots }) => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && props.open) emit('close');
    };
    window.addEventListener('keydown', onKey);
    onCleanup(() => window.removeEventListener('keydown', onKey));

    return html`
      <div class="qi-modal-backdrop"
           style=${() => ({
             display: props.open ? 'flex' : 'none',
             position: 'fixed',
             inset: '0',
             zIndex: '100005',
             alignItems: 'center',
             justifyContent: 'center',
             background: 'rgba(15,23,42,0.55)',
             backdropFilter: 'blur(3px)',
             padding: '20px',
           })}
           @click.self=${() => emit('close')}>
        <div class="qi-panel" style="width:100%;max-width:520px;max-height:88vh;overflow:auto;">
          <div class="qi-between" style="margin-bottom:12px">
            <h3 style="margin:0;color:var(--qi-ink)">${() => props.title || ''}</h3>
            <button type="button" class="ghost" style="padding:4px 10px;font-size:13px" @click=${() => emit('close')}>关闭</button>
          </div>
          <div><slot></slot></div>
          ${() => slots.has('footer') ? html`<div class="qi-row" style="justify-content:flex-end;margin-top:14px"><slot name="footer"></slot></div>` : null}
        </div>
      </div>
    `;
  });

  // 4. <qi-tabs>
  define<{ value?: string; items?: Array<{ id: string; label: string }> }>('qi-tabs', (props, { emit }) => html`
    <div class="qi-row" role="tablist" style="flex-wrap:wrap;gap:6px">
      ${each(
        () => Array.isArray(props.items) ? props.items : [],
        (it) => it.id,
        (it) => html`
          <button type="button"
                  role="tab"
                  class=${() => (props.value === it.id ? '' : 'quiet')}
                  @click=${() => emit('change', it.id)}>${it.label}</button>
        `,
      )}
    </div>
  `);

  // 5. <qi-theme-toggle> 默认亮/暗色主题切换按钮
  define<{ compact?: boolean }>('qi-theme-toggle', (props) => html`
    <button type="button"
            class="quiet qi-theme-btn"
            aria-label="切换亮暗主题"
            style="display:inline-flex;align-items:center;gap:6px;padding:6px 12px;font-size:13px;"
            @click=${() => theme.toggle()}>
      <span>${() => (theme.resolved() === 'dark' ? '☀' : '☾')}</span>
      ${() => (props.compact ? null : html`<span>${() => (theme.resolved() === 'dark' ? '浅色' : '深色')}</span>`)}
    </button>
  `);

  // 6. <qi-agent-message> 结构化 AI 回复组件（可折叠思考与工具调用过程 + 渐进 Markdown 正文）
  define<{
    text?: string;
    steps?: AgentStep[];
    answer?: string;
    model?: string;
    streaming?: boolean;
    toolLabels?: ToolLabelMap;
    actionUrl?: string;
    defaultOpen?: boolean;
  }>('qi-agent-message', (props) => {
    const userToggled = signal<boolean>(false);
    const manualOpen = signal<boolean>(Boolean(props.defaultOpen));
    const inspectedToolId = signal<string | null>(null);

    const getParsed = (): ParsedAgentMessage => {
      if (Array.isArray(props.steps) && (props.steps.length > 0 || props.answer !== undefined)) {
        const steps = props.steps;
        const tools: AgentToolCall[] = [];
        for (const s of steps) {
          if (s && s.kind === 'tools' && Array.isArray(s.items)) {
            for (const it of s.items) tools.push(it);
          }
        }
        const runningCount = tools.filter((t) => t.status === 'running').length;
        return {
          steps,
          tools,
          answer: String(props.answer || ''),
          hasProcess: steps.length > 0,
          toolCount: tools.length,
          runningCount,
        };
      }
      return parseAgentStream(String(props.text || ''), {
        streaming: Boolean(props.streaming),
        toolLabels: props.toolLabels,
      });
    };

    const isOpen = (p: ParsedAgentMessage): boolean => {
      if (userToggled()) return manualOpen();
      if (props.defaultOpen) return true;
      return Boolean(props.streaming && !p.answer);
    };

    const summaryText = (p: ParsedAgentMessage): string => {
      const streaming = Boolean(props.streaming);
      let active: AgentToolCall | null = null;
      for (let i = p.tools.length - 1; i >= 0; i--) {
        if (p.tools[i].status === 'running') { active = p.tools[i]; break; }
      }
      if (streaming) {
        if (active) {
          const target = active.target ? ' · ' + active.target : '';
          return '正在调用 ' + active.label + target + (p.toolCount > 1 ? ' (' + p.toolCount + ')' : '');
        }
        if (p.toolCount > 0 && !p.answer) {
          return '正在整理结论 · 已调用 ' + p.toolCount + ' 项工具';
        }
        if (p.toolCount > 0) {
          return '生成回答中 · 已调用 ' + p.toolCount + ' 项工具';
        }
        return '正在思考…';
      }
      if (p.toolCount > 0) return '分析过程 · ' + p.toolCount + ' 项工具';
      return '思考过程';
    };

    return html`
      <div class="qi-agent-msg">
        ${() => props.model ? html`<div class="qi-agent-meta">${() => props.model}</div>` : null}
        ${() => {
          const p = getParsed();
          const streaming = Boolean(props.streaming);
          if (!p.hasProcess && !(streaming && !p.answer)) return null;
          const open = isOpen(p);
          const busy = streaming && (!p.answer || p.runningCount > 0);
          const inspected = inspectedToolId();
          const inspectedTool = inspected ? p.tools.find((t) => t.id === inspected) || null : null;

          return html`
            <div class=${'qi-agent-proc' + (open ? ' is-open' : '') + (busy ? ' is-busy' : '')}>
              <button type="button"
                      class="qi-agent-proc-head"
                      @click=${() => {
                        const next = !open;
                        userToggled(true);
                        manualOpen(next);
                      }}>
                <span class="qi-agent-proc-left">
                  ${busy
                    ? html`<span class="qi-agent-spin" aria-hidden="true"></span>`
                    : html`<span class="qi-agent-check" aria-hidden="true">✓</span>`}
                  <span class="qi-agent-proc-title">${summaryText(p)}</span>
                </span>
                <span class="qi-agent-chev" aria-hidden="true">▾</span>
              </button>
              ${open ? html`
                <div class="qi-agent-proc-body">
                  ${p.steps.map((step) => {
                    if (step.kind === 'thought') {
                      return html`<div class="qi-agent-thought">${step.text}</div>`;
                    }
                    return html`
                      <div class="qi-agent-tools">
                        ${step.items.map((tc) => html`
                          <button type="button"
                                  class=${'qi-tool-chip is-' + tc.status + (inspected === tc.id ? ' is-selected' : '')}
                                  title=${tc.argsText ? (tc.name + ' ' + tc.argsText) : tc.name}
                                  @click=${() => {
                                    if (!tc.argsText && !tc.summary) return;
                                    inspectedToolId(inspected === tc.id ? null : tc.id);
                                  }}>
                            <span class="qi-tool-dot" aria-hidden="true">${tc.status === 'running' ? '' : tc.status === 'error' ? '!' : '✓'}</span>
                            <span class="qi-tool-label">${tc.label}</span>
                            ${tc.target ? html`<span class="qi-tool-target">${tc.target}</span>` : null}
                          </button>
                        `)}
                      </div>
                    `;
                  })}
                  ${inspectedTool && (inspectedTool.argsText || inspectedTool.summary) ? html`
                    <div class="qi-tool-detail">
                      <div class="qi-tool-detail-head">${inspectedTool.name}${inspectedTool.summary ? ' · ' + inspectedTool.summary : ''}</div>
                      ${inspectedTool.argsText ? html`<pre class="qi-tool-detail-pre">${inspectedTool.argsText}</pre>` : null}
                    </div>
                  ` : null}
                </div>
              ` : null}
            </div>
          `;
        }}
        ${() => {
          const p = getParsed();
          if (!p.answer) return null;
          const box = document.createElement('div');
          box.className = 'qi-agent-answer' + (props.streaming ? ' is-streaming' : '');
          qiRich(box, p.answer, props.actionUrl || '');
          return box;
        }}
      </div>
    `;
  });
}
