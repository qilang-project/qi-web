import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { registerBuiltinComponents } from '../src/app/builtins';
import { mount } from '../src/app/directives';
import { initBootSkeleton, skeleton } from '../src/app/skeleton';

describe('QiUI 骨架屏（Qi.skeleton / <qi-skeleton> / q-skeleton）', () => {
  beforeEach(() => {
    registerBuiltinComponents();
    skeleton.hide(true);
    document.documentElement.removeAttribute('data-qi-skeleton');
    document.documentElement.removeAttribute('data-qi-skeleton-manual');
    document.documentElement.removeAttribute('data-qi-skeleton-timeout');
    document.body.innerHTML = '';
  });

  afterEach(() => {
    skeleton.hide(true);
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  it('Qi.skeleton.show / hide 管理首屏骨架层生命周期与预设', () => {
    expect(skeleton.visible()).toBe(false);
    expect(skeleton.presets).toContain('dashboard');

    skeleton.show('dashboard');
    expect(skeleton.visible()).toBe(true);
    const boot = document.getElementById('qi-boot-skeleton');
    expect(boot).not.toBeNull();
    expect(boot!.querySelector('.qi-bsk-dash')).not.toBeNull();
    expect(boot!.getAttribute('aria-busy')).toBe('true');

    // 支持自定义 HTML
    skeleton.show('<div class="custom-boot">loading</div>');
    expect(document.querySelector('#qi-boot-skeleton .custom-boot')!.textContent).toBe('loading');

    vi.useFakeTimers();
    skeleton.hide();
    expect(skeleton.visible()).toBe(false);
    expect(document.getElementById('qi-boot-skeleton')!.classList.contains('is-leaving')).toBe(true);
    vi.advanceTimersByTime(250);
    expect(document.getElementById('qi-boot-skeleton')).toBeNull();
  });

  it('data-qi-skeleton 在 mount() 后自动隐藏；data-qi-skeleton-manual 保留直到手动 hide()', () => {
    document.documentElement.setAttribute('data-qi-skeleton', 'list');
    initBootSkeleton();
    expect(skeleton.visible()).toBe(true);
    expect(document.querySelector('#qi-boot-skeleton .qi-bsk-list-row')).not.toBeNull();

    const host = document.createElement('div');
    host.innerHTML = '<div q-scope="{ ok: true }" q-cloak><span q-text="ok"></span></div>';
    document.body.appendChild(host);
    const dispose1 = mount(host);
    expect(skeleton.visible()).toBe(false);
    dispose1();

    // 手动模式：mount 后不自动隐藏，需业务数据就绪后显式调用 Qi.skeleton.hide()
    skeleton.hide(true);
    document.documentElement.setAttribute('data-qi-skeleton', 'dashboard');
    document.documentElement.setAttribute('data-qi-skeleton-manual', '');
    initBootSkeleton();
    expect(skeleton.visible()).toBe(true);

    const host2 = document.createElement('div');
    host2.innerHTML = '<div q-scope="{ ready: false }"><span q-text="ready"></span></div>';
    document.body.appendChild(host2);
    const dispose2 = mount(host2);
    expect(skeleton.visible()).toBe(true);

    skeleton.hide(true);
    expect(skeleton.visible()).toBe(false);
    expect(document.getElementById('qi-boot-skeleton')).toBeNull();
    dispose2();
  });

  it('<qi-skeleton> 支持独立占位变体与 :loading 包裹模式平滑切换', () => {
    const host = document.createElement('div');
    host.innerHTML = [
      '<div q-scope="{ busy: true, title: \'持仓总览\' }">',
      '  <qi-skeleton class="standalone-text" variant="text" lines="3"></qi-skeleton>',
      '  <qi-skeleton class="standalone-table" variant="table" rows="3" cols="4"></qi-skeleton>',
      '  <qi-skeleton class="standalone-kpi" variant="kpi" count="3"></qi-skeleton>',
      '  <qi-skeleton class="standalone-static" variant="rect" width="120px" height="24px" animated="false"></qi-skeleton>',
      '  <qi-skeleton class="wrapped" :loading="busy" variant="card" lines="2">',
      '    <h2 class="real-title" q-text="title"></h2>',
      '  </qi-skeleton>',
      '  <button class="done-btn" @click="busy = false">done</button>',
      '</div>',
    ].join('');
    document.body.appendChild(host);

    const dispose = mount(host);

    // 独立占位模式
    expect(host.querySelectorAll('.standalone-text .qi-skel').length).toBe(3);
    // table: 1 header row + 3 body rows = 4 rows * 4 cols = 16 cells
    expect(host.querySelectorAll('.standalone-table .qi-skel-tr').length).toBe(4);
    expect(host.querySelectorAll('.standalone-table .qi-skel').length).toBe(16);
    expect(host.querySelectorAll('.standalone-kpi .qi-skel-card').length).toBe(3);
    expect(host.querySelector('.standalone-static .qi-skel.is-static')).not.toBeNull();

    // 包裹模式：busy=true 显示骨架、隐藏真实槽位但保留响应式绑定
    const wrapped = host.querySelector('.wrapped')!;
    expect(wrapped.querySelector('.qi-skel-view .qi-skel-card')).not.toBeNull();
    expect((wrapped.querySelector('.qi-skel-slot') as HTMLElement).style.display).toBe('none');
    expect(wrapped.querySelector('.real-title')!.textContent).toBe('持仓总览');

    // busy=false 后撤掉骨架、展现真实内容
    (host.querySelector('.done-btn') as HTMLButtonElement).click();
    expect(wrapped.querySelector('.qi-skel-view')).toBeNull();
    expect((wrapped.querySelector('.qi-skel-slot') as HTMLElement).style.display).toBe('');
    expect(wrapped.querySelector('.real-title')!.textContent).toBe('持仓总览');

    dispose();
  });

  it('q-skeleton 指令原地切换 .qi-is-skeleton 与 aria-busy', () => {
    const host = document.createElement('div');
    host.innerHTML = [
      '<div q-scope="{ loading: true, num: \'$12,345\' }">',
      '  <span class="kpi" q-skeleton="loading" q-text="num"></span>',
      '  <button class="toggle" @click="loading = !loading">toggle</button>',
      '</div>',
    ].join('');
    document.body.appendChild(host);

    const dispose = mount(host);
    const kpi = host.querySelector('.kpi')!;
    expect(kpi.classList.contains('qi-is-skeleton')).toBe(true);
    expect(kpi.getAttribute('aria-busy')).toBe('true');

    (host.querySelector('.toggle') as HTMLButtonElement).click();
    expect(kpi.classList.contains('qi-is-skeleton')).toBe(false);
    expect(kpi.hasAttribute('aria-busy')).toBe(false);
    expect(kpi.textContent).toBe('$12,345');

    dispose();
  });
});
