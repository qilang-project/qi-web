/**
 * qi-web LiveView 客户端运行时。
 *
 * 职责：WS 连接与重连、上行事件（声明式绑定 + qiSend）、下行帧（整区/增量/
 * 指令/拒绝）、morph 落地。状态全在服务端 —— 这里只是薄传输层，不做虚拟
 * DOM、不做客户端路由、不做响应式。
 */
import type { Command, Frame, LiveConfig, Payload } from './types';
import { attr, closestFrom, live, vals } from './dom';
import { buildKeyIndex, morphKids } from './morph';
import { injectStyle, qiConfirm } from './confirm';
import { bindDropdowns } from './dropdown';
import { qiStream } from './stream';
import { qiRich } from './rich';
import { TemplateState } from './template';
import { applyStreams } from './stream-ops';
import { parseOps, runOps } from './js-ops';
import { pushTo, urlPayload } from './patch-nav';
import { bindUploads } from './upload';
import { flushHooks, setHookSender } from './hooks';
import { setIndicatorDisabled, startLoading, stopLoading, type LoadingKind } from './indicator';

let cfg: LiveConfig = { ws: '', sub: null, hb: 0 };
let ws: WebSocket | null = null;
let hbTimer: number | null = null;
let delay = 500;
let pending: Element[] = [];
let denied = false;
let lastHtml = '';
// 结构化 diff 的客户端一半：存住模板计划，之后只收变化的槽位
const tpl = new TemplateState();

/** 身份字段自动并进每个事件载荷 —— 服务端据此认人，不信客户端另报的 id */
function ident(p?: Payload): Payload {
  const out: Payload = p ?? {};
  const sub = cfg.sub;
  if (sub) {
    for (const k of ['token', 'nick', 'memberId']) {
      if (sub[k] !== undefined) out[k] = sub[k];
    }
  }
  return out;
}

function mark(el: Element | null, kind: LoadingKind = 'event', eventName = ''): void {
  if (el && el.classList) { el.classList.add('qi-loading'); pending.push(el); }
  startLoading(el, kind, eventName);
}

function clearLoad(): void {
  for (const el of pending) { try { el.classList.remove('qi-loading'); } catch { /* 已移除 */ } }
  pending = [];
  stopLoading();
}

/**
 * 组件路由：往上找最近的 [data-target]，把组件 id 放进保留键 __target__。
 *
 * 实时组件 渲染时给子树套了一层 `<div data-target="组件id">`，所以组件内部的
 * 任何事件都自动归它管 —— 页面和组件用同名事件也不会串。
 * qiSend 这种没有元素的手动上行不带 target，归页面本身。
 */
function withTarget(payload: Payload, el: Element | null): Payload {
  const host = closestFrom(el, 'data-target');
  if (host) payload.__target__ = attr(host, 'data-target') || '';
  return payload;
}

function send(ev: string | null, payload: Payload, el: Element | null): void {
  if (ev && ws && ws.readyState === 1) {
    mark(el, 'event', ev);
    ws.send(JSON.stringify({ event: ev, payload: withTarget(ident(payload), el) }));
  }
}

function sendRaw(ev: string, payload: Payload): void {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify({ event: ev, payload: payload || {} }));
}

// ── 下行帧 ──
function runCmd(c: Command): void {
  if (!c || !c.type) return;
  if (c.type === 'navigate') { location.href = c.target!; }
  else if (c.type === 'title') { document.title = c.text!; }
  else if (c.type === 'scroll') {
    const el = document.querySelector(c.target!);
    if (el) { try { el.scrollIntoView({ behavior: 'smooth', block: 'end' }); } catch { el.scrollIntoView(); } }
  } else if (c.type === 'patch') {
    // 服务端主动改 URL（push_patch）：不重新加载，照常上报参数。
    // replace = 覆盖当前这条历史，给搜索框那种高频同步用
    sendRaw('__参数__', pushTo(c.target!, c.replace === 1));
  } else if (c.type === 'js') {
    runOps(c.ops || [], null);
  } else if (c.type === 'cookie') {
    // LiveView 的事件回不了 Set-Cookie（响应是握手时那一次发的），所以
    // 让浏览器自己写。**只能写非 HttpOnly 的**——会话令牌那种必须走普通
    // 路由的 Set-Cookie，别用这条。
    let s = encodeURIComponent(c.name || '') + '=' + encodeURIComponent(c.value || '');
    s += '; path=' + (c.path || '/');
    if (c.maxAge != null) s += '; max-age=' + c.maxAge;
    s += '; samesite=' + (c.sameSite || 'Lax');
    if (location.protocol === 'https:') s += '; secure';
    document.cookie = s;
  } else if (c.type === 'lang') {
    // 无刷新切换语言：同步 <html lang>、写入语言 Cookie、更新重连订阅载荷并派发 qi:lang 事件
    const lang = String(c.value || '').trim();
    if (lang) {
      document.documentElement.setAttribute('lang', lang);
      if (c.name) {
        let s = encodeURIComponent(c.name) + '=' + encodeURIComponent(lang);
        s += '; path=' + (c.path || '/');
        if (c.maxAge != null) s += '; max-age=' + c.maxAge;
        s += '; samesite=' + (c.sameSite || 'Lax');
        if (location.protocol === 'https:') s += '; secure';
        document.cookie = s;
      }
      if (cfg.sub && typeof cfg.sub === 'object') {
        cfg.sub.lang = lang;
      }
      try { window.dispatchEvent(new CustomEvent('qi:lang', { detail: { lang } })); } catch { /* 旧浏览器 */ }
    }
  } else if (c.type === 'event') {
    let d: unknown = null;
    try { d = JSON.parse(c.payloadText || 'null'); } catch { /* 载荷不是 JSON 就当 null */ }
    try { window.dispatchEvent(new CustomEvent('qi:' + c.name, { detail: d })); } catch { /* 旧浏览器 */ }
  }
}

function apply(m: Frame): void {
  // 准入被拒：显示原因并**停止重连** —— 会话失效重连也没用，一直退避看起来像卡死
  if (m.denied !== undefined) {
    denied = true;
    const root = live();
    if (root) root.innerHTML = '<p class="qi-denied">' + m.denied + '</p>';
    flushHooks(null);   // 整区被拒绝文案覆盖，挂着的 hook 全部走 destroyed
    try { window.dispatchEvent(new CustomEvent('qi:denied', { detail: m.denied })); } catch { /* 旧浏览器 */ }
    if (ws) { try { ws.close(); } catch { /* 已关 */ } }
    return;
  }
  // 流帧：按 data-key 往容器里加/删项，不经过 morph（容器有 data-ignore）。
  // 可能和内容帧同帧到达，所以不 return，继续往下走。
  if (m.streams !== undefined) applyStreams(m.streams);
  // 结构化槽位帧：合并变化的下标，用模板计划重渲 —— 走同一套 morph。
  // 拿不到计划（首帧还没到 / 服务端退回了字节 diff）时忽略，等下一帧全量。
  if (m.parts !== undefined) {
    const html = tpl.patch(m.parts);
    if (html === null) return;
    m = { html };
  }
  // 全量帧带计划：重置模板状态，之后的槽位帧才有的放矢
  if (m.plan !== undefined && m.slots !== undefined) {
    tpl.reset(m.plan, m.slots);
  }
  // 增量帧：用上一帧 + 前缀/后缀/中段拼回完整 HTML，再走同一套 morph
  if (m.patch !== undefined && lastHtml) {
    const pt = m.patch;
    const b = new TextEncoder().encode(lastHtml);
    const dec = new TextDecoder();
    m = { html: dec.decode(b.slice(0, pt.p)) + pt.r + (pt.s ? dec.decode(b.slice(b.length - pt.s)) : '') };
  }
  if (m.html !== undefined) {
    const root = live();
    lastHtml = m.html;
    buildKeyIndex();
    if (root) {
      const box = document.createElement('div');
      box.innerHTML = m.html;
      morphKids(root, box);
    }
    clearLoad();
  }
  // hook 生命周期对账：morph（html/patch/parts 帧）和流帧都会增删/改动节点。
  // 指令帧、空 ACK 不碰 DOM，不用对。
  if (m.html !== undefined || m.streams !== undefined) flushHooks(live());
  if (m.commands !== undefined && m.commands.forEach) m.commands.forEach(runCmd);
  // 收到**任何**一帧都算服务端答复过了 —— 触发事件的元素该退出 qi-loading。
  // 以前只有内容帧和指令帧清；流帧、空帧不清，按钮就一直灰着。
  clearLoad();
}

// ── 连接与重连（指数退避 0.5s → 8s 封顶）──
function connect(): void {
  const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
  ws = new WebSocket(proto + location.host + cfg.ws);
  ws.onopen = () => {
    delay = 500;
    document.body.classList.remove('qi-offline');
    try { window.dispatchEvent(new CustomEvent('qi:online')); } catch { /* 旧浏览器 */ }
    if (cfg.sub) sendRaw('__订阅__', cfg.sub);
    // 首屏是按真实 URL 直出的，但 WS 建的是一份全新状态 —— 报一次当前 URL。
    // 只有开了轻路由的页面才报：这一趟在服务端要走 事件处理 + 渲染（常含查库）
    if (cfg.nav) sendRaw('__参数__', urlPayload());
    if (hbTimer) clearInterval(hbTimer);
    if (cfg.sub && cfg.hb > 0) hbTimer = setInterval(() => sendRaw('__心跳__', {}), cfg.hb) as unknown as number;
  };
  ws.onmessage = (e) => {
    let m: Frame;
    try { m = JSON.parse(e.data); } catch { return; }
    apply(m);
  };
  ws.onclose = () => {
    if (hbTimer) clearInterval(hbTimer);
    if (denied) return;
    document.body.classList.add('qi-offline');
    try { window.dispatchEvent(new CustomEvent('qi:offline')); } catch { /* 旧浏览器 */ }
    setTimeout(connect, delay);
    delay = Math.min(delay * 2, 8000);
  };
}

// ── 声明式绑定（事件委托：morph 换掉节点后无需重绑）──
function bind(): void {
  // 轻路由：改地址栏 + 上报新 URL，不重建连接。
  // 元素上通常还写着 href（右键新开标签页 / 禁用 JS 时能用），所以要 preventDefault。
  document.addEventListener('click', (e) => {
    if (!cfg.nav) return;
    const el = closestFrom(e.target, 'data-patch');
    if (!el) return;
    const ev = e as MouseEvent;
    // 新标签页/新窗口这些浏览器原生手势不拦
    if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0) return;
    e.preventDefault();
    mark(el, 'patch', '__参数__');
    sendRaw('__参数__', pushTo(attr(el, 'data-patch') || ''));
  });

  // 前进 / 后退：地址栏已经由浏览器改好了，只补一次上报（不能再 pushState）
  window.addEventListener('popstate', () => {
    if (cfg.nav) {
      mark(null, 'patch', '__参数__');
      sendRaw('__参数__', urlPayload());
    }
  });

  // 客户端动作：不经服务端，点了当场跑（展开折叠、闪一下、聚焦）。
  // 与 data-click 互不干扰 —— 同一个元素两个都写就两件事都做。
  document.addEventListener('click', (e) => {
    const el = closestFrom(e.target, 'data-js-click');
    if (el) runOps(parseOps(attr(el, 'data-js-click')), el);
  });

  document.addEventListener('click', (e) => {
    const el = closestFrom(e.target, 'data-click');
    if (!el) return;
    const ev = attr(el, 'data-click');
    const cf = attr(el, 'data-confirm');
    if (cf) { qiConfirm(cf, () => send(ev, vals(el), el)); return; }
    send(ev, vals(el), el);
  });

  document.addEventListener('input', (e) => {
    const el = closestFrom(e.target, 'data-input') as HTMLInputElement | null;
    if (!el) return;
    const ev = attr(el, 'data-input');
    const p: Payload = vals(el);
    p.value = el.value;
    const ms = parseInt(attr(el, 'data-debounce') || '0', 10);
    if (ms > 0) {
      const holder = el as HTMLInputElement & { __qiT?: number };
      if (holder.__qiT) clearTimeout(holder.__qiT);
      holder.__qiT = setTimeout(() => send(ev, p, el), ms) as unknown as number;
    } else {
      send(ev, p, el);
    }
  });

  document.addEventListener('keyup', (e) => {
    const el = closestFrom(e.target, 'data-keyup') as HTMLInputElement | null;
    if (!el) return;
    const filter = attr(el, 'data-key-filter');
    if (filter && filter !== e.key) return;
    const p: Payload = vals(el);
    p.key = e.key;
    if (el.value !== undefined) p.value = el.value;
    send(attr(el, 'data-keyup'), p, el);
    if (el.hasAttribute('data-clear-on-key')) el.value = '';
  });

  // 表单级 change（对标 phx-change）：表单里任何一个字段变了，就把**整张表**
  // 送上去。校验要看全表（两次密码是否一致这种），一个字段一个字段送没法做。
  //
  // 默认防抖 200ms —— 不防抖的话每敲一个字符一个来回，输入框里连打字都会卡。
  const changeTimers = new WeakMap<Element, number>();
  const sendForm = (f: HTMLFormElement, ev: string, el: Element | null): void => {
    const d: Payload = vals(f);
    new FormData(f).forEach((v, k) => { d[k] = v; });
    send(ev, d, el);
  };
  document.addEventListener('input', (e) => {
    const f = closestFrom(e.target, 'data-change') as HTMLFormElement | null;
    if (!f) return;
    const ev = attr(f, 'data-change');
    if (!ev) return;
    const ms = parseInt(attr(f, 'data-debounce') || '200', 10);
    if (ms <= 0) { sendForm(f, ev, e.target as Element); return; }
    const old = changeTimers.get(f);
    if (old) clearTimeout(old);
    changeTimers.set(f, setTimeout(() => sendForm(f, ev, e.target as Element), ms) as unknown as number);
  });
  // 下拉、勾选框这些不发 input 只发 change，补一条（不防抖：这类是一次性动作）
  document.addEventListener('change', (e) => {
    const t = e.target as Element | null;
    if (!t || !t.matches || !t.matches('select,[type=checkbox],[type=radio]')) return;
    const f = closestFrom(t, 'data-change') as HTMLFormElement | null;
    if (!f) return;
    const ev = attr(f, 'data-change');
    if (ev) sendForm(f, ev, t);
  });

  // 上传：文件框 + 拖放。字节走 sendRaw（框架保留事件，不带身份/loading 标记）
  bindUploads(sendRaw);

  document.addEventListener('submit', (e) => {
    const f = closestFrom(e.target, 'data-submit') as HTMLFormElement | null;
    if (!f) return;
    e.preventDefault();
    const doSubmit = () => {
      const d: Payload = vals(f);
      new FormData(f).forEach((v, k) => { d[k] = v; });
      send(attr(f, 'data-submit'), d, f);
      if (cfg.sub) f.reset();
    };
    const cf = attr(f, 'data-confirm');
    if (cf) { qiConfirm(cf, doSubmit); return; }
    doSubmit();
  });
}

// ── 启动 ──
//
// 两种页面共用这一份 bundle：
//   实时页  —— 有 window.QI_LIVE（或后来有人调 qiLiveStart），连 WS、绑声明式事件
//   普通页  —— 登录页、设置页这种，只挂确认框和 .qdd 下拉，不连 WS
//
// 布局层可能已经发过一份运行时，实时页又通过 实时运行时构建() 再发一份，所以
// 两处都要防重：第二份脚本撞上 __qiuiLoaded 直接退出，qiLiveStart 也只认第一次。
// 配置脚本会先试着调 qiLiveStart（运行时先到的情况），没有就留给下面的自启。
let started = false;

function start(c: LiveConfig): void {
  if (started || !c || !c.ws) return;
  started = true;
  cfg = c;
  setIndicatorDisabled(c.indicator === 0);
  setHookSender((el) => (event, payload) => send(event, payload ?? {}, el));
  bind();
  connect();
  // 首屏是 GET 直出的，第一个 WS 帧到之前 hook 也该活着（连接慢时尤其明显）
  flushHooks(live());
}

function boot(): void {
  if (window.__qiuiLoaded) return;
  window.__qiuiLoaded = true;

  // 应用侧出口：拖拽/画布/快捷键这类自定义交互自己上行
  window.qiSend = (event: string, payload?: Payload) => send(event, payload || {}, null);
  window.qiConfirm = qiConfirm;
  window.qiStream = qiStream;
  window.qiRich = qiRich;
  window.qiLiveStart = start;

  injectStyle();
  bindDropdowns();
  if (window.QI_LIVE) start(window.QI_LIVE);
}

boot();
