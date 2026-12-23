/**
 * QiUI 零构建 Tagged Template 引擎：qi.html / qi.svg / qi.each / qi.unsafeHtml / qi.render。
 *
 * 无需 JSX/Babel/Vite —— 直接用标准 JS 模板字面量写响应式组件：
 *   const view = qi.html`<div class=${() => cls()}>${count}</div>`;
 *   qi.render(view, document.getElementById('root'));
 *
 * 原理：
 *   1. 每个模板字面量的静态 strings 仅解析一次并缓存 <template> 蓝图；
 *   2. 节点槽位编译为 comment 锚点，属性值/事件/ref 绑定到真实元素；
 *   3. 表达式是函数或 signal 时自动挂入 fine-grained effect，只改对应文本/属性/子节点；
 *   4. qi.each(items, keyFn, renderItem) 做 keyed 复用，保留 DOM 实例与输入框焦点。
 */
import { createRoot, effect, isSignal, onCleanup, type Disposer } from './signals';

const MARKER_PREFIX = '__QI_SLOT_';
const MARKER_RE = /__QI_SLOT_(\d+)__/g;
const SVG_NS = 'http://www.w3.org/2000/svg';

const TEMPLATE_TAG = Symbol('qi.template');
const RAW_HTML_TAG = Symbol('qi.rawHtml');
const EACH_TAG = Symbol('qi.each');

export interface TemplateResult {
  readonly [TEMPLATE_TAG]: true;
  readonly strings: TemplateStringsArray;
  readonly values: unknown[];
  readonly isSvg: boolean;
}

export interface UnsafeHtml {
  readonly [RAW_HTML_TAG]: true;
  readonly html: string;
}

export interface KeyedEach<T = unknown> {
  readonly [EACH_TAG]: true;
  readonly items: T[] | (() => T[]);
  readonly keyFn: (item: T, index: number) => string | number;
  readonly renderItem: (item: T, index: number) => unknown;
}

export function isTemplate(v: unknown): v is TemplateResult {
  return typeof v === 'object' && v !== null && TEMPLATE_TAG in v;
}

export function unsafeHtml(htmlStr: string): UnsafeHtml {
  return { [RAW_HTML_TAG]: true, html: String(htmlStr == null ? '' : htmlStr) };
}

export function each<T>(
  items: T[] | (() => T[]),
  keyFn: (item: T, index: number) => string | number,
  renderItem: (item: T, index: number) => unknown,
): KeyedEach<T> {
  return { [EACH_TAG]: true, items, keyFn, renderItem };
}

export function html(strings: TemplateStringsArray, ...values: unknown[]): TemplateResult {
  return { [TEMPLATE_TAG]: true, strings, values, isSvg: false };
}

export function svg(strings: TemplateStringsArray, ...values: unknown[]): TemplateResult {
  return { [TEMPLATE_TAG]: true, strings, values, isSvg: true };
}

const blueprintCache = new WeakMap<TemplateStringsArray, HTMLTemplateElement>();

const EV_ATTR_PREFIX = 'data-qi-ev-';
const PROP_ATTR_PREFIX = 'data-qi-prop-';

function getBlueprint(strings: TemplateStringsArray, isSvg: boolean): HTMLTemplateElement {
  const hit = blueprintCache.get(strings);
  if (hit) return hit;

  let markup = '';
  for (let i = 0; i < strings.length; i++) {
    markup += strings[i];
    if (i < strings.length - 1) {
      // 检查整个已拼接的 markup 是否仍处于未闭合标签内部
      const lastOpen = markup.lastIndexOf('<');
      const lastClose = markup.lastIndexOf('>');
      if (lastOpen > lastClose) {
        // 将 @event= 和 :prop= 改写为严格合法的 HTML5/XML 属性名，避免浏览器或 jsdom 抛 InvalidCharacterError
        markup = markup.replace(/(\s)@([A-Za-z0-9_.:-]+)\s*=\s*$/, '$1' + EV_ATTR_PREFIX + '$2=');
        markup = markup.replace(/(\s):([A-Za-z0-9_-]+)\s*=\s*$/, '$1' + PROP_ATTR_PREFIX + '$2=');
        markup += MARKER_PREFIX + i + '__';
      } else {
        markup += '<!--' + MARKER_PREFIX + i + '__-->';
      }
    }
  }

  const tpl = document.createElement('template');
  tpl.innerHTML = isSvg ? '<svg xmlns="' + SVG_NS + '">' + markup + '</svg>' : markup;
  blueprintCache.set(strings, tpl);
  return tpl;
}

function setAttrOrProp(el: Element, rawName: string, val: unknown): void {
  if (rawName === 'ref') {
    if (typeof val === 'function') (val as (e: Element) => void)(el);
    return;
  }
  // :prop 优先走自定义元素 __qiSetProp，否则设 DOM 属性（如 :value / :checked）
  if (rawName.charAt(0) === ':') {
    const prop = rawName.slice(1);
    if (prop === 'class' && typeof val === 'object' && val !== null) {
      applyClassObject(el, val as Record<string, unknown>);
      return;
    }
    if (prop === 'style' && typeof val === 'object' && val !== null) {
      applyStyleObject(el as HTMLElement, val as Record<string, unknown>);
      return;
    }
    const customSetter = (el as unknown as { __qiSetProp?: (k: string, v: unknown) => void }).__qiSetProp;
    if (typeof customSetter === 'function') {
      customSetter.call(el, prop, val);
      return;
    }
    (el as unknown as Record<string, unknown>)[prop] = val == null ? '' : val;
    return;
  }
  if (rawName === 'class' && typeof val === 'object' && val !== null) {
    applyClassObject(el, val as Record<string, unknown>);
    return;
  }
  if (rawName === 'style' && typeof val === 'object' && val !== null) {
    applyStyleObject(el as HTMLElement, val as Record<string, unknown>);
    return;
  }
  if (rawName === 'value' && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) {
    const inp = el as HTMLInputElement;
    const str = val == null ? '' : String(val);
    if (inp.value !== str) inp.value = str;
    return;
  }
  if (rawName === 'checked' && el.tagName === 'INPUT') {
    (el as HTMLInputElement).checked = Boolean(val);
    return;
  }
  if (val === false || val === null || val === undefined) {
    el.removeAttribute(rawName);
  } else if (val === true) {
    el.setAttribute(rawName, '');
  } else {
    el.setAttribute(rawName, String(val));
  }
}

export function applyClassObject(el: Element, obj: Record<string, unknown>): void {
  for (const k of Object.keys(obj)) {
    const tokens = k.split(/\s+/).filter(Boolean);
    const on = Boolean(obj[k]);
    for (const t of tokens) {
      el.classList.toggle(t, on);
    }
  }
}

export function applyStyleObject(el: HTMLElement, obj: Record<string, unknown>): void {
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (v === null || v === undefined || v === false) {
      el.style.removeProperty(k);
    } else if (k.indexOf('--') === 0 || k.indexOf('-') >= 0) {
      el.style.setProperty(k, String(v));
    } else {
      (el.style as unknown as Record<string, string>)[k] = String(v);
    }
  }
}

function bindEventAttr(el: Element, rawName: string, handler: unknown): void {
  if (typeof handler !== 'function') return;
  const parts = rawName.slice(1).split('.');
  const evName = parts[0];
  const mods = new Set(parts.slice(1));
  const listener = (ev: Event) => {
    if (mods.has('prevent')) ev.preventDefault();
    if (mods.has('stop')) ev.stopPropagation();
    if (mods.has('self') && ev.target !== el) return;
    if (mods.has('enter') && (ev as KeyboardEvent).key !== 'Enter') return;
    if (mods.has('esc') && (ev as KeyboardEvent).key !== 'Escape') return;
    (handler as (e: Event) => void)(ev);
  };
  el.addEventListener(evName, listener, { once: mods.has('once') });
  onCleanup(() => el.removeEventListener(evName, listener));
}

function clearNodesBetween(start: Comment, end: Comment): void {
  let cur = start.nextSibling;
  while (cur && cur !== end) {
    const next = cur.nextSibling;
    if (cur.parentNode) cur.parentNode.removeChild(cur);
    cur = next;
  }
}

function insertValue(parent: Node, anchor: Node, val: unknown, disposers: Disposer[]): void {
  if (val === null || val === undefined || val === false || val === true) return;

  if (isTemplate(val)) {
    createRoot((d) => {
      disposers.push(d);
      const frag = instantiateTemplate(val);
      parent.insertBefore(frag, anchor);
    });
    return;
  }

  if (typeof val === 'object' && RAW_HTML_TAG in val) {
    const box = document.createElement('template');
    box.innerHTML = (val as UnsafeHtml).html;
    parent.insertBefore(box.content, anchor);
    return;
  }

  if (typeof val === 'object' && EACH_TAG in val) {
    mountKeyedEach(parent, anchor, val as KeyedEach, disposers);
    return;
  }

  if (Array.isArray(val)) {
    for (const item of val) {
      insertValue(parent, anchor, item, disposers);
    }
    return;
  }

  if (typeof Node !== 'undefined' && val instanceof Node) {
    parent.insertBefore(val, anchor);
    return;
  }

  parent.insertBefore(document.createTextNode(String(val)), anchor);
}

interface KeyedEntry {
  start: Comment;
  end: Comment;
  dispose: Disposer;
}

function extractRangeNodes(entry: KeyedEntry): Node[] {
  const nodes: Node[] = [entry.start];
  let cur: Node | null = entry.start.nextSibling;
  while (cur) {
    nodes.push(cur);
    if (cur === entry.end) break;
    cur = cur.nextSibling;
  }
  return nodes;
}

function mountKeyedEach(parent: Node, anchor: Node, cfg: KeyedEach, disposers: Disposer[]): void {
  const entries = new Map<string | number, KeyedEntry>();
  let order: Array<string | number> = [];

  const stop = effect(() => {
    const list = typeof cfg.items === 'function' ? cfg.items() : cfg.items;
    const arr = Array.isArray(list) ? list : [];
    const nextKeys: Array<string | number> = [];
    const nextSet = new Set<string | number>();

    for (let i = 0; i < arr.length; i++) {
      const k = cfg.keyFn(arr[i], i);
      nextKeys.push(k);
      nextSet.add(k);
    }

    // 1. 移除不再存在的项并销毁其子作用域
    for (const oldKey of order) {
      if (!nextSet.has(oldKey)) {
        const entry = entries.get(oldKey);
        if (entry) {
          entry.dispose();
          for (const n of extractRangeNodes(entry)) {
            if (n.parentNode) n.parentNode.removeChild(n);
          }
          entries.delete(oldKey);
        }
      }
    }

    // 2. 按新顺序插入或复用节点
    const host = anchor.parentNode || parent;
    let cursor: Node = anchor;
    for (let i = nextKeys.length - 1; i >= 0; i--) {
      const k = nextKeys[i];
      let entry = entries.get(k);
      if (!entry) {
        const start = document.createComment('k:' + String(k));
        const end = document.createComment('/k');
        let disposeItem: Disposer = () => {};
        const frag = document.createDocumentFragment();
        frag.appendChild(start);
        frag.appendChild(end);
        createRoot((d) => {
          disposeItem = d;
          const rendered = cfg.renderItem(arr[i], i);
          const innerDisposers: Disposer[] = [];
          insertValue(frag, end, rendered, innerDisposers);
          onCleanup(() => {
            for (const id of innerDisposers) id();
          });
        });
        host.insertBefore(frag, cursor);
        entry = { start, end, dispose: disposeItem };
        entries.set(k, entry);
      } else {
        // 如果位置变了才移动，避免打断焦点
        if (entry.end.nextSibling !== cursor) {
          const nodes = extractRangeNodes(entry);
          for (const n of nodes) host.insertBefore(n, cursor);
        }
      }
      cursor = entry.start;
    }

    order = nextKeys;
  });

  disposers.push(() => {
    stop();
    for (const entry of entries.values()) {
      entry.dispose();
    }
    entries.clear();
  });
}

function bindNodeSlot(comment: Comment, rawVal: unknown): void {
  const parent = comment.parentNode;
  if (!parent) return;

  // 静态值直接替换掉占位注释，不建 effect
  if (typeof rawVal !== 'function' && !(typeof rawVal === 'object' && rawVal !== null && EACH_TAG in rawVal)) {
    const innerDisposers: Disposer[] = [];
    insertValue(parent, comment, rawVal, innerDisposers);
    parent.removeChild(comment);
    if (innerDisposers.length > 0) {
      onCleanup(() => { for (const d of innerDisposers) d(); });
    }
    return;
  }

  // keyed each 直接挂载
  if (typeof rawVal === 'object' && rawVal !== null && EACH_TAG in rawVal) {
    const innerDisposers: Disposer[] = [];
    mountKeyedEach(parent, comment, rawVal as KeyedEach, innerDisposers);
    onCleanup(() => { for (const d of innerDisposers) d(); });
    return;
  }

  // 动态函数 / Signal：挂在 start..end 两个注释锚点之间
  const start = document.createComment('');
  const end = comment;
  parent.insertBefore(start, end);

  let childDisposers: Disposer[] = [];
  let textNode: Text | null = null;

  const clearChildren = () => {
    for (const d of childDisposers) d();
    childDisposers = [];
    clearNodesBetween(start, end);
    textNode = null;
  };

  effect(() => {
    const val = (rawVal as () => unknown)();
    // 快捷路径：纯文本/数字只改已有 Text 节点的 nodeValue，绝不删建节点
    if (typeof val === 'string' || typeof val === 'number') {
      if (textNode && textNode.parentNode) {
        const nextText = String(val);
        if (textNode.nodeValue !== nextText) textNode.nodeValue = nextText;
        return;
      }
      clearChildren();
      textNode = document.createTextNode(String(val));
      const host = end.parentNode;
      if (host) host.insertBefore(textNode, end);
      return;
    }
    clearChildren();
    const host = end.parentNode;
    if (host) insertValue(host, end, val, childDisposers);
  });

  onCleanup(clearChildren);
}

function bindElementAttrs(el: Element, values: unknown[]): void {
  const attrs = Array.from(el.attributes);
  for (const a of attrs) {
    const name = a.name;
    const raw = a.value;
    if (raw.indexOf(MARKER_PREFIX) < 0) continue;

    el.removeAttribute(name);
    MARKER_RE.lastIndex = 0;
    const matches: Array<{ idx: number; start: number; end: number }> = [];
    let m: RegExpExecArray | null;
    while ((m = MARKER_RE.exec(raw))) {
      matches.push({ idx: Number(m[1]), start: m.index, end: m.index + m[0].length });
    }
    if (matches.length === 0) continue;

    // 单个完整槽位（例如 @click=${fn}、class=${() => ...}、ref=${fn}）
    if (matches.length === 1 && matches[0].start === 0 && matches[0].end === raw.length) {
      const val = values[matches[0].idx];
      if (name.indexOf(EV_ATTR_PREFIX) === 0) {
        bindEventAttr(el, '@' + name.slice(EV_ATTR_PREFIX.length), val);
      } else if (name.charAt(0) === '@') {
        bindEventAttr(el, name, val);
      } else if (name.indexOf(PROP_ATTR_PREFIX) === 0) {
        const propName = ':' + name.slice(PROP_ATTR_PREFIX.length);
        if (typeof val === 'function' || isSignal(val)) {
          effect(() => setAttrOrProp(el, propName, (val as () => unknown)()));
        } else {
          setAttrOrProp(el, propName, val);
        }
      } else if (name === 'ref') {
        setAttrOrProp(el, 'ref', val);
      } else if (typeof val === 'function' || isSignal(val)) {
        effect(() => {
          setAttrOrProp(el, name, (val as () => unknown)());
        });
      } else {
        setAttrOrProp(el, name, val);
      }
      continue;
    }

    // 拼接字符串属性（例如 class="btn ${() => active() ? 'on' : ''}"）
    const hasReactive = matches.some((item) => typeof values[item.idx] === 'function');
    const buildStr = (): string => {
      let out = '';
      let pos = 0;
      for (const item of matches) {
        out += raw.slice(pos, item.start);
        const v = values[item.idx];
        const resolved = typeof v === 'function' ? (v as () => unknown)() : v;
        if (resolved !== null && resolved !== undefined && resolved !== false) {
          out += String(resolved);
        }
        pos = item.end;
      }
      return out + raw.slice(pos);
    };

    if (hasReactive) {
      effect(() => setAttrOrProp(el, name, buildStr()));
    } else {
      setAttrOrProp(el, name, buildStr());
    }
  }
}

export function instantiateTemplate(tpl: TemplateResult): DocumentFragment {
  const blueprint = getBlueprint(tpl.strings, tpl.isSvg);
  const frag = document.createDocumentFragment();
  if (tpl.isSvg) {
    const svgRoot = blueprint.content.firstElementChild;
    if (svgRoot) {
      const cloned = svgRoot.cloneNode(true) as Element;
      while (cloned.firstChild) frag.appendChild(cloned.firstChild);
    }
  } else {
    frag.appendChild(blueprint.content.cloneNode(true));
  }

  // 先收集全部待处理节点，避免遍历中修改 DOM 结构导致遗漏
  const commentSlots: Array<{ node: Comment; idx: number }> = [];
  const elements: Element[] = [];
  const walker = document.createTreeWalker(frag, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_COMMENT);
  let cur: Node | null = walker.nextNode();
  while (cur) {
    if (cur.nodeType === 1) {
      elements.push(cur as Element);
    } else if (cur.nodeType === 8) {
      const txt = cur.nodeValue || '';
      if (txt.indexOf(MARKER_PREFIX) === 0 && txt.endsWith('__')) {
        const idx = Number(txt.slice(MARKER_PREFIX.length, -2));
        if (!Number.isNaN(idx)) commentSlots.push({ node: cur as Comment, idx });
      }
    }
    cur = walker.nextNode();
  }

  for (const el of elements) {
    bindElementAttrs(el, tpl.values);
  }
  for (const slot of commentSlots) {
    bindNodeSlot(slot.node, tpl.values[slot.idx]);
  }
  return frag;
}

export function render(
  view: TemplateResult | (() => unknown),
  container: Element | string | null,
): Disposer {
  const el = typeof container === 'string' ? document.querySelector(container) : container;
  if (!el) return () => {};
  el.textContent = '';

  let dispose: Disposer = () => {};
  createRoot((d) => {
    dispose = d;
    const anchor = document.createComment('qi-root');
    el.appendChild(anchor);
    const disposers: Disposer[] = [];
    if (typeof view === 'function') {
      bindNodeSlot(anchor, view);
    } else {
      insertValue(el, anchor, view, disposers);
    }
    onCleanup(() => {
      for (const id of disposers) id();
      el.textContent = '';
    });
  });
  return dispose;
}
