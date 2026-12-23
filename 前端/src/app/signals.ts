/**
 * QiUI 细粒度响应式内核：signal / computed / effect / batch / untrack / store / createRoot。
 *
 * 零虚拟 DOM、同步无毛刺批处理、自动依赖追踪与作用域清理。
 */

export type CleanupFn = () => void;
export type Disposer = () => void;

export interface Signal<T> {
  (): T;
  (next: T): T;
  value: T;
  peek(): T;
  update(fn: (prev: T) => T): T;
  readonly __qiSignal: true;
}

export interface ReadonlySignal<T> {
  (): T;
  readonly value: T;
  peek(): T;
  readonly __qiSignal: true;
}

interface Computation {
  execute(): void;
  deps: Set<Set<Computation>>;
  cleanups: CleanupFn[];
  children: Set<Computation>;
  parent: Computation | null;
  disposed: boolean;
}

let activeComp: Computation | null = null;
let batchDepth = 0;
const pendingQueue = new Set<Computation>();

function cleanupComp(comp: Computation): void {
  for (const child of Array.from(comp.children)) {
    disposeComp(child);
  }
  comp.children.clear();
  for (let i = comp.cleanups.length - 1; i >= 0; i--) {
    try { comp.cleanups[i](); } catch (err) { console.error('[QiUI] cleanup error', err); }
  }
  comp.cleanups = [];
  for (const dep of comp.deps) {
    dep.delete(comp);
  }
  comp.deps.clear();
}

function disposeComp(comp: Computation): void {
  if (comp.disposed) return;
  comp.disposed = true;
  pendingQueue.delete(comp);
  if (comp.parent) {
    comp.parent.children.delete(comp);
    comp.parent = null;
  }
  cleanupComp(comp);
}

function track(subs: Set<Computation>): void {
  if (!activeComp || activeComp.disposed) return;
  subs.add(activeComp);
  activeComp.deps.add(subs);
}

function trigger(subs: Set<Computation>): void {
  if (subs.size === 0) return;
  const list = Array.from(subs);
  if (batchDepth > 0) {
    for (const c of list) {
      if (!c.disposed) pendingQueue.add(c);
    }
    return;
  }
  batch(() => {
    for (const c of list) {
      if (!c.disposed) pendingQueue.add(c);
    }
  });
}

function flushPending(): void {
  let guard = 0;
  while (pendingQueue.size > 0) {
    guard++;
    if (guard > 200) {
      pendingQueue.clear();
      console.error('[QiUI] reactive update cycle exceeded 200 iterations');
      break;
    }
    const snapshot = Array.from(pendingQueue);
    pendingQueue.clear();
    for (const comp of snapshot) {
      if (!comp.disposed) comp.execute();
    }
  }
}

export function batch<T>(fn: () => T): T {
  batchDepth++;
  try {
    return fn();
  } finally {
    batchDepth--;
    if (batchDepth === 0) flushPending();
  }
}

export function untrack<T>(fn: () => T): T {
  const prev = activeComp;
  activeComp = null;
  try {
    return fn();
  } finally {
    activeComp = prev;
  }
}

export function onCleanup(fn: CleanupFn): void {
  if (activeComp && !activeComp.disposed) {
    activeComp.cleanups.push(fn);
  }
}

export function createRoot<T>(fn: (dispose: Disposer) => T): T {
  // createRoot 创建独立生命周期的根作用域（不挂到外层 effect 上，由调用方通过 dispose 显式销毁）
  const root: Computation = {
    execute() {},
    deps: new Set(),
    cleanups: [],
    children: new Set(),
    parent: null,
    disposed: false,
  };
  const prev = activeComp;
  activeComp = root;
  const dispose = () => disposeComp(root);
  try {
    return fn(dispose);
  } finally {
    activeComp = prev;
  }
}

export function isSignal(v: unknown): v is ReadonlySignal<unknown> {
  return typeof v === 'function' && (v as { __qiSignal?: boolean }).__qiSignal === true;
}

export function signal<T>(initial: T): Signal<T> {
  let current = initial;
  const subs = new Set<Computation>();

  const read = (): T => {
    track(subs);
    return current;
  };

  const write = (next: T): T => {
    if (!Object.is(current, next)) {
      current = next;
      trigger(subs);
    }
    return current;
  };

  function accessor(): T;
  function accessor(next: T): T;
  function accessor(next?: T): T {
    if (arguments.length === 0) return read();
    return write(next as T);
  }

  Object.defineProperty(accessor, 'value', {
    get: read,
    set: write,
    enumerable: true,
  });
  Object.defineProperty(accessor, 'peek', {
    value: () => current,
  });
  Object.defineProperty(accessor, 'update', {
    value: (fn: (prev: T) => T) => write(fn(current)),
  });
  Object.defineProperty(accessor, '__qiSignal', {
    value: true,
  });

  return accessor as Signal<T>;
}

export function effect(fn: () => void | CleanupFn): Disposer {
  const comp: Computation = {
    execute() {
      if (comp.disposed) return;
      cleanupComp(comp);
      const prev = activeComp;
      activeComp = comp;
      try {
        const ret = fn();
        if (typeof ret === 'function') comp.cleanups.push(ret);
      } finally {
        activeComp = prev;
      }
    },
    deps: new Set(),
    cleanups: [],
    children: new Set(),
    parent: activeComp,
    disposed: false,
  };
  if (activeComp) activeComp.children.add(comp);
  comp.execute();
  return () => disposeComp(comp);
}

export function computed<T>(fn: () => T): ReadonlySignal<T> {
  let cached: T = undefined as unknown as T;
  let dirty = true;
  const subs = new Set<Computation>();

  const comp: Computation = {
    execute() {
      if (!dirty) {
        dirty = true;
        trigger(subs);
      }
    },
    deps: new Set(),
    cleanups: [],
    children: new Set(),
    parent: activeComp,
    disposed: false,
  };
  if (activeComp) activeComp.children.add(comp);

  const evaluate = (): T => {
    if (dirty && !comp.disposed) {
      cleanupComp(comp);
      const prev = activeComp;
      activeComp = comp;
      try {
        cached = fn();
        dirty = false;
      } finally {
        activeComp = prev;
      }
    }
    return cached;
  };

  function accessor(): T {
    track(subs);
    return evaluate();
  }

  Object.defineProperty(accessor, 'value', {
    get: accessor,
    enumerable: true,
  });
  Object.defineProperty(accessor, 'peek', {
    value: () => untrack(evaluate),
  });
  Object.defineProperty(accessor, '__qiSignal', {
    value: true,
  });

  return accessor as ReadonlySignal<T>;
}

// ── 深度响应式 Store（Proxy）──

const RAW_KEY = Symbol('qi.raw');
const ITERATE_KEY = Symbol('qi.iterate');

type SubMap = Map<PropertyKey, Set<Computation>>;
const targetSubs = new WeakMap<object, SubMap>();
const proxyCache = new WeakMap<object, object>();

function getSubSet(target: object, key: PropertyKey): Set<Computation> {
  let map = targetSubs.get(target);
  if (!map) {
    map = new Map();
    targetSubs.set(target, map);
  }
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  return set;
}

function trackKey(target: object, key: PropertyKey): void {
  if (!activeComp || activeComp.disposed) return;
  track(getSubSet(target, key));
}

function triggerKey(target: object, key: PropertyKey): void {
  const map = targetSubs.get(target);
  if (!map) return;
  const set = map.get(key);
  if (set) trigger(set);
}

function isPlainTrackable(v: unknown): v is object {
  if (typeof v !== 'object' || v === null) return false;
  if (v instanceof Date || v instanceof RegExp || v instanceof Map || v instanceof Set) return false;
  if (typeof Node !== 'undefined' && v instanceof Node) return false;
  return true;
}

export function toRaw<T>(v: T): T {
  if (typeof v === 'object' && v !== null && RAW_KEY in (v as Record<PropertyKey, unknown>)) {
    return (v as Record<PropertyKey, unknown>)[RAW_KEY] as T;
  }
  return v;
}

function wrapProxy<T extends object>(target: T): T {
  const raw = toRaw(target);
  const existing = proxyCache.get(raw);
  if (existing) return existing as T;

  const proxy = new Proxy(raw, {
    get(obj, prop, receiver) {
      if (prop === RAW_KEY) return obj;
      if (prop === '$raw') return () => obj;
      if (prop === '$patch') {
        return (partial: Record<string, unknown>) => {
          batch(() => {
            for (const k of Object.keys(partial || {})) {
              (proxy as Record<string, unknown>)[k] = partial[k];
            }
          });
        };
      }
      if (typeof prop === 'symbol') {
        if (prop === Symbol.iterator) trackKey(obj, ITERATE_KEY);
        return Reflect.get(obj, prop, receiver);
      }
      trackKey(obj, prop);
      if (Array.isArray(obj) && prop === 'length') {
        trackKey(obj, ITERATE_KEY);
      }
      const val = Reflect.get(obj, prop, receiver);
      if (typeof val === 'function') {
        // 数组变更方法（push/pop/splice/sort/reverse/shift/unshift）统一触发 ITERATE_KEY
        if (Array.isArray(obj) && (
          prop === 'push' || prop === 'pop' || prop === 'shift' ||
          prop === 'unshift' || prop === 'splice' || prop === 'sort' || prop === 'reverse'
        )) {
          return function (this: unknown, ...args: unknown[]) {
            let res: unknown;
            batch(() => {
              res = (val as (...a: unknown[]) => unknown).apply(obj, args);
              triggerKey(obj, 'length');
              triggerKey(obj, ITERATE_KEY);
            });
            return res;
          };
        }
        return val;
      }
      return isPlainTrackable(val) ? wrapProxy(val) : val;
    },
    set(obj, prop, value, receiver) {
      const hadKey = Object.prototype.hasOwnProperty.call(obj, prop);
      const oldVal = (obj as Record<PropertyKey, unknown>)[prop];
      const rawVal = toRaw(value);
      const ok = Reflect.set(obj, prop, rawVal, receiver);
      if (!hadKey || !Object.is(oldVal, rawVal) || Array.isArray(obj)) {
        batch(() => {
          triggerKey(obj, prop);
          if (!hadKey || Array.isArray(obj)) {
            triggerKey(obj, ITERATE_KEY);
            if (Array.isArray(obj)) triggerKey(obj, 'length');
          }
        });
      }
      return ok;
    },
    deleteProperty(obj, prop) {
      const hadKey = Object.prototype.hasOwnProperty.call(obj, prop);
      const ok = Reflect.deleteProperty(obj, prop);
      if (hadKey && ok) {
        batch(() => {
          triggerKey(obj, prop);
          triggerKey(obj, ITERATE_KEY);
        });
      }
      return ok;
    },
    ownKeys(obj) {
      trackKey(obj, ITERATE_KEY);
      return Reflect.ownKeys(obj);
    },
  });

  proxyCache.set(raw, proxy);
  return proxy;
}

export type ReactiveStore<T extends object> = T & {
  $patch(partial: Partial<T>): void;
  $raw(): T;
};

export function store<T extends object>(initial: T): ReactiveStore<T> {
  return wrapProxy(initial) as ReactiveStore<T>;
}
