/**
 * QiUI HTML 声明式指令引擎（q-* / 奇-* 中英双语等价）—— 与 qi.html 共享同一个 Signals/Store 内核。
 *
 * 支持中英双语指令（可自由混写）：
 *   q-scope / 奇-作用域          绑定作用域（注册名或内联表达式）
 *   q-text / 奇-文本             响应式文本
 *   q-html / 奇-富文本           响应式 HTML
 *   q-show / 奇-显示             响应式显隐（不销毁 DOM）
 *   q-if / 奇-如果               条件挂载/卸载
 *   q-for / 奇-循环              keyed 响应式列表（支持 `item in list` 与 `项 在 列表`）
 *   q-key / 奇-键                列表项唯一键
 *   q-model / 奇-绑定            表单双向绑定
 *   q-ref / 奇-引用              注册 DOM 引用到 $refs.name
 *   q-link / 奇-链接             声明式路由跳转
 *   q-component / 奇-组件        挂载已注册的 qi.component(...)
 *   q-include / 奇-引入          异步加载 HTML 片段（支持 :q-include / :奇-引入、q-include-skeleton / 奇-引入骨架）
 *   q-define / 奇-定义           声明式组件定义（配 q-props / 奇-属性）
 *   q-sfc / 奇-单文件            单文件组件容器（由服务端 <!--#component--> / <!--#组件--> 生成）
 *   q-skeleton / 奇-骨架         原地骨架屏态
 *   q-cloak / 奇-遮罩            挂载后自动移除，防闪屏
 *   q-pre / 奇-原样              跳过 {{ expr }} 与子指令解析
 *   q-ignore / 奇-忽略           跳过子树绑定
 *   :attr / q-bind:attr / 奇-属性:attr  动态属性
 *   @ev / q-on:ev / 奇-事件:ev   事件监听（支持中文事件别名 @点击/@提交/@输入/@变更 与修饰符 .阻止/.冒泡/.自身/.一次/.回车/.退出/.防抖.N）
 *   {{ expr }}                   文本插值（自动 HTML 转义，支持 Signal 自动解包）
 */
import { batch, createRoot, effect, isSignal, onCleanup, store, type CleanupFn, type Disposer } from './signals';
import {
  getScopeFactory,
  isDefinedElement,
  mountComponent,
  registerDeclarativeTemplateBinder,
  scanDeclarativeTemplates,
  type QiCustomElement,
} from './component';
import { scanDeclarativeSFCs } from './sfc';
import { applyClassObject, applyStyleObject } from './template';
import { api } from './protocol';
import { toast } from './ui';
import { getActiveRouter } from './router';
import { autoHideBootSkeletonIfAllowed } from './skeleton';

const includeHtmlCache = new Map<string, Promise<string>>();

export function clearIncludeCache(url?: string): void {
  if (url) includeHtmlCache.delete(url);
  else includeHtmlCache.clear();
}

export function fetchIncludeHtml(url: string, noCache = false): Promise<string> {
  if (!noCache) {
    const cached = includeHtmlCache.get(url);
    if (cached) return cached;
  }
  const promise = fetch(url, { credentials: 'same-origin' }).then((res) => {
    if (!res.ok) throw new Error('HTTP ' + res.status + ' loading ' + url);
    return res.text();
  });
  if (!noCache) {
    includeHtmlCache.set(url, promise);
    promise.catch(() => { includeHtmlCache.delete(url); });
  }
  return promise;
}

export function preloadInclude(url: string): Promise<string> {
  return fetchIncludeHtml(url, false);
}

interface EvalCtx {
  state: Record<string, unknown>;
  locals: Record<string, unknown>;
  refs: Record<string, Element>;
}

const exprFnCache = new Map<string, (scope: Record<string, unknown>) => unknown>();
const stmtFnCache = new Map<string, (scope: Record<string, unknown>) => unknown>();

function compileExpr(expr: string): (scope: Record<string, unknown>) => unknown {
  let fn = exprFnCache.get(expr);
  if (!fn) {
    fn = new Function('$scope', 'with ($scope) { return (' + expr + '); }') as (
      scope: Record<string, unknown>,
    ) => unknown;
    exprFnCache.set(expr, fn);
  }
  return fn;
}

function compileStmt(stmt: string): (scope: Record<string, unknown>) => unknown {
  let fn = stmtFnCache.get(stmt);
  if (!fn) {
    fn = new Function('$scope', 'with ($scope) { ' + stmt + ' }') as (
      scope: Record<string, unknown>,
    ) => unknown;
    stmtFnCache.set(stmt, fn);
  }
  return fn;
}

function makeEvalScope(ctx: EvalCtx, el: Element, ev?: Event): Record<string, unknown> {
  const router = getActiveRouter();
  const helpers: Record<string, unknown> = {
    $el: el,
    $元素: el,
    $refs: ctx.refs,
    $引用: ctx.refs,
    $event: ev,
    $事件: ev,
    $api: api,
    $接口: api,
    $toast: toast,
    $提示: toast,
    $route: router ? router.route : null,
    $router: router,
    $路由: router,
    $nextTick: (cb: () => void) => queueMicrotask(cb),
    $emit: (name: string, detail?: unknown) => {
      try { el.dispatchEvent(new CustomEvent(name, { detail, bubbles: true })); } catch { /* ignore */ }
    },
    $派发: (name: string, detail?: unknown) => {
      try { el.dispatchEvent(new CustomEvent(name, { detail, bubbles: true })); } catch { /* ignore */ }
    },
  };

  return new Proxy(helpers, {
    has(_t, key) {
      if (key === Symbol.unscopables) return false;
      if (key in helpers) return true;
      if (key in ctx.locals) return true;
      if (key in ctx.state) return true;
      return false;
    },
    get(_t, key) {
      if (key in helpers) return helpers[key as string];
      if (key in ctx.locals) return ctx.locals[key as string];
      const v = ctx.state[key as string];
      // 在模板中访问函数自动绑定到响应式 state，避免丢失 this
      if (typeof v === 'function' && !isSignal(v)) {
        return (v as (...args: unknown[]) => unknown).bind(ctx.state);
      }
      return v;
    },
    set(_t, key, val) {
      if (key in ctx.locals) {
        ctx.locals[key as string] = val;
        return true;
      }
      ctx.state[key as string] = val;
      return true;
    },
  });
}

function evalExpression(expr: string, ctx: EvalCtx, el: Element, ev?: Event): unknown {
  try {
    return compileExpr(expr)(makeEvalScope(ctx, el, ev));
  } catch (err) {
    console.error('[QiUI] expression error: ' + expr, err);
    return undefined;
  }
}

function runStatement(expr: string, ctx: EvalCtx, el: Element, ev?: Event): void {
  const scopeObj = makeEvalScope(ctx, el, ev);
  const trimmed = expr.trim();
  // 如果写的是纯函数名/属性路径（含中文标识符，如 @click="submit" 或 @点击="加一"），直接调用并传 $event
  if (/^[\p{ID_Start}_$][\p{ID_Continue}$]*(\.[\p{ID_Start}_$][\p{ID_Continue}$]*)*$/u.test(trimmed)) {
    const val = evalExpression(trimmed, ctx, el, ev);
    if (typeof val === 'function') {
      (val as (e?: Event) => void)(ev);
      return;
    }
  }
  try {
    compileStmt(expr)(scopeObj);
  } catch (err) {
    console.error('[QiUI] handler error: ' + expr, err);
  }
}

function assignModelPath(path: string, value: unknown, ctx: EvalCtx): void {
  const segs = path.trim().split('.').filter(Boolean);
  if (segs.length === 0) return;
  let target: Record<string, unknown> = segs[0] in ctx.locals ? ctx.locals : ctx.state;
  for (let i = 0; i < segs.length - 1; i++) {
    const next = target[segs[i]];
    if (typeof next !== 'object' || next === null) return;
    target = next as Record<string, unknown>;
  }
  const last = segs[segs.length - 1];
  const cur = target[last];
  if (isSignal(cur)) {
    (cur as unknown as (v: unknown) => void)(value);
  } else {
    target[last] = value;
  }
}

function readModelPath(path: string, ctx: EvalCtx, el: Element): unknown {
  const v = evalExpression(path, ctx, el);
  return isSignal(v) ? v() : v;
}

const CN_DIRECTIVE_MAP: Record<string, string> = {
  '奇-作用域': 'q-scope',
  '奇-文本': 'q-text',
  '奇-富文本': 'q-html',
  '奇-显示': 'q-show',
  '奇-如果': 'q-if',
  '奇-循环': 'q-for',
  '奇-键': 'q-key',
  '奇-绑定': 'q-model',
  '奇-引用': 'q-ref',
  '奇-链接': 'q-link',
  '奇-组件': 'q-component',
  '奇-引入': 'q-include',
  ':奇-引入': ':q-include',
  '奇-引入骨架': 'q-include-skeleton',
  '奇-引入不缓存': 'q-include-nocache',
  '奇-定义': 'q-define',
  '奇-属性': 'q-props',
  '奇-单文件': 'q-sfc',
  '奇-骨架': 'q-skeleton',
  '奇-遮罩': 'q-cloak',
  '奇-原样': 'q-pre',
  '奇-忽略': 'q-ignore',
};

const CN_EVENT_MAP: Record<string, string> = {
  '点击': 'click',
  '双击': 'dblclick',
  '提交': 'submit',
  '输入': 'input',
  '变更': 'change',
  '聚焦': 'focus',
  '失焦': 'blur',
  '按键': 'keydown',
  '键盘': 'keydown',
  '抬键': 'keyup',
  '移入': 'mouseenter',
  '移出': 'mouseleave',
  '关闭': 'close',
};

const CN_MOD_MAP: Record<string, string> = {
  '阻止': 'prevent',
  '冒泡': 'stop',
  '自身': 'self',
  '一次': 'once',
  '回车': 'enter',
  '退出': 'esc',
  '防抖': 'debounce',
};

function normalizeDirName(name: string): string {
  if (name in CN_DIRECTIVE_MAP) return CN_DIRECTIVE_MAP[name];
  if (name.indexOf('奇-属性:') === 0) return 'q-bind:' + name.slice(5);
  if (name.indexOf('奇-事件:') === 0) return 'q-on:' + name.slice(5);
  return name;
}

function getDirAttr(el: Element, canonical: string): string | null {
  if (el.hasAttribute(canonical)) return el.getAttribute(canonical);
  for (const [cn, en] of Object.entries(CN_DIRECTIVE_MAP)) {
    if (en === canonical && el.hasAttribute(cn)) return el.getAttribute(cn);
  }
  return null;
}

function hasDirAttr(el: Element, canonical: string): boolean {
  return getDirAttr(el, canonical) !== null;
}

function removeDirAttr(el: Element, canonical: string): void {
  el.removeAttribute(canonical);
  for (const [cn, en] of Object.entries(CN_DIRECTIVE_MAP)) {
    if (en === canonical) el.removeAttribute(cn);
  }
}

function parseForExpr(raw: string): { itemVar: string; indexVar: string; listExpr: string } | null {
  // 支持英文 `item in list` / `(item, i) in list` 与中文 `项 在 列表` / `(项, 号) 在 列表`
  const m = raw.trim().match(
    /^(?:\(\s*([^\s,()]+)\s*,\s*([^\s,()]+)\s*\)|([^\s,()]+))\s+(?:in|在)\s+([\s\S]+)$/,
  );
  if (!m) return null;
  return {
    itemVar: m[1] || m[3],
    indexVar: m[2] || '$index',
    listExpr: m[4].trim(),
  };
}

function bindFor(el: Element, rawFor: string, ctx: EvalCtx): boolean {
  const parsed = parseForExpr(rawFor);
  if (!parsed) return false;
  const parent = el.parentNode;
  if (!parent) return false;

  const isTpl = el.tagName === 'TEMPLATE';
  const keyExpr = getDirAttr(el, 'q-key') || '';
  const proto = isTpl
    ? (el as HTMLTemplateElement).content
    : (() => {
        const clone = el.cloneNode(true) as Element;
        removeDirAttr(clone, 'q-for');
        removeDirAttr(clone, 'q-key');
        const frag = document.createDocumentFragment();
        frag.appendChild(clone);
        return frag;
      })();

  const anchor = document.createComment('q-for:' + parsed.listExpr);
  parent.insertBefore(anchor, el);
  parent.removeChild(el);

  interface Entry {
    start: Comment;
    end: Comment;
    locals: Record<string, unknown>;
    dispose: Disposer;
  }
  const entries = new Map<string | number, Entry>();
  let order: Array<string | number> = [];

  const nodesOf = (entry: Entry): Node[] => {
    const out: Node[] = [entry.start];
    let cur: Node | null = entry.start.nextSibling;
    while (cur) {
      out.push(cur);
      if (cur === entry.end) break;
      cur = cur.nextSibling;
    }
    return out;
  };

  effect(() => {
    const rawList = evalExpression(parsed.listExpr, ctx, anchor as unknown as Element);
    const resolved = isSignal(rawList) ? rawList() : rawList;
    const arr = Array.isArray(resolved) ? resolved : [];

    const nextKeys: Array<string | number> = [];
    const nextSet = new Set<string | number>();
    for (let i = 0; i < arr.length; i++) {
      let k: string | number = i;
      if (keyExpr) {
        const tmpCtx: EvalCtx = {
          state: ctx.state,
          locals: { ...ctx.locals, [parsed.itemVar]: arr[i], [parsed.indexVar]: i },
          refs: ctx.refs,
        };
        const kv = evalExpression(keyExpr, tmpCtx, anchor as unknown as Element);
        if (kv !== undefined && kv !== null) k = String(kv);
      }
      nextKeys.push(k);
      nextSet.add(k);
    }

    for (const oldKey of order) {
      if (!nextSet.has(oldKey)) {
        const entry = entries.get(oldKey);
        if (entry) {
          entry.dispose();
          for (const n of nodesOf(entry)) {
            if (n.parentNode) n.parentNode.removeChild(n);
          }
          entries.delete(oldKey);
        }
      }
    }

    const host = anchor.parentNode || parent;
    let cursor: Node = anchor;
    for (let i = nextKeys.length - 1; i >= 0; i--) {
      const k = nextKeys[i];
      let entry = entries.get(k);
      if (!entry) {
        const start = document.createComment('i:' + String(k));
        const end = document.createComment('/i');
        const locals = store<Record<string, unknown>>({
          ...ctx.locals,
          [parsed.itemVar]: arr[i],
          [parsed.indexVar]: i,
        });
        let disposeItem: Disposer = () => {};
        const frag = document.createDocumentFragment();
        frag.appendChild(start);
        frag.appendChild(proto.cloneNode(true));
        frag.appendChild(end);

        createRoot((d) => {
          disposeItem = d;
          const childCtx: EvalCtx = { state: ctx.state, locals, refs: ctx.refs };
          walkChildren(frag, childCtx);
        });
        host.insertBefore(frag, cursor);
        entry = { start, end, locals, dispose: disposeItem };
        entries.set(k, entry);
      } else {
        batch(() => {
          entry!.locals[parsed.itemVar] = arr[i];
          entry!.locals[parsed.indexVar] = i;
        });
        if (entry.end.nextSibling !== cursor) {
          for (const n of nodesOf(entry)) host.insertBefore(n, cursor);
        }
      }
      cursor = entry.start;
    }

    order = nextKeys;
  });

  onCleanup(() => {
    for (const entry of entries.values()) entry.dispose();
    entries.clear();
  });
  return true;
}

function bindIf(el: Element, expr: string, ctx: EvalCtx): boolean {
  const parent = el.parentNode;
  if (!parent) return false;
  const isTpl = el.tagName === 'TEMPLATE';
  const proto = isTpl
    ? (el as HTMLTemplateElement).content
    : (() => {
        const clone = el.cloneNode(true) as Element;
        removeDirAttr(clone, 'q-if');
        const frag = document.createDocumentFragment();
        frag.appendChild(clone);
        return frag;
      })();

  const start = document.createComment('q-if:' + expr);
  const end = document.createComment('/q-if');
  parent.insertBefore(start, el);
  parent.insertBefore(end, el);
  parent.removeChild(el);

  let mounted = false;
  let disposeBranch: Disposer | null = null;

  const unmountBranch = () => {
    if (disposeBranch) {
      disposeBranch();
      disposeBranch = null;
    }
    let cur = start.nextSibling;
    while (cur && cur !== end) {
      const next = cur.nextSibling;
      if (cur.parentNode) cur.parentNode.removeChild(cur);
      cur = next;
    }
    mounted = false;
  };

  effect(() => {
    const raw = evalExpression(expr, ctx, end as unknown as Element);
    const cond = Boolean(isSignal(raw) ? raw() : raw);
    if (cond && !mounted) {
      mounted = true;
      const frag = proto.cloneNode(true) as DocumentFragment;
      createRoot((d) => {
        disposeBranch = d;
        walkChildren(frag, ctx);
      });
      if (end.parentNode) end.parentNode.insertBefore(frag, end);
    } else if (!cond && mounted) {
      unmountBranch();
    }
  });

  onCleanup(unmountBranch);
  return true;
}

function bindDirectiveAttr(el: Element, rawName: string, expr: string, ctx: EvalCtx): void {
  const name = normalizeDirName(rawName);
  if (name === 'q-text') {
    effect(() => {
      const v = evalExpression(expr, ctx, el);
      const val = isSignal(v) ? v() : v;
      const text = val === null || val === undefined ? '' : String(val);
      if (el.textContent !== text) el.textContent = text;
    });
    return;
  }

  if (name === 'q-html') {
    effect(() => {
      const v = evalExpression(expr, ctx, el);
      const val = isSignal(v) ? v() : v;
      el.innerHTML = val === null || val === undefined ? '' : String(val);
    });
    return;
  }

  if (name === 'q-show') {
    const htmlEl = el as HTMLElement;
    const origDisplay = htmlEl.style.display === 'none' ? '' : htmlEl.style.display;
    effect(() => {
      const v = evalExpression(expr, ctx, el);
      const ok = Boolean(isSignal(v) ? v() : v);
      htmlEl.style.display = ok ? origDisplay : 'none';
    });
    return;
  }

  if (name === 'q-skeleton') {
    effect(() => {
      const v = evalExpression(expr, ctx, el);
      const active = Boolean(isSignal(v) ? v() : v);
      el.classList.toggle('qi-is-skeleton', active);
      if (active) el.setAttribute('aria-busy', 'true');
      else el.removeAttribute('aria-busy');
    });
    return;
  }

  if (name === 'q-model') {
    const tag = el.tagName;
    if (tag === 'INPUT' && (el as HTMLInputElement).type === 'checkbox') {
      const inp = el as HTMLInputElement;
      effect(() => { inp.checked = Boolean(readModelPath(expr, ctx, el)); });
      const onChange = () => assignModelPath(expr, inp.checked, ctx);
      inp.addEventListener('change', onChange);
      onCleanup(() => inp.removeEventListener('change', onChange));
    } else if (tag === 'INPUT' && (el as HTMLInputElement).type === 'radio') {
      const inp = el as HTMLInputElement;
      effect(() => { inp.checked = String(readModelPath(expr, ctx, el)) === inp.value; });
      const onChange = () => { if (inp.checked) assignModelPath(expr, inp.value, ctx); };
      inp.addEventListener('change', onChange);
      onCleanup(() => inp.removeEventListener('change', onChange));
    } else {
      const inp = el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
      const isNum = tag === 'INPUT' && ((inp as HTMLInputElement).type === 'number' || (inp as HTMLInputElement).type === 'range');
      effect(() => {
        const val = readModelPath(expr, ctx, el);
        const str = val === null || val === undefined ? '' : String(val);
        if (inp.value !== str) inp.value = str;
      });
      const evName = tag === 'SELECT' ? 'change' : 'input';
      const onInput = () => {
        const next: unknown = isNum ? (inp.value === '' ? '' : Number(inp.value)) : inp.value;
        assignModelPath(expr, next, ctx);
      };
      inp.addEventListener(evName, onInput);
      onCleanup(() => inp.removeEventListener(evName, onInput));
    }
    return;
  }

  if (name === 'q-link') {
    const onClick = (ev: Event) => {
      const router = getActiveRouter();
      if (!router) return;
      ev.preventDefault();
      router.push(expr);
    };
    el.addEventListener('click', onClick);
    onCleanup(() => el.removeEventListener('click', onClick));
    return;
  }

  // q-bind:attr 或 :attr
  if (name.indexOf('q-bind:') === 0 || name.charAt(0) === ':') {
    const targetAttr = name.charAt(0) === ':' ? name.slice(1) : name.slice(7);
    const customEl = el as QiCustomElement;
    if (
      isDefinedElement(el.tagName) &&
      typeof customEl.__qiSetProp !== 'function' &&
      typeof customElements !== 'undefined' &&
      typeof customElements.upgrade === 'function'
    ) {
      customElements.upgrade(el);
    }
    const isCustomTarget = targetAttr !== 'class' && targetAttr !== 'style' && targetAttr !== 'id';
    effect(() => {
      const raw = evalExpression(expr, ctx, el);
      const val = isSignal(raw) ? raw() : raw;
      if (isCustomTarget && typeof customEl.__qiSetProp === 'function') {
        customEl.__qiSetProp(targetAttr, val);
      } else if (targetAttr === 'class' && typeof val === 'object' && val !== null) {
        applyClassObject(el, val as Record<string, unknown>);
      } else if (targetAttr === 'style' && typeof val === 'object' && val !== null) {
        applyStyleObject(el as HTMLElement, val as Record<string, unknown>);
      } else if (val === false || val === null || val === undefined) {
        el.removeAttribute(targetAttr);
      } else if (val === true) {
        el.setAttribute(targetAttr, '');
      } else {
        el.setAttribute(targetAttr, String(val));
      }
    });
    return;
  }

  // q-on:event 或 @event（支持英文/中文事件名与修饰符：.prevent/.阻止 .stop/.冒泡 .self/.自身 .once/.一次 .enter/.回车 .esc/.退出 .debounce.N/.防抖.N）
  if (name.indexOf('q-on:') === 0 || name.charAt(0) === '@') {
    const spec = name.charAt(0) === '@' ? name.slice(1) : name.slice(5);
    const parts = spec.split('.');
    const rawEv = parts[0];
    const evName = CN_EVENT_MAP[rawEv] || rawEv;
    const normParts = parts.slice(1).map((p) => CN_MOD_MAP[p] || p);
    const mods = new Set(normParts);
    let debounceMs = 0;
    const dbIdx = normParts.indexOf('debounce');
    if (dbIdx >= 0) {
      debounceMs = Number(normParts[dbIdx + 1]) || 250;
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    const listener = (ev: Event) => {
      if (mods.has('prevent')) ev.preventDefault();
      if (mods.has('stop')) ev.stopPropagation();
      if (mods.has('self') && ev.target !== el) return;
      if (mods.has('enter') && (ev as KeyboardEvent).key !== 'Enter') return;
      if (mods.has('esc') && (ev as KeyboardEvent).key !== 'Escape') return;
      if (debounceMs > 0) {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => runStatement(expr, ctx, el, ev), debounceMs);
      } else {
        runStatement(expr, ctx, el, ev);
      }
    };
    el.addEventListener(evName, listener, { once: mods.has('once') });
    onCleanup(() => {
      if (timer) clearTimeout(timer);
      el.removeEventListener(evName, listener);
    });
  }
}

function bindComponentHost(el: Element, compName: string, ctx: EvalCtx): void {
  const props: Record<string, unknown> = {};
  const toCamelKey = (s: string) => s.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
  for (const attr of Array.from(el.attributes)) {
    if (attr.name === 'q-component') continue;
    if (attr.name.charAt(0) === '@') {
      bindDirectiveAttr(el, attr.name, attr.value, ctx);
    } else if (attr.name.charAt(0) === ':') {
      const rawK = attr.name.slice(1);
      const camelK = toCamelKey(rawK);
      const expr = attr.value;
      const getter = () => {
        const v = evalExpression(expr, ctx, el);
        return isSignal(v) ? v() : v;
      };
      Object.defineProperty(props, rawK, { enumerable: true, get: getter });
      if (camelK !== rawK) {
        Object.defineProperty(props, camelK, { enumerable: true, get: getter });
      }
    } else if (attr.name.indexOf('q-') !== 0) {
      props[attr.name] = attr.value;
      const camelK = toCamelKey(attr.name);
      if (camelK !== attr.name) props[camelK] = attr.value;
    }
  }
  const slotDefault: Node[] = [];
  const slotNamed: Record<string, Node[]> = {};
  for (const k of Array.from(el.childNodes)) {
    if (k.nodeType === 1) {
      const sn = (k as Element).getAttribute('slot');
      if (sn) {
        (k as Element).removeAttribute('slot');
        if (!slotNamed[sn]) slotNamed[sn] = [];
        slotNamed[sn].push(k);
        continue;
      }
    }
    slotDefault.push(k);
  }
  el.textContent = '';
  el.appendChild(mountComponent(compName, props, el, { default: slotDefault, named: slotNamed }));
}

function bindIncludeHost(el: Element, rawUrl: string, dynamic: boolean, ctx: EvalCtx): void {
  const noCache = hasDirAttr(el, 'q-include-nocache');
  const skelVariant = (getDirAttr(el, 'q-include-skeleton') || '').trim();
  removeDirAttr(el, 'q-include');
  removeDirAttr(el, ':q-include');
  el.removeAttribute('q-bind:q-include');
  el.removeAttribute('奇-属性:奇-引入');

  // 先绑定宿主自身其他指令（如 class / q-show / @qi:include-loaded）
  for (const attr of Array.from(el.attributes)) {
    const n = normalizeDirName(attr.name);
    if (n === 'q-include-nocache' || n === 'q-include-skeleton') continue;
    if (n.indexOf('q-') === 0 || n.charAt(0) === ':' || n.charAt(0) === '@') {
      bindDirectiveAttr(el, n, attr.value, ctx);
    }
  }

  let seq = 0;
  let disposed = false;
  let childDispose: Disposer | null = null;

  const disposeChild = () => {
    if (childDispose) {
      childDispose();
      childDispose = null;
    }
  };

  const renderLoading = () => {
    if (!skelVariant) return;
    const sk = document.createElement('qi-skeleton');
    sk.setAttribute('variant', skelVariant);
    sk.setAttribute('loading', 'true');
    el.textContent = '';
    el.appendChild(sk);
  };

  const loadUrl = (url: string) => {
    const target = (url || '').trim();
    const mySeq = ++seq;
    disposeChild();
    if (!target) {
      el.textContent = '';
      return;
    }
    el.setAttribute('data-qi-include-state', 'loading');
    renderLoading();
    fetchIncludeHtml(target, noCache).then(
      (htmlText) => {
        if (disposed || mySeq !== seq) return;
        const tpl = document.createElement('template');
        tpl.innerHTML = htmlText;
        scanDeclarativeSFCs(tpl.content);
        scanDeclarativeTemplates(tpl.content);
        el.textContent = '';
        el.appendChild(tpl.content);
        el.setAttribute('data-qi-include-state', 'loaded');
        createRoot((d) => {
          childDispose = d;
          walkChildren(el, ctx);
        });
        try {
          el.dispatchEvent(new CustomEvent('qi:include-loaded', { detail: { url: target }, bubbles: true }));
        } catch { /* ignore */ }
      },
      (err) => {
        if (disposed || mySeq !== seq) return;
        el.setAttribute('data-qi-include-state', 'error');
        console.error('[QiUI] q-include error: ' + target, err);
        try {
          el.dispatchEvent(new CustomEvent('qi:include-error', { detail: { url: target, error: err }, bubbles: true }));
        } catch { /* ignore */ }
      },
    );
  };

  if (dynamic) {
    effect(() => {
      const v = evalExpression(rawUrl, ctx, el);
      const val = isSignal(v) ? v() : v;
      loadUrl(val === null || val === undefined ? '' : String(val));
    });
  } else {
    loadUrl(rawUrl);
  }

  onCleanup(() => {
    disposed = true;
    seq++;
    disposeChild();
  });
}

const INTERP_RE = /\{\{([\s\S]+?)\}\}/g;

function bindTextInterpolation(textNode: Text, ctx: EvalCtx, hostEl: Element): void {
  const raw = textNode.nodeValue || '';
  if (raw.indexOf('{{') < 0 || raw.indexOf('}}') < 0) return;

  const parts: Array<{ dynamic: boolean; text: string }> = [];
  let lastIdx = 0;
  INTERP_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INTERP_RE.exec(raw)) !== null) {
    if (m.index > lastIdx) {
      parts.push({ dynamic: false, text: raw.slice(lastIdx, m.index) });
    }
    const expr = m[1].trim();
    if (expr) parts.push({ dynamic: true, text: expr });
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < raw.length) {
    parts.push({ dynamic: false, text: raw.slice(lastIdx) });
  }
  if (!parts.some((p) => p.dynamic)) return;

  effect(() => {
    let out = '';
    for (const p of parts) {
      if (!p.dynamic) {
        out += p.text;
      } else {
        const v = evalExpression(p.text, ctx, hostEl);
        const val = isSignal(v) ? v() : v;
        if (val !== null && val !== undefined) out += String(val);
      }
    }
    if (textNode.nodeValue !== out) textNode.nodeValue = out;
  });
}

function walkElement(el: Element, ctx: EvalCtx, skipNodes?: Set<Node>): void {
  if (skipNodes && skipNodes.has(el)) return;
  if (hasDirAttr(el, 'q-ignore') || hasDirAttr(el, 'q-pre')) return;
  if (hasDirAttr(el, 'q-cloak')) removeDirAttr(el, 'q-cloak');
  if (el.tagName === 'TEMPLATE' && (hasDirAttr(el, 'q-define') || hasDirAttr(el, 'q-sfc'))) return;
  if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') return;

  // 嵌套子作用域独立挂载
  if (hasDirAttr(el, 'q-scope')) {
    mountScopeElement(el, ctx);
    return;
  }

  // 结构指令优先处理（q-for/奇-循环 / q-if/奇-如果）
  const forExpr = getDirAttr(el, 'q-for');
  if (forExpr) {
    bindFor(el, forExpr, ctx);
    return;
  }
  const ifExpr = getDirAttr(el, 'q-if');
  if (ifExpr) {
    bindIf(el, ifExpr, ctx);
    return;
  }

  const refName = getDirAttr(el, 'q-ref');
  if (refName) ctx.refs[refName] = el;

  // 声明式外部 HTML 片段加载（q-include / 奇-引入 或 :q-include / :奇-引入）
  if (hasDirAttr(el, 'q-include')) {
    bindIncludeHost(el, getDirAttr(el, 'q-include') || '', false, ctx);
    return;
  }
  if (hasDirAttr(el, ':q-include') || el.hasAttribute('q-bind:q-include') || el.hasAttribute('奇-属性:奇-引入')) {
    const expr = getDirAttr(el, ':q-include') || el.getAttribute('q-bind:q-include') || el.getAttribute('奇-属性:奇-引入') || '';
    bindIncludeHost(el, expr, true, ctx);
    return;
  }

  const compName = getDirAttr(el, 'q-component');
  if (compName) {
    bindComponentHost(el, compName, ctx);
    return;
  }

  // 自定义元素（Qi.define / <template q-define> / SFC）先确保在脱离文档的 Fragment 中（q-for / q-if）已完成升级，
  // 再绑定宿主指令（含 :prop / @event）；仅对父模板传入的 slot 子节点继续递归绑定
  const isCustom = isDefinedElement(el.tagName);
  if (
    isCustom &&
    typeof (el as QiCustomElement).__qiSetProp !== 'function' &&
    typeof customElements !== 'undefined' &&
    typeof customElements.upgrade === 'function'
  ) {
    customElements.upgrade(el);
  }
  let ownsInnerContent = false;
  for (const attr of Array.from(el.attributes)) {
    const n = normalizeDirName(attr.name);
    if (n === 'q-text' || n === 'q-html') ownsInnerContent = true;
    if (n.indexOf('q-') === 0 || n.charAt(0) === ':' || n.charAt(0) === '@') {
      bindDirectiveAttr(el, n, attr.value, ctx);
    }
  }

  if (ownsInnerContent) return;

  if (!isCustom) {
    if (el.tagName !== 'TEXTAREA') {
      walkChildren(el, ctx, skipNodes);
    }
  } else {
    // 精准绑定用户通过插槽透传进来的元素与文本节点（支持 {{ expr }} / @click / :class / q-for / q-if）
    const ce = el as QiCustomElement;
    if (ce.__qiConnected) {
      const slotRoots = ce.__qiSlotRoots;
      if (Array.isArray(slotRoots) && slotRoots.length > 0) {
        for (const n of slotRoots) {
          if (n.nodeType === 1) walkElement(n as Element, ctx, skipNodes);
          else if (n.nodeType === 3) bindTextInterpolation(n as Text, ctx, el);
        }
      }
    } else {
      // 处于脱离文档的 Fragment（如 q-for / q-if）中尚未触发 connectedCallback，当前直接子节点即为原始插槽节点
      walkChildren(el, ctx, skipNodes);
    }
  }
}

function walkChildren(node: ParentNode, ctx: EvalCtx, skipNodes?: Set<Node>): void {
  const hostEl = (node.nodeType === 1 ? node : document.body) as Element;
  const nodes = Array.from(node.childNodes);
  for (const child of nodes) {
    if (child.nodeType === 1) {
      walkElement(child as Element, ctx, skipNodes);
    } else if (child.nodeType === 3) {
      if (skipNodes && skipNodes.has(child)) continue;
      bindTextInterpolation(child as Text, ctx, hostEl);
    }
  }
}

// 注册给 component.ts 使用，令 <template q-define> 与 Qi.defineTemplate 复用到完整 q-* 指令引擎
registerDeclarativeTemplateBinder((root, state, skipNodes) => {
  const ctx: EvalCtx = { state, locals: {}, refs: {} };
  walkChildren(root, ctx, skipNodes);
});

function mountScopeElement(el: Element, parentCtx?: EvalCtx): Disposer {
  const rawScope = (getDirAttr(el, 'q-scope') || '').trim();
  removeDirAttr(el, 'q-scope');

  let dispose: Disposer = () => {};
  const mountCallbacks: Array<(state: Record<string, unknown>) => void | CleanupFn> = [];

  createRoot((d) => {
    dispose = d;
    let rawObj: Record<string, unknown> = {};
    const factory = rawScope ? getScopeFactory(rawScope) : undefined;
    if (factory) {
      rawObj = factory({
        el,
        onMount: (fn) => mountCallbacks.push(fn),
        onCleanup,
      }) || {};
    } else if (rawScope) {
      const baseCtx: EvalCtx = parentCtx || { state: {}, locals: {}, refs: {} };
      const evaluated = evalExpression(rawScope, baseCtx, el);
      if (evaluated && typeof evaluated === 'object') {
        rawObj = evaluated as Record<string, unknown>;
      }
    }

    const reactiveState = store(rawObj);
    const ctx: EvalCtx = {
      state: reactiveState,
      locals: parentCtx ? { ...parentCtx.locals } : {},
      refs: {},
    };

    if (hasDirAttr(el, 'q-cloak')) removeDirAttr(el, 'q-cloak');
    const refName = getDirAttr(el, 'q-ref');
    if (refName) ctx.refs[refName] = el;
    for (const attr of Array.from(el.attributes)) {
      const n = normalizeDirName(attr.name);
      if (n.indexOf('q-') === 0 || n.charAt(0) === ':' || n.charAt(0) === '@') {
        bindDirectiveAttr(el, n, attr.value, ctx);
      }
    }
    walkChildren(el, ctx);

    if (mountCallbacks.length > 0 || typeof reactiveState.init === 'function') {
      queueMicrotask(() => {
        if (typeof reactiveState.init === 'function') {
          try {
            const c = (reactiveState.init as () => void | CleanupFn).call(reactiveState);
            if (typeof c === 'function') onCleanup(c);
          } catch (err) {
            console.error('[QiUI] scope init error', err);
          }
        }
        for (const cb of mountCallbacks) {
          try {
            const c = cb.call(reactiveState, reactiveState);
            if (typeof c === 'function') onCleanup(c);
          } catch (err) {
            console.error('[QiUI] scope onMount error', err);
          }
        }
      });
    }
  });

  return dispose;
}

export function mount(root: Element | string | null = document.body, data?: Record<string, unknown>): Disposer {
  const el = typeof root === 'string' ? document.querySelector(root) : root;
  if (!el) return () => {};

  // 先扫描并注册 <template q-sfc="..."> 与 <template q-define="..."> 声明式组件，确保后续自定义标签立即升级
  scanDeclarativeSFCs(document);
  scanDeclarativeTemplates(document);
  if (el !== document.body) {
    scanDeclarativeSFCs(el);
    scanDeclarativeTemplates(el);
  }

  if (data) {
    let dispose: Disposer = () => {};
    createRoot((d) => {
      dispose = d;
      const reactiveState = store(data);
      const ctx: EvalCtx = { state: reactiveState, locals: {}, refs: {} };
      walkElement(el, ctx);
    });
    autoHideBootSkeletonIfAllowed();
    return dispose;
  }

  const disposers: Disposer[] = [];
  if (hasDirAttr(el, 'q-scope')) {
    disposers.push(mountScopeElement(el));
  } else {
    const roots = Array.from(el.querySelectorAll('[q-scope],[奇-作用域]'));
    for (const r of roots) {
      // 只挂顶层 q-scope / 奇-作用域，嵌套的由父作用域递归挂载
      if (!r.parentElement || !r.parentElement.closest('[q-scope],[奇-作用域]')) {
        disposers.push(mountScopeElement(r));
      }
    }
  }
  autoHideBootSkeletonIfAllowed();
  return () => {
    for (const d of disposers) d();
  };
}
