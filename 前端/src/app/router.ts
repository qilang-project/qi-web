/**
 * QiUI 轻量响应式路由器（支持 hash / history 模式、:param 动态参数、query 解析、前置守卫与 q-link）。
 */
import { signal, type ReadonlySignal } from './signals';

export interface RouteMatch {
  path: string;
  name: string;
  params: Record<string, string>;
  query: Record<string, string>;
  hash: string;
  meta: Record<string, unknown>;
}

export interface RouteRecord {
  path: string;
  name?: string;
  meta?: Record<string, unknown>;
}

export interface RouterOptions {
  mode?: 'hash' | 'history';
  routes?: RouteRecord[];
  beforeEach?: (to: RouteMatch, from: RouteMatch) => boolean | string | void;
}

export interface Router {
  readonly route: ReadonlySignal<RouteMatch>;
  push(to: string): void;
  replace(to: string): void;
  back(): void;
  isActive(path: string, exact?: boolean): boolean;
  destroy(): void;
}

function parseQuery(search: string): Record<string, string> {
  const out: Record<string, string> = {};
  const q = search.charAt(0) === '?' ? search.slice(1) : search;
  if (!q) return out;
  for (const part of q.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const k = decodeURIComponent(eq >= 0 ? part.slice(0, eq) : part);
    const v = decodeURIComponent(eq >= 0 ? part.slice(eq + 1) : '');
    out[k] = v;
  }
  return out;
}

function matchPath(pattern: string, path: string): Record<string, string> | null {
  if (pattern === '*' || pattern === path) return {};
  const pSegs = pattern.split('/').filter(Boolean);
  const aSegs = path.split('/').filter(Boolean);
  if (pSegs.length !== aSegs.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < pSegs.length; i++) {
    if (pSegs[i].charAt(0) === ':') {
      params[pSegs[i].slice(1)] = decodeURIComponent(aSegs[i]);
    } else if (pSegs[i] !== aSegs[i]) {
      return null;
    }
  }
  return params;
}

function readLocation(mode: 'hash' | 'history', routes: RouteRecord[]): RouteMatch {
  let raw = '/';
  let hash = '';
  if (mode === 'hash') {
    const h = location.hash || '#/';
    raw = h.charAt(0) === '#' ? h.slice(1) : h;
    if (!raw || raw.charAt(0) !== '/') raw = '/' + raw;
  } else {
    raw = location.pathname + location.search;
    hash = location.hash || '';
  }
  const qIdx = raw.indexOf('?');
  const path = qIdx >= 0 ? raw.slice(0, qIdx) : raw;
  const query = qIdx >= 0 ? parseQuery(raw.slice(qIdx + 1)) : {};

  for (const r of routes) {
    const params = matchPath(r.path, path);
    if (params !== null) {
      return { path, name: r.name || r.path, params, query, hash, meta: r.meta || {} };
    }
  }
  return { path, name: '', params: {}, query, hash, meta: {} };
}

let activeRouter: Router | null = null;
export function getActiveRouter(): Router | null {
  return activeRouter;
}

export function createRouter(opts: RouterOptions = {}): Router {
  const mode = opts.mode || 'hash';
  const routes = opts.routes || [];
  const current = signal<RouteMatch>(readLocation(mode, routes));

  const applyNav = (to: string, replace: boolean) => {
    const nextPath = to.charAt(0) === '/' ? to : '/' + to;
    const prev = current.peek();

    // 先算出目标 RouteMatch 用于 beforeEach 守卫
    const qIdx = nextPath.indexOf('?');
    const purePath = qIdx >= 0 ? nextPath.slice(0, qIdx) : nextPath;
    const query = qIdx >= 0 ? parseQuery(nextPath.slice(qIdx + 1)) : {};
    let candidate: RouteMatch = { path: purePath, name: '', params: {}, query, hash: '', meta: {} };
    for (const r of routes) {
      const params = matchPath(r.path, purePath);
      if (params !== null) {
        candidate = { path: purePath, name: r.name || r.path, params, query, hash: '', meta: r.meta || {} };
        break;
      }
    }

    if (opts.beforeEach) {
      const verdict = opts.beforeEach(candidate, prev);
      if (verdict === false) return;
      if (typeof verdict === 'string') {
        applyNav(verdict, true);
        return;
      }
    }

    try {
      if (mode === 'hash') {
        const targetHash = '#' + nextPath;
        if (replace) history.replaceState(null, '', targetHash);
        else location.hash = targetHash;
      } else {
        if (replace) history.replaceState(null, '', nextPath);
        else history.pushState(null, '', nextPath);
      }
    } catch { /* jsdom fallback */ }
    current(candidate);
  };

  const onUrlChange = () => {
    const next = readLocation(mode, routes);
    const prev = current.peek();
    if (opts.beforeEach) {
      const verdict = opts.beforeEach(next, prev);
      if (verdict === false) return;
      if (typeof verdict === 'string') {
        applyNav(verdict, true);
        return;
      }
    }
    current(next);
  };

  const evType = mode === 'hash' ? 'hashchange' : 'popstate';
  window.addEventListener(evType, onUrlChange);

  const router: Router = {
    route: current,
    push: (to: string) => applyNav(to, false),
    replace: (to: string) => applyNav(to, true),
    back: () => history.back(),
    isActive(path: string, exact = false): boolean {
      const cur = current().path;
      return exact ? cur === path : cur === path || cur.indexOf(path + '/') === 0;
    },
    destroy() {
      window.removeEventListener(evType, onUrlChange);
      if (activeRouter === router) activeRouter = null;
    },
  };

  activeRouter = router;
  return router;
}
