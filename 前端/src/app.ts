/**
 * QiUI —— qi-web 官方双模前端微框架（统一 Signals + 协议内核，零 Node 构建、单二进制内嵌）。
 *
 * 暴露全局 window.Qi（别名 window.qi）：
 *   响应式内核 ：signal / computed / effect / batch / untrack / createRoot / onCleanup / store / toRaw
 *   模板组件轨 ：html / svg / each / unsafeHtml / render / component / mountComponent / onMount
 *   HTML指令轨 ：scope / mount（自动挂载 [q-scope]：q-text / q-html / q-show / q-if / q-for / q-model / :attr / @event / q-link / q-component）
 *   协议原生层 ：api / createApi / ApiError / live / liveSSE / ai (stream / workflow / rich / patch)
 *   偏好与版本 ：prefs（显示币种 / 涨跌配色）/ enableVersionCheck
 *   路由与 UI  ：createRouter / toast / confirm / createModal
 */
import {
  batch,
  computed,
  createRoot,
  effect,
  isSignal,
  onCleanup,
  signal,
  store,
  toRaw,
  untrack,
} from './app/signals';
import { each, html, isTemplate, render, svg, unsafeHtml } from './app/template';
import {
  component,
  define,
  defineTemplate,
  mountComponent,
  onMount,
  scanDeclarativeTemplates,
  scope,
} from './app/component';
import { registerBuiltinComponents } from './app/builtins';
import { clearIncludeCache, mount, preloadInclude } from './app/directives';
import {
  clearComponentCache,
  defineSFC,
  loadComponent,
  loadComponents,
  scanDeclarativeSFCs,
  scopeCss,
} from './app/sfc';
import { ai, api, ApiError, createApi, live, liveSSE } from './app/protocol';
import { createRouter } from './app/router';
import { compressImage, confirm, createModal, injectAppStyle, toast } from './app/ui';
import { initTheme, theme } from './app/theme';
import { prefs } from './app/prefs';
import { autoStartVersionCheck, enableVersionCheck } from './app/version-check';
import { autoStartLiveReload, enableLiveReload } from './app/live-reload';
import { autoHideBootSkeletonIfAllowed, initBootSkeleton, skeleton } from './app/skeleton';
import { qiRich } from './rich';

export const Qi = {
  version: '0.5.0',

  // 响应式内核
  signal,
  computed,
  effect,
  batch,
  untrack,
  createRoot,
  onCleanup,
  store,
  toRaw,
  isSignal,

  // 模板组件轨（无构建 Tagged Template + 标准 Web Components + 声明式模板组件 + 类 Vue 单文件组件）
  html,
  svg,
  each,
  unsafeHtml,
  isTemplate,
  render,
  component,
  define,
  defineTemplate,
  defineSFC,
  loadComponent,
  loadComponents,
  clearComponentCache,
  scanDeclarativeTemplates,
  scanDeclarativeSFCs,
  scopeCss,
  mountComponent,
  onMount,

  // HTML 声明式指令轨 & 片段加载
  scope,
  mount,
  preloadInclude,
  clearIncludeCache,

  // qi-web / qi-harness / qi-graph 协议原生层
  api,
  createApi,
  ApiError,
  live,
  liveSSE,
  ai,
  rich: qiRich,

  // 路由、主题与热重载
  createRouter,
  theme,
  prefs,
  enableLiveReload,
  enableVersionCheck,
  toast,
  confirm,
  createModal,
  compressImage,
  skeleton,
};

export type QiFramework = typeof Qi;

/** 中文全局入口 `window.奇`：完整保留英文成员并提供全部常用中文别名。 */
export const 奇 = Object.assign({}, Qi, {
  信号: signal,
  计算: computed,
  响应: effect,
  批处理: batch,
  不追踪: untrack,
  创建根: createRoot,
  清理: onCleanup,
  状态: store,
  取原值: toRaw,
  是信号: isSignal,
  模板: html,
  列表: each,
  原样HTML: unsafeHtml,
  渲染: render,
  组件: component,
  定义: define,
  定义模板: defineTemplate,
  定义单文件: defineSFC,
  加载组件: loadComponent,
  加载组件组: loadComponents,
  清空组件缓存: clearComponentCache,
  作用域: scope,
  挂载: mount,
  预加载片段: preloadInclude,
  清空片段缓存: clearIncludeCache,
  接口: api,
  创建接口: createApi,
  实时: live,
  实时SSE: liveSSE,
  智能: ai,
  路由: createRouter,
  主题: theme,
  偏好: prefs,
  提示: toast,
  确认: confirm,
  弹窗: createModal,
  骨架屏: skeleton,
});

export type QiCnFramework = typeof 奇;

declare global {
  interface Window {
    Qi?: QiFramework;
    qi?: QiFramework;
    奇?: QiCnFramework;
    __qiAppLoaded?: boolean;
  }
}

function boot(): void {
  if (typeof window === 'undefined' || window.__qiAppLoaded) return;
  window.__qiAppLoaded = true;
  window.Qi = Qi;
  window.qi = Qi;
  window.奇 = 奇;
  initTheme();
  injectAppStyle();
  initBootSkeleton();
  registerBuiltinComponents();
  autoStartLiveReload();
  autoStartVersionCheck();

  const autoMount = () => {
    scanDeclarativeSFCs(document);
    scanDeclarativeTemplates(document);
    if (document.documentElement.hasAttribute('data-qi-manual')) return;
    if (document.querySelector('[q-scope],[奇-作用域]')) {
      mount(document.body);
    } else {
      autoHideBootSkeletonIfAllowed();
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', autoMount);
  } else {
    queueMicrotask(autoMount);
  }
}

boot();

export default Qi;
