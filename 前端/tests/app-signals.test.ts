import { describe, it, expect, vi } from 'vitest';
import { batch, computed, createRoot, effect, onCleanup, signal, store, untrack } from '../src/app/signals';

describe('QiUI signals & store', () => {
  it('signal 读写、peek 与 update 正常工作', () => {
    const count = signal(1);
    expect(count()).toBe(1);
    expect(count.value).toBe(1);
    count(5);
    expect(count()).toBe(5);
    count.update((n) => n + 2);
    expect(count.peek()).toBe(7);
  });

  it('computed 懒计算并在依赖变化后失效重算', () => {
    const a = signal(2);
    const b = signal(3);
    const spy = vi.fn(() => a() * b());
    const product = computed(spy);

    expect(spy).toHaveBeenCalledTimes(0);
    expect(product()).toBe(6);
    expect(product()).toBe(6);
    expect(spy).toHaveBeenCalledTimes(1);

    a(4);
    expect(product()).toBe(12);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('batch 合并多次更新为一次 effect 执行，untrack 不建立依赖', () => {
    const first = signal('A');
    const last = signal('B');
    const hidden = signal(0);
    const runs: string[] = [];

    const stop = effect(() => {
      const h = untrack(() => hidden());
      runs.push(first() + '-' + last() + ':' + h);
    });
    expect(runs).toEqual(['A-B:0']);

    hidden(99);
    expect(runs).toEqual(['A-B:0']);

    batch(() => {
      first('X');
      last('Y');
    });
    expect(runs).toEqual(['A-B:0', 'X-Y:99']);
    stop();
  });

  it('createRoot 与 onCleanup 级联销毁子 effect', () => {
    const num = signal(1);
    const clean = vi.fn();
    let seen = 0;

    let disposeRoot = () => {};
    createRoot((dispose) => {
      disposeRoot = dispose;
      effect(() => {
        seen = num();
        onCleanup(clean);
      });
    });

    expect(seen).toBe(1);
    num(2);
    expect(seen).toBe(2);
    expect(clean).toHaveBeenCalledTimes(1);

    disposeRoot();
    expect(clean).toHaveBeenCalledTimes(2);
    num(3);
    expect(seen).toBe(2);
  });

  it('store 支持深度属性与数组变更追踪及 $patch 批量合并', () => {
    const state = store({
      user: { name: 'Alice', cash: 100 },
      items: ['NVDA', 'AAPL'],
    });
    const snapshots: string[] = [];
    const stop = effect(() => {
      snapshots.push(state.user.name + ':' + state.user.cash + ':' + state.items.join(','));
    });

    expect(snapshots).toEqual(['Alice:100:NVDA,AAPL']);

    state.items.push('TSM');
    expect(snapshots[snapshots.length - 1]).toBe('Alice:100:NVDA,AAPL,TSM');

    const beforeLen = snapshots.length;
    state.user.$patch({ name: 'Bob', cash: 250 });
    expect(snapshots.length).toBe(beforeLen + 1);
    expect(snapshots[snapshots.length - 1]).toBe('Bob:250:NVDA,AAPL,TSM');
    stop();
  });
});
