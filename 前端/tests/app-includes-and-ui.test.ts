import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerBuiltinComponents } from '../src/app/builtins';
import { clearIncludeCache, mount } from '../src/app/directives';

describe('QiUI 组件化升级：<template q-define>、q-include 与现代内置 UI 组件', () => {
  afterEach(() => {
    clearIncludeCache();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('<template q-define> 支持纯 HTML 声明式组件、响应式 :prop、$emit 与插槽内父作用域 @click', () => {
    const host = document.createElement('div');
    host.innerHTML = [
      '<template q-define="x-metric-tile" q-props="label,value,note">',
      '  <div class="tile">',
      '    <span class="tile-lbl" q-text="label"></span>',
      '    <strong class="tile-val" q-text="value"></strong>',
      '    <small class="tile-note" q-show="!!note" q-text="note"></small>',
      '    <button type="button" class="tile-emit" @click="$emit(\'inspect\', label)">看详情</button>',
      '    <div class="tile-slot"><slot></slot></div>',
      '  </div>',
      '</template>',
      '<div q-scope="{ amount: 1200, clicks: 0, inspected: \'\' }">',
      '  <x-metric-tile label="净资产" :value="\'$\' + amount" @inspect="inspected = $event.detail">',
      '    <button type="button" class="slot-btn" @click="clicks++; amount += 50" q-text="\'点+\' + clicks"></button>',
      '  </x-metric-tile>',
      '  <span class="inspected" q-text="inspected"></span>',
      '</div>',
    ].join('');
    document.body.appendChild(host);

    const dispose = mount(host);
    expect(host.querySelector('.tile-lbl')!.textContent).toBe('净资产');
    expect(host.querySelector('.tile-val')!.textContent).toBe('$1200');
    expect((host.querySelector('.tile-note') as HTMLElement).style.display).toBe('none');

    // 插槽内按钮携带父作用域 @click 与 q-text，点击后同步驱动父状态与子组件 :value
    (host.querySelector('.slot-btn') as HTMLButtonElement).click();
    expect(host.querySelector('.slot-btn')!.textContent).toBe('点+1');
    expect(host.querySelector('.tile-val')!.textContent).toBe('$1250');

    // 组件内部 @click="$emit(...)" 正确向上派发到父作用域
    (host.querySelector('.tile-emit') as HTMLButtonElement).click();
    expect(host.querySelector('.inspected')!.textContent).toBe('净资产');

    dispose();
  });

  it('q-include 异步加载外部 HTML 片段并复用父作用域（支持缓存、动态切换与卸载清理）', async () => {
    registerBuiltinComponents();
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/views/a.html') {
        return new Response('<div class="frag-a"><span class="val" q-text="\'A:\' + n"></span><button class="inc" @click="n++">+</button></div>', { status: 200 });
      }
      if (url === '/views/b.html') {
        return new Response('<div class="frag-b" q-text="\'B:\' + n"></div>', { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const host = document.createElement('div');
    host.innerHTML = [
      '<div q-scope="{ n: 10, view: \'/views/a.html\', loaded: 0 }">',
      '  <div class="slot-host" :q-include="view" q-include-skeleton="card" @qi:include-loaded="loaded++"></div>',
      '  <button class="go-b" @click="view = \'/views/b.html\'">B</button>',
      '  <button class="go-a" @click="view = \'/views/a.html\'">A</button>',
      '  <span class="loaded-cnt" q-text="loaded"></span>',
      '</div>',
    ].join('');
    document.body.appendChild(host);

    const dispose = mount(host);
    // 加载中显示骨架占位
    expect(host.querySelector('.slot-host qi-skeleton')).not.toBeNull();
    await vi.waitFor(() => expect(host.querySelector('.frag-a .val')?.textContent).toBe('A:10'));
    expect(host.querySelector('.loaded-cnt')!.textContent).toBe('1');

    // 片段内部按钮直接修改父作用域状态
    (host.querySelector('.frag-a .inc') as HTMLButtonElement).click();
    expect(host.querySelector('.frag-a .val')!.textContent).toBe('A:11');

    // 切换到 B 片段
    (host.querySelector('.go-b') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelector('.frag-b')?.textContent).toBe('B:11'));

    // 切回 A 片段命中内存缓存，fetch 不会被重复调用
    (host.querySelector('.go-a') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.querySelector('.frag-a .val')?.textContent).toBe('A:11'));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    dispose();
  });

  it('内置 <qi-segmented> / <qi-kpi-group>+<qi-kpi> / <qi-popover> / <qi-drawer> / <qi-select> / <qi-empty> 正常工作', () => {
    registerBuiltinComponents();
    const host = document.createElement('div');
    host.innerHTML = [
      '<div q-scope="{ seg: \'today\', segs: [{ id: \'today\', label: \'今日\', badge: 3 }, { id: \'yest\', label: \'昨日\' }], drawer: false, sel: \'USD\', opts: [{ value: \'USD\', label: \'USD 美元\' }, { value: \'CNY\', label: \'CNY 人民币\' }], edited: 0 }">',
      '  <qi-segmented :value="seg" :items="segs" @change="seg = $event.detail"></qi-segmented>',
      '  <span class="seg-out" q-text="seg"></span>',
      '  <qi-kpi-group :cols="2">',
      '    <qi-kpi label="总市值" value="$55,745" sub="6 只标的" tone="up">',
      '      <button slot="action" type="button" class="kpi-act" @click="edited++">修改</button>',
      '    </qi-kpi>',
      '    <qi-kpi label="盈亏" value="-$3,957" tone="down"></qi-kpi>',
      '  </qi-kpi-group>',
      '  <span class="edited-out" q-text="edited"></span>',
      '  <qi-popover align="top-left">',
      '    <button slot="trigger" type="button" class="pop-trig">账号</button>',
      '    <button type="button" class="pop-item" @click="edited += 10">切换</button>',
      '  </qi-popover>',
      '  <qi-drawer :open="drawer" title="AI 助手" side="right" @close="drawer = false"><p class="dr-body">对话区</p></qi-drawer>',
      '  <button class="open-dr" @click="drawer = true">open</button>',
      '  <qi-select :value="sel" :options="opts" searchable @change="sel = $event.detail"></qi-select>',
      '  <span class="sel-out" q-text="sel"></span>',
      '  <qi-empty title="暂无账户" description="点击下方按钮添加"><button type="button" class="empty-cta" @click="edited += 100">新增</button></qi-empty>',
      '</div>',
    ].join('');
    document.body.appendChild(host);

    const dispose = mount(host);

    // 1. <qi-segmented>
    const segBtns = host.querySelectorAll('qi-segmented [role="tab"]');
    expect(segBtns.length).toBe(2);
    expect(host.querySelector('.qi-seg-badge')!.textContent).toBe('3');
    (segBtns[1] as HTMLButtonElement).click();
    expect(host.querySelector('.seg-out')!.textContent).toBe('yest');

    // 2. <qi-kpi-group> + <qi-kpi>（含 action 插槽绑定父作用域）
    expect(host.querySelectorAll('qi-kpi .qi-kpi-cell').length).toBe(2);
    expect(host.querySelector('qi-kpi .qi-kpi-val.is-up')!.textContent).toBe('$55,745');
    (host.querySelector('.kpi-act') as HTMLButtonElement).click();
    expect(host.querySelector('.edited-out')!.textContent).toBe('1');

    // 3. <qi-popover> 非受控打开、点击内部项、点外部关闭
    const popMenu = host.querySelector('qi-popover .qi-pop-menu') as HTMLElement;
    expect(popMenu.style.display).toBe('none');
    (host.querySelector('.pop-trig') as HTMLButtonElement).click();
    expect(popMenu.style.display).toBe('flex');
    (host.querySelector('.pop-item') as HTMLButtonElement).click();
    expect(host.querySelector('.edited-out')!.textContent).toBe('11');
    document.body.click();
    expect(popMenu.style.display).toBe('none');

    // 4. <qi-drawer> 打开与 Esc 关闭
    const drBackdrop = host.querySelector('qi-drawer .qi-drawer-backdrop') as HTMLElement;
    expect(drBackdrop.style.display).toBe('none');
    (host.querySelector('.open-dr') as HTMLButtonElement).click();
    expect(drBackdrop.style.display).toBe('flex');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(drBackdrop.style.display).toBe('none');

    // 5. <qi-select> 打开、搜索过滤与选中
    expect(host.querySelector('.qi-select-value')!.textContent?.trim()).toBe('USD 美元');
    (host.querySelector('.qi-select-trigger') as HTMLButtonElement).click();
    const search = host.querySelector('.qi-select-search') as HTMLInputElement;
    search.value = '人民币';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    const opts = host.querySelectorAll('.qi-select-opt');
    expect(opts.length).toBe(1);
    (opts[0] as HTMLButtonElement).click();
    expect(host.querySelector('.sel-out')!.textContent).toBe('CNY');

    // 6. <qi-empty>
    expect(host.querySelector('.qi-empty-title')!.textContent).toBe('暂无账户');
    (host.querySelector('.empty-cta') as HTMLButtonElement).click();
    expect(host.querySelector('.edited-out')!.textContent).toBe('111');

    dispose();
  });
});
