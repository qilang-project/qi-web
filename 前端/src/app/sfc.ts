/**
 * QiUI 类 Vue 单文件组件（SFC）引擎（零 Node / 零构建）：
 *
 * 在标准 `.html` 文件中直接编写 `<template>` + `<script>` + `<style scoped>`：
 *
 *   <template>
 *     <div class="card">
 *       <h3>{{ title }}</h3>
 *       <button @click="inc">计数 {{ count }}</button>
 *       <slot></slot>
 *     </div>
 *   </template>
 *   <script>
 *   export default {
 *     name: 'my-card',
 *     props: ['title'],
 *     setup(props, { emit }) {
 *       return { count: 0, inc() { this.count++; emit('change', this.count); } };
 *     }
 *   };
 *   </script>
 *   <style scoped>
 *   .card { padding: 16px; border-radius: 12px; }
 *   [data-theme="dark"] .card { background: #131c2e; }
 *   </style>
 *
 * 三种加载方式：
 *   1. 服务端零延迟内联：HTML 中写 <!--#component file="components/my-card.html"-->
 *   2. 内联声明：<template q-sfc="my-card">...</template>
 *   3. 客户端按需异步加载：await Qi.loadComponent('/static/components/my-card.html')
 */
import { defineTemplate, type ComponentContext } from './component';

export interface SFCOptions {
  name?: string;
  名称?: string;
  props?: string[];
  属性?: string[];
  setup?: (props: Record<string, unknown>, ctx: BilingualComponentContext) => Record<string, unknown> | void;
  初始化?: (props: Record<string, unknown>, ctx: BilingualComponentContext) => Record<string, unknown> | void;
  methods?: Record<string, (...args: unknown[]) => unknown>;
  方法?: Record<string, (...args: unknown[]) => unknown>;
  data?: (props: Record<string, unknown>) => Record<string, unknown>;
  数据?: (props: Record<string, unknown>) => Record<string, unknown>;
}

export interface BilingualComponentContext extends ComponentContext {
  元素: Element | null;
  插槽: ComponentContext['slots'];
  挂载后: ComponentContext['onMount'];
  清理: ComponentContext['onCleanup'];
  派发: ComponentContext['emit'];
}

const injectedScopes = new Set<string>();
const sfcFetchCache = new Map<string, Promise<string>>();

/** 确定性 FNV-1a 短哈希，生成 data-q-xxxxxxxx 作用域属性名。 */
export function scopeAttrFor(tagName: string): string {
  let h = 0x811c9dc5;
  const s = tagName.toLowerCase();
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return 'data-q-' + (h >>> 0).toString(16).padStart(8, '0').slice(0, 8);
}

/** 按顶层逗号切分选择器列表（忽略 () 与 [] 内部逗号）。 */
function splitSelectors(raw: string): string[] {
  const out: string[] = [];
  let depthParen = 0;
  let depthBracket = 0;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charAt(i);
    if (ch === '(') depthParen++;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '[') depthBracket++;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === ',' && depthParen === 0 && depthBracket === 0) {
      const part = raw.slice(start, i).trim();
      if (part) out.push(part);
      start = i + 1;
    }
  }
  const tail = raw.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

/**
 * 为单条选择器注入 `[data-q-xxx]`：
 *   - `:host` → `tagName`
 *   - `:global(sel)` → `sel`
 *   - `:deep(inner)` → `prefix[data-q-xxx] inner`（兼容 Vue 3）
 *   - 普通选择器在最后一个复合选择器的伪类/伪元素前注入 `[data-q-xxx]`，
 *     使 `[data-theme="dark"] .card:hover` 变为 `[data-theme="dark"] .card[data-q-xxx]:hover`。
 */
function scopeSingleSelector(sel: string, attrSelector: string, tagName: string): string {
  const trimmed = sel.trim();
  if (!trimmed) return trimmed;

  // :global(...) 原样放行
  const globalMatch = trimmed.match(/^:global\(([\s\S]+)\)$/);
  if (globalMatch) return globalMatch[1].trim();

  // :host / :host(...) 替换为组件宿主标签名
  if (trimmed.indexOf(':host') >= 0) {
    return trimmed
      .replace(/:host\(([^)]+)\)/g, (_m, cond: string) => tagName + cond.trim())
      .replace(/:host\b/g, tagName);
  }

  // :deep(inner)
  const deepIdx = trimmed.indexOf(':deep(');
  if (deepIdx >= 0) {
    const before = trimmed.slice(0, deepIdx).trim();
    const rest = trimmed.slice(deepIdx + 6);
    let depth = 1;
    let end = -1;
    for (let i = 0; i < rest.length; i++) {
      const c = rest.charAt(i);
      if (c === '(') depth++;
      else if (c === ')') {
        depth--;
        if (depth === 0) { end = i; break; }
      }
    }
    if (end >= 0) {
      const inner = rest.slice(0, end).trim();
      const after = rest.slice(end + 1).trim();
      const scopedBefore = before ? scopeSingleSelector(before, attrSelector, tagName) : attrSelector;
      return (scopedBefore + ' ' + inner + (after ? ' ' + after : '')).trim();
    }
  }

  // 定位最后一个组合符（空格 / > / + / ~）之后的末尾复合选择器
  let depthParen = 0;
  let depthBracket = 0;
  let lastSplit = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed.charAt(i);
    if (ch === '(') depthParen++;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '[') depthBracket++;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
    else if (depthParen === 0 && depthBracket === 0 && (ch === ' ' || ch === '\t' || ch === '\n' || ch === '>' || ch === '+' || ch === '~')) {
      lastSplit = i;
    }
  }

  const head = trimmed.slice(0, lastSplit + 1);
  const tail = trimmed.slice(lastSplit + 1);
  if (!tail) return trimmed;

  // 在末尾复合选择器的第一个伪类/伪元素（忽略 [...] 内冒号）之前插入 [data-q-xxx]
  let inBracket = 0;
  let pseudoPos = -1;
  for (let i = 0; i < tail.length; i++) {
    const ch = tail.charAt(i);
    if (ch === '[') inBracket++;
    else if (ch === ']') inBracket = Math.max(0, inBracket - 1);
    else if (ch === ':' && inBracket === 0) {
      pseudoPos = i;
      break;
    }
  }

  if (pseudoPos < 0) return head + tail + attrSelector;
  if (pseudoPos === 0) return head + attrSelector + tail;
  return head + tail.slice(0, pseudoPos) + attrSelector + tail.slice(pseudoPos);
}

/**
 * 轻量级、支持 @media / @supports / @container / @keyframes / :deep() / :host 的 CSS 作用域重写器。
 */
export function scopeCss(css: string, scopeAttr: string, tagName: string): string {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const attrSel = '[' + scopeAttr + ']';
  const tag = tagName.toLowerCase();

  const walk = (src: string): string => {
    let out = '';
    let i = 0;
    const len = src.length;

    while (i < len) {
      while (i < len && /\s/.test(src.charAt(i))) {
        out += src.charAt(i);
        i++;
      }
      if (i >= len) break;

      // 寻找下一个 '{' 或 ';'
      let j = i;
      let inStr = '';
      while (j < len) {
        const c = src.charAt(j);
        if (inStr) {
          if (c === '\\') { j += 2; continue; }
          if (c === inStr) inStr = '';
        } else if (c === '"' || c === "'") {
          inStr = c;
        } else if (c === '{' || c === ';') {
          break;
        }
        j++;
      }

      if (j >= len) {
        out += src.slice(i);
        break;
      }

      if (src.charAt(j) === ';') {
        out += src.slice(i, j + 1);
        i = j + 1;
        continue;
      }

      const prelude = src.slice(i, j).trim();
      // 匹配配对的 '}'
      let depth = 1;
      let k = j + 1;
      inStr = '';
      while (k < len && depth > 0) {
        const c = src.charAt(k);
        if (inStr) {
          if (c === '\\') { k += 2; continue; }
          if (c === inStr) inStr = '';
        } else if (c === '"' || c === "'") {
          inStr = c;
        } else if (c === '{') {
          depth++;
        } else if (c === '}') {
          depth--;
        }
        k++;
      }
      const body = src.slice(j + 1, k - 1);

      if (prelude.charAt(0) === '@') {
        const lower = prelude.toLowerCase();
        if (
          lower.indexOf('@media') === 0 ||
          lower.indexOf('@supports') === 0 ||
          lower.indexOf('@container') === 0 ||
          lower.indexOf('@layer') === 0
        ) {
          out += prelude + '{' + walk(body) + '}';
        } else {
          // @keyframes / @font-face / @property 原样保留
          out += prelude + '{' + body + '}';
        }
      } else {
        const scopedSels = splitSelectors(prelude)
          .map((s) => scopeSingleSelector(s, attrSel, tag))
          .join(', ');
        out += scopedSels + '{' + body + '}';
      }

      i = k;
    }

    return out;
  };

  return walk(clean);
}

function injectComponentStyle(tagName: string, cssText: string, scoped: boolean, scopeAttr: string): void {
  if (typeof document === 'undefined') return;
  const trimmed = cssText.trim();
  if (!trimmed) return;
  const key = tagName.toLowerCase() + (scoped ? ':scoped' : ':global') + ':' + trimmed.length;
  if (injectedScopes.has(key)) return;
  injectedScopes.add(key);

  const finalCss = scoped ? scopeCss(trimmed, scopeAttr, tagName) : trimmed;
  const styleEl = document.createElement('style');
  styleEl.setAttribute('data-qi-sfc-style', tagName.toLowerCase());
  if (scoped) styleEl.setAttribute('data-qi-scope', scopeAttr);
  styleEl.textContent = finalCss;
  (document.head || document.documentElement).appendChild(styleEl);
}

function resolveImports(code: string, baseUrl?: string): string {
  if (!baseUrl) return code;
  let base: URL;
  try {
    base = new URL(baseUrl, typeof window !== 'undefined' ? window.location.href : 'http://localhost/');
  } catch {
    return code;
  }
  return code.replace(
    /(\bfrom\s*|import\s*\(\s*)(['"])(\.\.?\/[^'"]+)\2/g,
    (_m, prefix: string, q: string, rel: string) => {
      try {
        return prefix + q + new URL(rel, base).href + q;
      } catch {
        return _m;
      }
    },
  );
}

function evalSfcScriptSync(scriptText: string): SFCOptions {
  const code = scriptText.trim();
  if (!code) return {};
  const win = typeof window !== 'undefined' ? (window as unknown as { Qi?: unknown; 奇?: unknown }) : undefined;
  const qiObj = win ? win.Qi : undefined;
  const qiCn = win ? (win.奇 || win.Qi) : undefined;
  // 支持 `export default { ... }` 与 `return { ... }`，同时注入英文 Qi/qi 与中文 奇
  const transformed = code.replace(/\bexport\s+default\b/, 'return');
  try {
    const fn = new Function('Qi', 'qi', '奇', transformed);
    const res = fn(qiObj, qiObj, qiCn);
    return res && typeof res === 'object' ? (res as SFCOptions) : {};
  } catch (err) {
    console.error('[QiUI] SFC <script> error', err);
    return {};
  }
}

async function evalSfcScriptAsync(scriptText: string, baseUrl?: string): Promise<SFCOptions> {
  const code = scriptText.trim();
  if (!code) return {};
  // 若不包含静态 import 语句，直接同步执行（零 Blob URL 开销，兼容严格 CSP 与测试环境）
  if (!/^\s*import\s+/m.test(code)) {
    return evalSfcScriptSync(code);
  }
  const resolved = resolveImports(code, baseUrl);
  const blob = new Blob([resolved], { type: 'text/javascript' });
  const blobUrl = URL.createObjectURL(blob);
  try {
    const mod = await import(/* @vite-ignore */ blobUrl);
    return (mod && mod.default && typeof mod.default === 'object' ? mod.default : {}) as SFCOptions;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

function normalizeTagFromUrl(url: string): string {
  const clean = url.split('?')[0].split('#')[0];
  const base = clean.slice(clean.lastIndexOf('/') + 1).replace(/\.(comp\.html|qic|html)$/i, '');
  const kebab = base
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^a-zA-Z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  if (!kebab) return 'qi-sfc-component';
  return kebab.indexOf('-') >= 0 ? kebab : ('qi-' + kebab);
}

function extractSfcParts(container: DocumentFragment): {
  tpl: HTMLTemplateElement | null;
  scriptText: string;
  styles: Array<{ css: string; scoped: boolean }>;
} {
  let tpl: HTMLTemplateElement | null = null;
  let scriptText = '';
  const styles: Array<{ css: string; scoped: boolean }> = [];

  for (const child of Array.from(container.children)) {
    const tag = child.tagName;
    if (tag === 'TEMPLATE' && !tpl) {
      tpl = child as HTMLTemplateElement;
    } else if (tag === 'SCRIPT') {
      scriptText += (child.textContent || '') + '\n';
    } else if (tag === 'STYLE') {
      styles.push({
        css: child.textContent || '',
        scoped: child.hasAttribute('scoped') || child.hasAttribute('局部'),
      });
    }
  }

  // 若用户未包裹外层 <template>，把剩余非 script/style 节点自动视作模板
  if (!tpl) {
    const fallback = document.createElement('template');
    for (const n of Array.from(container.childNodes)) {
      if (n.nodeType === 1 && ((n as Element).tagName === 'SCRIPT' || (n as Element).tagName === 'STYLE')) {
        continue;
      }
      fallback.content.appendChild(n);
    }
    tpl = fallback;
  }

  return { tpl, scriptText, styles };
}

const CN_EMIT_MAP: Record<string, string> = {
  '点击': 'click',
  '提交': 'submit',
  '输入': 'input',
  '变更': 'change',
  '关闭': 'close',
};

function registerParsedSfc(
  fallbackTag: string,
  tpl: HTMLTemplateElement,
  styles: Array<{ css: string; scoped: boolean }>,
  opts: SFCOptions,
): string {
  const rawName = (opts.name || opts.名称 || fallbackTag || '').trim().toLowerCase();
  const tagName = rawName.indexOf('-') >= 0 ? rawName : ('qi-' + rawName);
  const hasScoped = styles.some((s) => s.scoped);
  const scopeAttr = hasScoped ? scopeAttrFor(tagName) : '';

  for (const st of styles) {
    injectComponentStyle(tagName, st.css, st.scoped, scopeAttr);
  }

  const declaredProps = opts.props || opts.属性 || [];
  const dataFn = opts.data || opts.数据;
  const methodsObj = opts.methods || opts.方法;
  const setupHook = opts.setup || opts.初始化;

  const setupFn = (props: Record<string, unknown>, ctx: ComponentContext): Record<string, unknown> => {
    const emitNorm = (evName: string, detail?: unknown) => {
      ctx.emit(CN_EMIT_MAP[evName] || evName, detail);
    };
    const bCtx: BilingualComponentContext = {
      ...ctx,
      emit: emitNorm,
      元素: ctx.el,
      插槽: ctx.slots,
      挂载后: ctx.onMount,
      清理: ctx.onCleanup,
      派发: emitNorm,
    };
    const out: Record<string, unknown> = {};
    if (typeof dataFn === 'function') {
      Object.assign(out, dataFn(props) || {});
    }
    if (methodsObj && typeof methodsObj === 'object') {
      Object.assign(out, methodsObj);
    }
    if (typeof setupHook === 'function') {
      const s = setupHook(props, bCtx);
      if (s && typeof s === 'object') Object.assign(out, s);
    }
    return out;
  };

  defineTemplate(tagName, tpl, {
    props: declaredProps,
    setup: setupFn,
    scopeAttr: scopeAttr || undefined,
  });

  return tagName;
}

/**
 * 同步注册一个类 Vue 单文件组件字符串（支持 `<template>` + `<script>` + `<style scoped>`）。
 */
export function defineSFC(tagNameOrSource: string, maybeSource?: string): string {
  const hasExplicitTag = maybeSource !== undefined;
  const source = hasExplicitTag ? maybeSource : tagNameOrSource;
  const fallbackTag = hasExplicitTag ? tagNameOrSource : '';
  const holder = document.createElement('template');
  holder.innerHTML = source;
  const { tpl, scriptText, styles } = extractSfcParts(holder.content);
  const opts = evalSfcScriptSync(scriptText);
  return registerParsedSfc(fallbackTag || opts.name || 'qi-sfc', tpl!, styles, opts);
}

/**
 * 扫描并同步注册容器内所有 `<template q-sfc="my-tag">`（由服务端 `<!--#component-->` 或页面内联生成）。
 */
export function scanDeclarativeSFCs(root: ParentNode = document): number {
  if (typeof document === 'undefined') return 0;
  const nodes = Array.from(root.querySelectorAll('template[q-sfc],template[奇-单文件]')) as HTMLTemplateElement[];
  let count = 0;
  for (const outer of nodes) {
    if (outer.getAttribute('data-qi-sfc-done') === '1') continue;
    outer.setAttribute('data-qi-sfc-done', '1');
    const explicitTag = (outer.getAttribute('q-sfc') || outer.getAttribute('奇-单文件') || '').trim();
    const { tpl, scriptText, styles } = extractSfcParts(outer.content);
    const opts = evalSfcScriptSync(scriptText);
    registerParsedSfc(explicitTag || opts.name || opts.名称 || 'qi-sfc', tpl!, styles, opts);
    if (outer.parentNode) outer.parentNode.removeChild(outer);
    count++;
  }
  return count;
}

/**
 * 客户端按需异步加载单个 `.html` 单文件组件（支持静态 ES `import` 与内存缓存），返回注册后的自定义标签名。
 */
export async function loadComponent(url: string, tagName?: string): Promise<string> {
  let req = sfcFetchCache.get(url);
  if (!req) {
    req = fetch(url, { credentials: 'same-origin' }).then((res) => {
      if (!res.ok) throw new Error('HTTP ' + res.status + ' loading component ' + url);
      return res.text();
    });
    sfcFetchCache.set(url, req);
    req.catch(() => { sfcFetchCache.delete(url); });
  }
  const source = await req;
  const holder = document.createElement('template');
  holder.innerHTML = source;
  const { tpl, scriptText, styles } = extractSfcParts(holder.content);
  const opts = await evalSfcScriptAsync(scriptText, url);
  const fallback = tagName || normalizeTagFromUrl(url);
  return registerParsedSfc(fallback, tpl!, styles, opts);
}

/** 并行加载多个单文件组件。 */
export function loadComponents(urls: string[]): Promise<string[]> {
  return Promise.all(urls.map((u) => loadComponent(u)));
}

export function clearComponentCache(url?: string): void {
  if (url) sfcFetchCache.delete(url);
  else sfcFetchCache.clear();
}
