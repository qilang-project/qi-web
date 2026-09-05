/**
 * RFC 6902 JSON Patch 的应用端（几十行，不引第三方）。
 *
 * 服务端 JSON差分.qi 产出 add / remove / replace / move / copy，这里全认；
 * test 也做（不匹配就抛），方便调试。路径是 RFC 6901 JSON Pointer。
 *
 * 就地修改传入的文档并返回它；只有路径为 "" 的整体替换会返回一个新值，
 * 所以调用方一律用返回值：`state = applyPatch(state, ops)`。
 */
export interface Operation {
  op: 'add' | 'remove' | 'replace' | 'move' | 'copy' | 'test';
  path: string;
  from?: string;
  value?: unknown;
}

type Container = Record<string, unknown> | unknown[];

/** "/a/b~1c/0" → ["a", "b/c", "0"]；"" → [] */
export function parsePointer(pointer: string): string[] {
  if (pointer === '') return [];
  return pointer.split('/').slice(1).map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
}

function isContainer(v: unknown): v is Container {
  return typeof v === 'object' && v !== null;
}

/** 走到倒数第二层，返回 [父容器, 最后一段]；中途断了返回 null */
function locate(doc: unknown, segs: string[]): [Container, string] | null {
  let cur: unknown = doc;
  for (let i = 0; i < segs.length - 1; i++) {
    if (!isContainer(cur)) return null;
    cur = Array.isArray(cur) ? cur[Number(segs[i])] : cur[segs[i]];
  }
  if (!isContainer(cur)) return null;
  return [cur, segs[segs.length - 1]];
}

function getAt(doc: unknown, pointer: string): unknown {
  let cur: unknown = doc;
  for (const s of parsePointer(pointer)) {
    if (!isContainer(cur)) return undefined;
    cur = Array.isArray(cur) ? cur[Number(s)] : cur[s];
  }
  return cur;
}

function clone<T>(v: T): T {
  return v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T);
}

function setAt(doc: unknown, pointer: string, value: unknown, insert: boolean): unknown {
  const segs = parsePointer(pointer);
  if (segs.length === 0) return value;
  const hit = locate(doc, segs);
  if (!hit) return doc;
  const [parent, key] = hit;
  if (Array.isArray(parent)) {
    const idx = key === '-' ? parent.length : Number(key);
    if (!(idx >= 0 && idx <= parent.length)) return doc;
    if (insert) parent.splice(idx, 0, value);
    else parent[idx] = value;
  } else {
    parent[key] = value;
  }
  return doc;
}

function removeAt(doc: unknown, pointer: string): unknown {
  const segs = parsePointer(pointer);
  if (segs.length === 0) return null;
  const hit = locate(doc, segs);
  if (!hit) return doc;
  const [parent, key] = hit;
  if (Array.isArray(parent)) {
    const idx = Number(key);
    if (idx >= 0 && idx < parent.length) parent.splice(idx, 1);
  } else {
    delete parent[key];
  }
  return doc;
}

function equal(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function applyOperation(doc: unknown, op: Operation): unknown {
  switch (op.op) {
    case 'add':
      return setAt(doc, op.path, clone(op.value), true);
    case 'replace':
      return setAt(doc, op.path, clone(op.value), false);
    case 'remove':
      return removeAt(doc, op.path);
    case 'move': {
      const v = getAt(doc, op.from ?? '');
      if (v === undefined) return doc;
      doc = removeAt(doc, op.from ?? '');
      return setAt(doc, op.path, v, true);
    }
    case 'copy': {
      const v = getAt(doc, op.from ?? '');
      if (v === undefined) return doc;
      return setAt(doc, op.path, clone(v), true);
    }
    case 'test':
      if (!equal(getAt(doc, op.path), op.value)) {
        throw new Error('json patch test failed at ' + op.path);
      }
      return doc;
    default:
      return doc;
  }
}

export function applyPatch(doc: unknown, ops: Operation[]): unknown {
  let out = doc;
  for (const op of ops || []) out = applyOperation(out, op);
  return out;
}
