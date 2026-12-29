/**
 * QiUI 开箱即用基础组件集（Light DOM Web Components —— 完整继承并可被页面 CSS / Tailwind 覆写）：
 *   <qi-card title="..." subtitle="...">                     带 header / 默认 / footer 具名插槽的卡片
 *   <qi-badge variant="neutral|plain|accent|ok|warn|danger|solid"> 语义徽章标签
 *   <qi-modal :open="show" title="..." size="sm|md|lg|xl" @close="..."> 弹窗（Esc/遮罩/移动端底部抽屉）
 *   <qi-tabs :value="tab" :items="[{id,label}]" @change="...">          标签页切换栏
 *   <qi-segmented :value="val" :items="[{id,label,badge?}]" @change="..."> 分段切换控件
 *   <qi-kpi-group :cols="4"> + <qi-kpi label="..." :value="..." :sub="..." :tone="up|down|neutral"> 细线指标条
 *   <qi-popover :open="show" align="right|left|top-left|top-right">     点击弹层菜单（自动点外/Esc 关闭）
 *   <qi-drawer :open="show" side="right|left|bottom" width="420px" title="..."> 侧边/底部抽屉
 *   <qi-select :value="val" :options="[{value,label}]" :searchable="false" @change="..."> 自定义下拉框
 *   <qi-empty title="..." description="...">                 空状态占位（支持 icon 与默认操作插槽）
 *   <qi-theme-toggle compact>                                亮/暗主题切换按钮
 *   <qi-agent-message ...>                                   AI 思考/工具调用与渐进 Markdown 正文
 *   <qi-skeleton :loading="busy" variant="text|rect|circle|card|kpi|table|list|chart"> 骨架屏占位/包裹组件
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
    const v = String(props.variant || 'accent').trim().toLowerCase();
    const cls = v === 'ok' || v === 'plain' || v === 'solid' || v === 'warn' || v === 'danger' || v === 'neutral'
      ? (' ' + v)
      : '';
    return 'qi-badge' + cls;
  }}><slot></slot></span>`);

  // 3. <qi-modal>
  define<{ open?: boolean; title?: string; size?: string }>('qi-modal', (props, { emit, onCleanup, slots }) => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && props.open) emit('close');
    };
    window.addEventListener('keydown', onKey);
    onCleanup(() => window.removeEventListener('keydown', onKey));

    const maxWidth = () => {
      const s = String(props.size || 'md').trim().toLowerCase();
      if (s === 'sm') return '420px';
      if (s === 'lg') return '720px';
      if (s === 'xl') return '920px';
      return '540px';
    };

    return html`
      <div class="qi-modal-backdrop"
           style=${() => ({ display: props.open ? 'flex' : 'none' })}
           @click.self=${() => emit('close')}>
        <div class="qi-modal-card qi-panel" style=${() => ({ maxWidth: maxWidth() })} role="dialog" aria-modal="true">
          <div class="qi-modal-head qi-between">
            <h3 class="qi-modal-title">${() => props.title || ''}</h3>
            <button type="button" class="ghost qi-modal-close" aria-label="关闭" @click=${() => emit('close')}>关闭</button>
          </div>
          <div class="qi-modal-body"><slot></slot></div>
          ${() => slots.has('footer') ? html`<div class="qi-modal-foot qi-row"><slot name="footer"></slot></div>` : null}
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

  // 7. <qi-skeleton> 局部骨架屏占位与加载态切换组件
  define<{
    loading?: boolean | string;
    variant?: string;
    lines?: number | string;
    rows?: number | string;
    cols?: number | string;
    count?: number | string;
    width?: string;
    height?: string;
    radius?: string;
    animated?: boolean | string;
  }>('qi-skeleton', (props, { slots }) => {
    const hasSlot = slots.has();
    const parseBool = (v: unknown, fallback: boolean): boolean => {
      if (v === undefined || v === null) return fallback;
      if (typeof v === 'string') {
        const s = v.trim().toLowerCase();
        if (s === 'false' || s === '0' || s === 'no' || s === 'off') return false;
        if (s === 'true' || s === '1' || s === 'yes' || s === 'on' || s === '') return true;
      }
      return Boolean(v);
    };
    const clampInt = (v: unknown, fallback: number, min = 1, max = 20): number => {
      const n = Number(v);
      if (!Number.isFinite(n)) return fallback;
      return Math.max(min, Math.min(max, Math.floor(n)));
    };
    const isLoading = () => parseBool(props.loading, !hasSlot);
    const barClass = () => 'qi-skel' + (parseBool(props.animated, true) ? '' : ' is-static');

    const renderPlaceholder = () => {
      const v = String(props.variant || 'text').trim().toLowerCase();
      const cls = barClass();
      const baseStyle: Record<string, string> = {};
      if (props.radius) baseStyle.borderRadius = String(props.radius);

      if (v === 'circle') {
        const size = String(props.width || props.height || '40px');
        return html`<span class=${cls + ' qi-skel-circle'} style=${{ width: size, height: size }}></span>`;
      }

      if (v === 'rect' || v === 'chart') {
        const h = String(props.height || (v === 'chart' ? '220px' : '120px'));
        const w = String(props.width || '100%');
        return html`<div class=${cls} style=${{ ...baseStyle, width: w, height: h }}></div>`;
      }

      if (v === 'kpi') {
        const count = clampInt(props.count ?? props.cols, 4, 1, 8);
        const items = Array.from({ length: count }, (_, i) => i);
        return html`
          <div class="qi-skel-kpis" style=${{ '--qi-skel-cols': String(count) }}>
            ${items.map(() => html`
              <div class="qi-skel-card">
                <span class=${cls} style="width:46%;height:12px"></span>
                <span class=${cls} style="width:72%;height:26px"></span>
                <span class=${cls} style="width:54%;height:12px"></span>
              </div>
            `)}
          </div>
        `;
      }

      if (v === 'table') {
        const rows = clampInt(props.rows, 4, 1, 20);
        const cols = clampInt(props.cols, 4, 1, 10);
        const rArr = Array.from({ length: rows }, (_, i) => i);
        const cArr = Array.from({ length: cols }, (_, i) => i);
        return html`
          <div class="qi-skel-table">
            <div class="qi-skel-tr" style=${{ '--qi-skel-cols': String(cols) }}>
              ${cArr.map(() => html`<span class=${cls} style="height:12px;width:65%"></span>`)}
            </div>
            ${rArr.map((ri) => html`
              <div class="qi-skel-tr" style=${{ '--qi-skel-cols': String(cols) }}>
                ${cArr.map((ci) => html`<span class=${cls} style=${{ height: '14px', width: (ci === cols - 1 ? ((ri % 2 === 0 ? 72 : 58) + '%') : '88%') }}></span>`)}
              </div>
            `)}
          </div>
        `;
      }

      if (v === 'list') {
        const rows = clampInt(props.rows ?? props.lines, 4, 1, 20);
        const rArr = Array.from({ length: rows }, (_, i) => i);
        return html`
          <div class="qi-skel-card">
            ${rArr.map((i) => html`
              <div class="qi-skel-list-item">
                <span class=${cls + ' qi-skel-circle'} style="width:34px;height:34px"></span>
                <div class="qi-skel-list-body">
                  <span class=${cls} style=${{ width: (36 + (i % 3) * 12) + '%', height: '14px' }}></span>
                  <span class=${cls} style=${{ width: (66 + (i % 2) * 16) + '%', height: '12px' }}></span>
                </div>
              </div>
            `)}
          </div>
        `;
      }

      if (v === 'card') {
        const lines = clampInt(props.lines, 3, 1, 12);
        const lArr = Array.from({ length: lines }, (_, i) => i);
        return html`
          <div class="qi-skel-card">
            <span class=${cls} style="width:42%;height:18px"></span>
            ${lArr.map((i) => html`
              <span class=${cls} style=${{ width: i === lines - 1 && lines > 1 ? '64%' : '100%', height: '13px' }}></span>
            `)}
          </div>
        `;
      }

      // 默认 'text'
      const lines = clampInt(props.lines, 3, 1, 12);
      const lArr = Array.from({ length: lines }, (_, i) => i);
      const customW = props.width ? String(props.width) : '';
      const customH = props.height ? String(props.height) : '14px';
      return html`
        <div class="qi-skel-group">
          ${lArr.map((i) => html`
            <span class=${cls} style=${{
              ...baseStyle,
              width: customW || (i === lines - 1 && lines > 1 ? '62%' : '100%'),
              height: customH,
            }}></span>
          `)}
        </div>
      `;
    };

    return html`
      <div class="qi-skel-wrap" aria-busy=${() => (isLoading() ? 'true' : null)}>
        ${() => (isLoading() ? html`<div class="qi-skel-view" role="status" aria-label="加载中">${renderPlaceholder()}</div>` : null)}
        ${hasSlot
          ? html`<div class="qi-skel-slot" style=${() => ({ display: isLoading() ? 'none' : '' })}><slot></slot></div>`
          : null}
      </div>
    `;
  });

  // 8. <qi-segmented> 分段切换控件
  define<{
    value?: string;
    items?: Array<{ id: string; label: string; badge?: string | number }>;
    size?: string;
  }>('qi-segmented', (props, { emit }) => html`
    <div class=${() => 'qi-seg' + (props.size === 'sm' ? ' is-sm' : '')} role="tablist">
      ${each(
        () => (Array.isArray(props.items) ? props.items : []),
        (it) => it.id,
        (it) => html`
          <button type="button"
                  role="tab"
                  aria-selected=${() => (props.value === it.id ? 'true' : 'false')}
                  class=${() => 'qi-seg-btn' + (props.value === it.id ? ' is-active' : '')}
                  @click=${() => emit('change', it.id)}>
            <span>${it.label}</span>
            ${it.badge !== undefined && it.badge !== null && it.badge !== ''
              ? html`<span class="qi-seg-badge">${String(it.badge)}</span>`
              : null}
          </button>
        `,
      )}
    </div>
  `);

  // 9. <qi-kpi-group> + <qi-kpi> 细线分隔的一体化指标条（自动适配桌面与移动端 2 列）
  define<{ cols?: number | string }>('qi-kpi-group', (props) => html`
    <div class="qi-kpi-group" style=${() => {
      const n = Number(props.cols);
      const cols = Number.isFinite(n) && n >= 1 && n <= 8 ? Math.floor(n) : 4;
      return { '--qi-kpi-cols': String(cols) };
    }}><slot></slot></div>
  `);

  define<{
    label?: string;
    value?: string | number;
    sub?: string;
    tone?: string;
  }>('qi-kpi', (props, { slots }) => html`
    <div class="qi-kpi-cell">
      <div class="qi-kpi-top">
        <span class="qi-kpi-label">${() => props.label || ''}</span>
        ${() => (slots.has('action') ? html`<span class="qi-kpi-action"><slot name="action"></slot></span>` : null)}
      </div>
      <div class=${() => {
        const t = String(props.tone || '').trim().toLowerCase();
        return 'qi-kpi-val' + (t === 'up' || t === 'rise' ? ' is-up' : t === 'down' || t === 'fall' ? ' is-down' : t === 'ok' ? ' is-ok' : t === 'danger' ? ' is-danger' : '');
      }}>${() => (props.value !== undefined && props.value !== null ? String(props.value) : '')}</div>
      ${() => (props.sub ? html`<div class="qi-kpi-sub">${() => props.sub}</div>` : null)}
      ${() => (slots.has() ? html`<div class="qi-kpi-extra"><slot></slot></div>` : null)}
    </div>
  `);

  // 10. <qi-popover> 轻弹出菜单（支持 :open 受控与默认非受控切换，点外部或 Esc 自动关闭）
  define<{ open?: boolean; align?: string }>('qi-popover', (props, { el, emit, onCleanup }) => {
    const internalOpen = signal(false);
    const isControlled = () => props.open !== undefined;
    const isOpen = () => (isControlled() ? Boolean(props.open) : internalOpen());
    const setOpen = (next: boolean) => {
      if (!isControlled()) internalOpen(next);
      emit('open-change', next);
      if (!next) emit('close');
    };

    const onDocClick = (ev: MouseEvent) => {
      if (!isOpen()) return;
      if (el && ev.target instanceof Node && el.contains(ev.target)) return;
      setOpen(false);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && isOpen()) setOpen(false);
    };
    window.addEventListener('click', onDocClick);
    window.addEventListener('keydown', onKey);
    onCleanup(() => {
      window.removeEventListener('click', onDocClick);
      window.removeEventListener('keydown', onKey);
    });

    return html`
      <div class="qi-pop-anchor">
        <div class="qi-pop-trigger" @click=${(ev: Event) => { ev.stopPropagation(); setOpen(!isOpen()); }}>
          <slot name="trigger"></slot>
        </div>
        <div class=${() => 'qi-pop-menu is-' + String(props.align || 'right').trim().toLowerCase()}
             style=${() => ({ display: isOpen() ? 'flex' : 'none' })}
             @click=${(ev: Event) => ev.stopPropagation()}>
          <slot></slot>
        </div>
      </div>
    `;
  });

  // 11. <qi-drawer> 侧边 / 底部抽屉
  define<{ open?: boolean; side?: string; width?: string; title?: string }>('qi-drawer', (props, { emit, onCleanup, slots }) => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && props.open) emit('close');
    };
    window.addEventListener('keydown', onKey);
    onCleanup(() => window.removeEventListener('keydown', onKey));

    const side = () => {
      const s = String(props.side || 'right').trim().toLowerCase();
      return s === 'left' || s === 'bottom' ? s : 'right';
    };

    return html`
      <div class=${() => 'qi-drawer-backdrop is-' + side()}
           style=${() => ({ display: props.open ? 'flex' : 'none' })}
           @click.self=${() => emit('close')}>
        <aside class=${() => 'qi-drawer-panel is-' + side()}
               style=${() => (side() === 'bottom' ? {} : { width: String(props.width || '420px') })}
               role="dialog"
               aria-modal="true">
          <div class="qi-drawer-head">
            <div class="qi-drawer-head-left">
              ${() => (props.title ? html`<h3 class="qi-drawer-title">${() => props.title}</h3>` : null)}
              <slot name="header"></slot>
            </div>
            <button type="button" class="ghost qi-modal-close" aria-label="关闭" @click=${() => emit('close')}>关闭</button>
          </div>
          <div class="qi-drawer-body"><slot></slot></div>
          ${() => (slots.has('footer') ? html`<div class="qi-drawer-foot"><slot name="footer"></slot></div>` : null)}
        </aside>
      </div>
    `;
  });

  // 12. <qi-select> 自定义现代下拉框（内缩 SVG 箭头、键盘导航、可选搜索、亮/暗双主题）
  define<{
    value?: string | number;
    options?: Array<{ value: string | number; label: string; disabled?: boolean } | string>;
    placeholder?: string;
    searchable?: boolean | string;
    disabled?: boolean | string;
  }>('qi-select', (props, { el, emit, onCleanup }) => {
    const open = signal(false);
    const query = signal('');
    const activeIdx = signal(-1);

    const parseBool = (v: unknown): boolean => {
      if (typeof v === 'string') {
        const s = v.trim().toLowerCase();
        return !(s === 'false' || s === '0' || s === 'no' || s === 'off');
      }
      return Boolean(v);
    };

    const normalized = () => {
      const raw = Array.isArray(props.options) ? props.options : [];
      return raw.map((it) =>
        typeof it === 'string'
          ? { value: it, label: it, disabled: false }
          : { value: it.value, label: String(it.label ?? it.value ?? ''), disabled: Boolean(it.disabled) },
      );
    };

    const filtered = () => {
      const list = normalized();
      const q = query().trim().toLowerCase();
      if (!q) return list;
      return list.filter((it) => it.label.toLowerCase().includes(q) || String(it.value).toLowerCase().includes(q));
    };

    const currentLabel = () => {
      const cur = props.value;
      const hit = normalized().find((it) => String(it.value) === String(cur));
      return hit ? hit.label : '';
    };

    const selectOpt = (opt: { value: string | number; label: string; disabled?: boolean }) => {
      if (opt.disabled) return;
      open(false);
      query('');
      emit('change', opt.value);
    };

    const onDocClick = (ev: MouseEvent) => {
      if (!open()) return;
      if (el && ev.target instanceof Node && el.contains(ev.target)) return;
      open(false);
      query('');
    };
    window.addEventListener('click', onDocClick);
    onCleanup(() => window.removeEventListener('click', onDocClick));

    const onKeyDown = (ev: KeyboardEvent) => {
      if (parseBool(props.disabled)) return;
      const list = filtered();
      if (ev.key === 'Escape') {
        open(false);
        query('');
      } else if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        if (!open()) { open(true); activeIdx(0); return; }
        activeIdx(list.length ? (activeIdx() + 1) % list.length : -1);
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        if (!open()) { open(true); activeIdx(Math.max(0, list.length - 1)); return; }
        activeIdx(list.length ? (activeIdx() - 1 + list.length) % list.length : -1);
      } else if (ev.key === 'Enter' && open()) {
        ev.preventDefault();
        const idx = activeIdx();
        if (idx >= 0 && idx < list.length) selectOpt(list[idx]);
      }
    };

    return html`
      <div class=${() => 'qi-select' + (open() ? ' is-open' : '') + (parseBool(props.disabled) ? ' is-disabled' : '')}
           @keydown=${onKeyDown}>
        <button type="button"
                class="qi-select-trigger"
                role="combobox"
                aria-expanded=${() => (open() ? 'true' : 'false')}
                disabled=${() => parseBool(props.disabled)}
                @click=${(ev: Event) => {
                  ev.stopPropagation();
                  if (parseBool(props.disabled)) return;
                  const next = !open();
                  open(next);
                  if (!next) query('');
                }}>
          <span class=${() => 'qi-select-value' + (currentLabel() ? '' : ' is-placeholder')}>
            ${() => currentLabel() || String(props.placeholder || '请选择')}
          </span>
          <span class="qi-select-arrow" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>
          </span>
        </button>
        <div class="qi-select-menu" style=${() => ({ display: open() ? 'flex' : 'none' })} @click=${(ev: Event) => ev.stopPropagation()}>
          ${() => (parseBool(props.searchable) ? html`
            <input type="text"
                   class="qi-select-search"
                   placeholder="搜索选项..."
                   value=${() => query()}
                   @input=${(ev: Event) => { query((ev.target as HTMLInputElement).value); activeIdx(0); }}>
          ` : null)}
          <div class="qi-select-list" role="listbox">
            ${() => {
              const list = filtered();
              if (list.length === 0) return html`<div class="qi-select-empty">无匹配项</div>`;
              return list.map((opt, idx) => {
                const selected = String(opt.value) === String(props.value);
                return html`
                  <button type="button"
                          role="option"
                          aria-selected=${selected ? 'true' : 'false'}
                          disabled=${Boolean(opt.disabled)}
                          class=${'qi-select-opt' + (selected ? ' is-selected' : '') + (activeIdx() === idx ? ' is-active' : '')}
                          @click=${() => selectOpt(opt)}>
                    <span class="qi-select-opt-lbl">${opt.label}</span>
                    ${selected ? html`<span class="qi-select-check" aria-hidden="true">✓</span>` : null}
                  </button>
                `;
              });
            }}
          </div>
        </div>
      </div>
    `;
  });

  // 13. <qi-empty> 极简空状态占位
  define<{ title?: string; description?: string }>('qi-empty', (props, { slots }) => html`
    <div class="qi-empty-box">
      ${() => (slots.has('icon') ? html`<div class="qi-empty-icon"><slot name="icon"></slot></div>` : null)}
      ${() => (props.title ? html`<div class="qi-empty-title">${() => props.title}</div>` : null)}
      ${() => (props.description ? html`<div class="qi-empty-desc">${() => props.description}</div>` : null)}
      ${() => (slots.has() ? html`<div class="qi-empty-actions"><slot></slot></div>` : null)}
    </div>
  `);
}
