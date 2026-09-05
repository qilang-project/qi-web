/**
 * RFC 6902 应用端。服务端 JSON差分.qi 产出什么，这里就得吃得下什么 ——
 * 尤其是按 id 对齐时的 move、数组尾部 add 用「下标 == 长度」、以及键里带 / 和 ~。
 */
import { describe, expect, it } from 'vitest';
import { applyPatch, parsePointer } from '../src/json-patch';

describe('parsePointer', () => {
  it('空指针指整个文档', () => {
    expect(parsePointer('')).toEqual([]);
  });
  it('~1 和 ~0 按顺序解转义', () => {
    expect(parsePointer('/a~1b/c~0d/~01')).toEqual(['a/b', 'c~d', '~1']);
  });
  it('空键是一个单独的斜杠', () => {
    expect(parsePointer('/')).toEqual(['']);
  });
});

describe('applyPatch', () => {
  it('对象 add / replace / remove', () => {
    const doc = { a: 1, b: 'old', c: true };
    const out = applyPatch(doc, [
      { op: 'replace', path: '/b', value: 'new' },
      { op: 'remove', path: '/c' },
      { op: 'add', path: '/d', value: null },
    ]);
    expect(out).toEqual({ a: 1, b: 'new', d: null });
  });

  it('数组：下标 == 长度 即追加，"-" 也是追加，中间插入顺延', () => {
    expect(applyPatch([1, 2], [{ op: 'add', path: '/2', value: 3 }])).toEqual([1, 2, 3]);
    expect(applyPatch([1, 2], [{ op: 'add', path: '/-', value: 3 }])).toEqual([1, 2, 3]);
    expect(applyPatch([1, 2], [{ op: 'add', path: '/0', value: 0 }])).toEqual([0, 1, 2]);
  });

  it('数组倒序 remove（服务端尾减的产出）', () => {
    expect(applyPatch([1, 2, 3, 4], [
      { op: 'replace', path: '/1', value: 9 },
      { op: 'remove', path: '/3' },
      { op: 'remove', path: '/2' },
    ])).toEqual([1, 9]);
  });

  it('按 id 对齐的产出：remove → move → replace → add', () => {
    const doc = { items: [{ id: 1, t: 'a' }, { id: 2, t: 'b' }, { id: 3, t: 'c' }] };
    const out = applyPatch(doc, [
      { op: 'remove', path: '/items/1' },
      { op: 'move', from: '/items/1', path: '/items/0' },
      { op: 'replace', path: '/items/0/t', value: 'C' },
      { op: 'add', path: '/items/2', value: { id: 4, t: 'd' } },
    ]);
    expect(out).toEqual({ items: [{ id: 3, t: 'C' }, { id: 1, t: 'a' }, { id: 4, t: 'd' }] });
  });

  it('整体替换要用返回值', () => {
    expect(applyPatch({ a: 1 }, [{ op: 'replace', path: '', value: 7 }])).toBe(7);
  });

  it('move 跨层 / copy 是深拷贝', () => {
    const out = applyPatch({ a: [1, 2], b: { c: 'x' } }, [
      { op: 'move', from: '/b/c', path: '/d' },
      { op: 'copy', from: '/a', path: '/b/a2' },
    ]) as { a: number[]; b: { a2: number[] }; d: string };
    expect(out).toEqual({ a: [1, 2], b: { a2: [1, 2] }, d: 'x' });
    out.b.a2.push(3);
    expect(out.a).toEqual([1, 2]);
  });

  it('中文键与特殊键', () => {
    const out = applyPatch({ 城市: '北京', 'a/b': 1, 'c~d': 2 }, [
      { op: 'replace', path: '/城市', value: '上海' },
      { op: 'replace', path: '/a~1b', value: 10 },
      { op: 'replace', path: '/c~0d', value: 20 },
    ]);
    expect(out).toEqual({ 城市: '上海', 'a/b': 10, 'c~d': 20 });
  });

  it('路径不存在静默无效，test 不匹配抛错', () => {
    expect(applyPatch({ a: 1 }, [{ op: 'remove', path: '/x/y' }])).toEqual({ a: 1 });
    expect(() => applyPatch({ a: 1 }, [{ op: 'test', path: '/a', value: 2 }])).toThrow();
  });
});
