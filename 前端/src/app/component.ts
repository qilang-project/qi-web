/**
 * QiUI 一等组件与作用域系统：
 *   1. Qi.scope(name, factory)         HTML 声明式作用域注册
 *   2. Qi.component(name, setup)       轻量函数组件（用于 q-component="..." 或 Qi.mountComponent）
 *   3. Qi.define(tagName, setup)       标准 Web Components（Custom Element，默认 Light DOM 以
 *                                      100% 继承页面 Tailwind CSS 原子类，支持响应式 :prop、
 *                                      默认/具名 <slot> 插槽、@event 与自动销毁清理）
 */
import { createRoot, onCleanup, store, type CleanupFn, type Disposer } from './signals';
import { instantiateTemplate, isTemplate, type TemplateResult } from './template';

export type ScopeFactory = (ctx: ScopeHelpers) => Record<string, unknown>;
export type ComponentSetup<P = Record<string, unknown>> = (
  props: P,
  ctx: ComponentContext,
) => TemplateResult | Node | string | null | undefined;

export interface ScopeHelpers {
  el: Element;
  onMount(fn: (state: Record<string, unknown>) => void | CleanupFn): void;
  onCleanup(fn: CleanupFn): void;
}

export interface ComponentContext {
  el: Element | null;
  slots: {
    default: Node[];
    named: Record<string, Node[]>;
    has(name?: string): boolean;
  };
  onMount(fn: () => void | CleanupFn): void;
  onCleanup(fn: CleanupFn): void;
  emit(name: string, detail?: unknown): void;
}

export interface QiCustomElement extends HTMLElement {
  __qiSetProp?(name: string, value: unknown): void;
  __qiProps?: Record<string, unknown>;
  __qiSlotRoots?: Node[];
  __qiConnected?: boolean;
}

export type DeclarativeTemplateBinder = (
  root: ParentNode,
  state: Record<string, unknown>,
  skipNodes: Set<Node>,
  hostEl: Element | null,
) => void;

const scopeRegistry = new Map<string, ScopeFactory>();
const componentRegistry = new Map<string, ComponentSetup>();
const customElementRegistry = new Map<string, ComponentSetup>();
let declarativeTemplateBinder: DeclarativeTemplateBinder | null = null;

export function registerDeclarativeTemplateBinder(binder: DeclarativeTemplateBinder): void {
  declarativeTemplateBinder = binder;
}

function toCamel(attrName: string): string {
  return attrName.replace(/-([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

function collectSlots(host: Element): { default: Node[]; named: Record<string, Node[]> } {
  const def: Node[] = [];
  const named: Record<string, Node[]> = {};
  const kids = Array.from(host.childNodes);
  for (const k of kids) {
    if (k.nodeType === 1) {
      const slotName = (k as Element).getAttribute('slot');
      if (slotName) {
        (k as Element).removeAttribute('slot');
        if (!named[slotName]) named[slotName] = [];
        named[slotName].push(k);
        continue;
      }
    }
    if (k.nodeType === 3 && !(k.nodeValue || '').trim()) {
      def.push(k);
      continue;
    }
    def.push(k);
  }
  return { default: def, named };
}

function projectSlots(frag: DocumentFragment, slots: { default: Node[]; named: Record<string, Node[]> }): void {
  const slotEls = Array.from(frag.querySelectorAll('slot'));
  for (const s of slotEls) {
    const name = s.getAttribute('name') || '';
    const nodes = name ? (slots.named[name] || []) : slots.default;
    const parent = s.parentNode;
    if (!parent) continue;
    const hasContent = nodes.some((n) => n.nodeType !== 3 || (n.nodeValue || '').trim().length > 0);
    if (hasContent) {
      for (const n of nodes) parent.insertBefore(n, s);
    } else {
      // 没有传入对应插槽内容时保留 <slot> 里的默认兜底内容
      while (s.firstChild) parent.insertBefore(s.firstChild, s);
    }
    parent.removeChild(s);
  }
}

export function onMount(fn: () => void | CleanupFn): void {
  queueMicrotask(() => {
    try { fn(); } catch (err) { console.error('[QiUI] onMount error', err); }
  });
}

export function scope(name: string, factory: ScopeFactory): void {
  scopeRegistry.set(name, factory);
}

export function getScopeFactory(name: string): ScopeFactory | undefined {
  return scopeRegistry.get(name);
}

export function component<P = Record<string, unknown>>(name: string, setup: ComponentSetup<P>): void {
  componentRegistry.set(name, setup as ComponentSetup);
}

export function getComponent(name: string): ComponentSetup | undefined {
  return componentRegistry.get(name);
}

export function isDefinedElement(tagName: string): boolean {
  return customElementRegistry.has(tagName.toLowerCase());
}

/**
 * 定义标准 Web Component（Custom Element，带 Light DOM 以直接继承 Tailwind CSS 工具类）。
 *
 *   Qi.define('qi-metric-card', (props, { slots }) => Qi.html`
 *     <div class="rounded-xl border p-4">
 *       <div class="text-xs text-slate-400">${() => props.label}</div>
 *       <div class="text-2xl font-bold">${() => props.value}</div>
 *       <slot name="footer"></slot>
 *     </div>
 *   `);
 */
export function define<P = Record<string, unknown>>(
  tagName: string,
  setup: ComponentSetup<P>,
): void {
  const lower = tagName.toLowerCase();
  componentRegistry.set(lower, setup as ComponentSetup);
  customElementRegistry.set(lower, setup as ComponentSetup);

  if (typeof customElements === 'undefined' || lower.indexOf('-') < 0) return;
  if (customElements.get(lower)) return;

  class QiElement extends HTMLElement implements QiCustomElement {
    __qiProps: Record<string, unknown>;
    __qiSlotRoots: Node[] = [];
    __qiConnected = false;
    private _dispose: Disposer | null = null;
    private _mounted = false;
    private _pendingProps: Record<string, unknown> = {};
    private _initialSlots: { default: Node[]; named: Record<string, Node[]> } | null = null;

    constructor() {
      super();
      this.__qiProps = store<Record<string, unknown>>({});
    }

    __qiSetProp(name: string, value: unknown): void {
      const key = toCamel(name);
      this._pendingProps[key] = value;
      this.__qiProps[key] = value;
    }

    connectedCallback(): void {
      if (this._mounted) return;
      this._mounted = true;
      this.__qiConnected = true;

      // 收集静态 HTML 属性（跳过 q-* / 奇-* / @* / :* / class / style / id / slot）
      for (const a of Array.from(this.attributes)) {
        const n = a.name;
        if (
          n === 'class' || n === 'style' || n === 'id' || n === 'slot' ||
          n.indexOf('q-') === 0 || n.indexOf('奇-') === 0 || n.charAt(0) === ':' || n.charAt(0) === '@' ||
          n.indexOf('data-qi-') === 0
        ) continue;
        const key = toCamel(n);
        if (!(key in this._pendingProps)) {
          this.__qiProps[key] = a.value === '' ? true : a.value;
        }
      }

      // 仅在首次挂载时采集用户传入的插槽子节点，避免嵌套组件被父组件 slot 重投影时二次吞并自身渲染出的 DOM
      if (!this._initialSlots) {
        this._initialSlots = collectSlots(this);
        const slotRoots: Node[] = [...this._initialSlots.default];
        for (const list of Object.values(this._initialSlots.named)) {
          for (const n of list) slotRoots.push(n);
        }
        this.__qiSlotRoots = slotRoots;
      }
      const captured = this._initialSlots;
      this.textContent = '';

      const localMounts: Array<() => void | CleanupFn> = [];
      const ctx: ComponentContext = {
        el: this,
        slots: {
          default: captured.default,
          named: captured.named,
          has: (name?: string) => {
            const list = name ? (captured.named[name] || []) : captured.default;
            return list.some((n) => n.nodeType !== 3 || (n.nodeValue || '').trim().length > 0);
          },
        },
        onMount(fn) { localMounts.push(fn); },
        onCleanup,
        emit: (evName, detail) => {
          try {
            this.dispatchEvent(new CustomEvent(evName, { detail, bubbles: true }));
          } catch { /* ignore */ }
        },
      };

      createRoot((dispose) => {
        this._dispose = dispose;
        const out = setup(this.__qiProps as P, ctx);
        const frag = document.createDocumentFragment();
        if (isTemplate(out)) {
          frag.appendChild(instantiateTemplate(out));
        } else if (typeof Node !== 'undefined' && out instanceof Node) {
          frag.appendChild(out);
        } else if (typeof out === 'string') {
          frag.appendChild(document.createTextNode(out));
        }
        projectSlots(frag, captured);
        this.appendChild(frag);
      });

      if (localMounts.length > 0) {
        queueMicrotask(() => {
          if (!this.isConnected) return;
          for (const fn of localMounts) {
            try {
              const c = fn();
              if (typeof c === 'function' && this._dispose) {
                const prev = this._dispose;
                this._dispose = () => { try { c(); } finally { prev(); } };
              }
            } catch (err) {
              console.error('[QiUI] element onMount error', err);
            }
          }
        });
      }
    }

    disconnectedCallback(): void {
      if (this._dispose) {
        this._dispose();
        this._dispose = null;
      }
      this._mounted = false;
      this.__qiConnected = false;
    }
  }

  customElements.define(lower, QiElement);
}

/**
 * 用纯 HTML 模板定义标准 Light DOM 自定义组件（无缝复用全部 q-* 指令与 <slot> 插槽）：
 *
 *   <template q-define="zt-kpi" q-props="label,value,sub">
 *     <div class="kpi-card">
 *       <div class="kpi-label" q-text="label"></div>
 *       <div class="kpi-value" q-text="value"></div>
 *       <slot></slot>
 *     </div>
 *   </template>
 */
function stampScopeAttr(root: ParentNode, scopeAttr: string): void {
  const els = Array.from(root.querySelectorAll('*'));
  for (const el of els) {
    if (el.tagName === 'SLOT') continue;
    el.setAttribute(scopeAttr, '');
    if (el.tagName === 'TEMPLATE') {
      stampScopeAttr((el as HTMLTemplateElement).content, scopeAttr);
    }
  }
}

export function defineTemplate(
  tagName: string,
  template: HTMLTemplateElement | string,
  options?: {
    props?: string[];
    setup?: (props: Record<string, unknown>, ctx: ComponentContext) => Record<string, unknown> | void;
    scopeAttr?: string;
  },
): void {
  let tplEl: HTMLTemplateElement;
  if (typeof template === 'string') {
    tplEl = document.createElement('template');
    tplEl.innerHTML = template;
  } else {
    tplEl = template;
  }
  const declaredProps = (options && options.props) || [];
  const scopeAttr = options && options.scopeAttr ? options.scopeAttr : '';

  define(tagName, (props, ctx) => {
    const p = props as Record<string, unknown>;
    for (const rawKey of declaredProps) {
      const key = toCamel(rawKey.trim());
      if (key && !(key in p)) p[key] = undefined;
    }
    const extra = options && options.setup ? (options.setup(p, ctx) || {}) : {};
    const localState = store<Record<string, unknown>>(extra);

    const viewScope = new Proxy(localState, {
      has(_t, key) {
        if (key === Symbol.unscopables) return false;
        if (key === '$props' || key === '$slots' || key === '$emit' || key === '$属性' || key === '$插槽' || key === '$派发') return true;
        return (key in localState) || (key in p);
      },
      get(_t, key) {
        if (key === '$props' || key === '$属性') return p;
        if (key === '$slots' || key === '$插槽') return ctx.slots;
        if (key === '$emit' || key === '$派发') return ctx.emit;
        if (key in localState) return localState[key as string];
        return p[key as string];
      },
      set(_t, key, val) {
        if (key in localState) {
          localState[key as string] = val;
          return true;
        }
        if (key in p) {
          p[key as string] = val;
          return true;
        }
        localState[key as string] = val;
        return true;
      },
    });

    const frag = tplEl.content.cloneNode(true) as DocumentFragment;
    if (scopeAttr) {
      stampScopeAttr(frag, scopeAttr);
    }
    const skipNodes = new Set<Node>(ctx.slots.default);
    for (const list of Object.values(ctx.slots.named)) {
      for (const n of list) skipNodes.add(n);
    }
    if (declarativeTemplateBinder) {
      declarativeTemplateBinder(frag, viewScope, skipNodes, ctx.el);
    }
    return frag;
  });
}

/**
 * 扫描并注册容器内所有声明式 <template q-define="tag-name" q-props="a,b"> 组件模板。
 */
export function scanDeclarativeTemplates(root: ParentNode = document): number {
  if (typeof document === 'undefined') return 0;
  const templates = Array.from(root.querySelectorAll('template[q-define],template[奇-定义]')) as HTMLTemplateElement[];
  let count = 0;
  for (const tpl of templates) {
    const tag = (tpl.getAttribute('q-define') || tpl.getAttribute('奇-定义') || '').trim().toLowerCase();
    if (!tag || tag.indexOf('-') < 0) continue;
    if (tpl.getAttribute('data-qi-defined') === '1') continue;
    tpl.setAttribute('data-qi-defined', '1');
    const propsAttr = (tpl.getAttribute('q-props') || tpl.getAttribute('奇-属性') || '').trim();
    const declaredProps = propsAttr ? propsAttr.split(/[,，]/).map((s) => s.trim()).filter(Boolean) : [];
    defineTemplate(tag, tpl, { props: declaredProps });
    if (tpl.parentNode) tpl.parentNode.removeChild(tpl);
    count++;
  }
  return count;
}

export function mountComponent(
  name: string,
  props: Record<string, unknown> = {},
  hostEl: Element | null = null,
  slotNodes?: { default: Node[]; named: Record<string, Node[]> },
): DocumentFragment {
  const setup = componentRegistry.get(name) || componentRegistry.get(name.toLowerCase());
  const frag = document.createDocumentFragment();
  if (!setup) {
    console.warn('[QiUI] component not registered: ' + name);
    return frag;
  }

  const slotsData = slotNodes || { default: [], named: {} };
  const localMounts: Array<() => void | CleanupFn> = [];
  const ctx: ComponentContext = {
    el: hostEl,
    slots: {
      default: slotsData.default,
      named: slotsData.named,
      has: (slotName?: string) => {
        const list = slotName ? (slotsData.named[slotName] || []) : slotsData.default;
        return list.some((n) => n.nodeType !== 3 || (n.nodeValue || '').trim().length > 0);
      },
    },
    onMount(fn) { localMounts.push(fn); },
    onCleanup,
    emit(evName, detail) {
      const target = hostEl || window;
      try {
        target.dispatchEvent(new CustomEvent(evName, { detail, bubbles: true }));
      } catch { /* ignore */ }
    },
  };

  let dispose: Disposer = () => {};
  createRoot((d) => {
    dispose = d;
    const out = setup(props, ctx);
    if (isTemplate(out)) {
      frag.appendChild(instantiateTemplate(out));
    } else if (typeof Node !== 'undefined' && out instanceof Node) {
      frag.appendChild(out);
    } else if (typeof out === 'string') {
      frag.appendChild(document.createTextNode(out));
    }
    projectSlots(frag, slotsData);
  });
  onCleanup(dispose);

  if (localMounts.length > 0) {
    queueMicrotask(() => {
      for (const fn of localMounts) {
        try {
          const clean = fn();
          if (typeof clean === 'function') onCleanup(clean);
        } catch (err) {
          console.error('[QiUI] component onMount error', err);
        }
      }
    });
  }
  return frag;
}
