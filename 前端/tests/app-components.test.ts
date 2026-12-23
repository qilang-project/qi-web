import { describe, it, expect, vi } from 'vitest';
import { define } from '../src/app/component';
import { registerBuiltinComponents } from '../src/app/builtins';
import { html } from '../src/app/template';
import { mount } from '../src/app/directives';

describe('QiUI Web Components (Qi.define) & built-in components', () => {
  it('Qi.define 注册 Light DOM 自定义组件，支持响应式 :prop、具名插槽、@event 与自动销毁', () => {
    const cleaned = vi.fn();
    define<{ label?: string; value?: number }>('x-kpi-box', (props, { emit, onCleanup }) => {
      onCleanup(cleaned);
      return html`
        <div class="kpi-inner">
          <span class="kpi-lbl">${() => props.label || ''}</span>
          <strong class="kpi-val">${() => props.value ?? 0}</strong>
          <button class="kpi-btn" @click=${() => emit('ping', props.value)}>ping</button>
          <div class="kpi-foot"><slot name="footer"></slot></div>
        </div>
      `;
    });

    const host = document.createElement('div');
    host.innerHTML = [
      '<div q-scope="{ total: 100, pinged: 0 }">',
      '  <x-kpi-box class="bg-slate-900 p-4 rounded-xl" label="总资产" :value="total" @ping="pinged = $event.detail">',
      '    <em slot="footer" class="text-emerald-400" q-text="\'尾注:\' + total"></em>',
      '  </x-kpi-box>',
      '  <button class="bump" @click="total = 250">bump</button>',
      '  <span class="ping-out" q-text="pinged"></span>',
      '</div>',
    ].join('');
    document.body.appendChild(host);

    const dispose = mount(host);
    const el = host.querySelector('x-kpi-box')!;
    // Light DOM：Tailwind 类直接保留在宿主与插槽元素上，无 Shadow Root 隔离
    expect(el.shadowRoot).toBeNull();
    expect(el.classList.contains('bg-slate-900')).toBe(true);
    expect(host.querySelector('.kpi-lbl')!.textContent).toBe('总资产');
    expect(host.querySelector('.kpi-val')!.textContent).toBe('100');
    expect(host.querySelector('.kpi-foot em')!.textContent).toBe('尾注:100');

    // 父作用域状态变化 -> 子组件 :prop 与插槽内容同步响应式更新
    (host.querySelector('.bump') as HTMLButtonElement).click();
    expect(host.querySelector('.kpi-val')!.textContent).toBe('250');
    expect(host.querySelector('.kpi-foot em')!.textContent).toBe('尾注:250');

    // 自定义事件向上冒泡回父作用域
    (host.querySelector('.kpi-btn') as HTMLButtonElement).click();
    expect(host.querySelector('.ping-out')!.textContent).toBe('250');

    // DOM 移除自动触发组件 onCleanup
    document.body.removeChild(host);
    expect(cleaned).toHaveBeenCalledTimes(1);
    dispose();
  });

  it('内置 <qi-card> / <qi-badge> / <qi-modal> / <qi-tabs> 协同工作', () => {
    registerBuiltinComponents();
    const host = document.createElement('div');
    host.innerHTML = [
      '<div q-scope="{ open: false, tab: \'a\', tabs: [{ id: \'a\', label: \'概览\' }, { id: \'b\', label: \'研报\' }] }">',
      '  <qi-card title="持仓卡片"><qi-badge variant="ok">健康</qi-badge><span slot="footer">页脚</span></qi-card>',
      '  <qi-tabs :value="tab" :items="tabs" @change="tab = $event.detail"></qi-tabs>',
      '  <span class="cur-tab" q-text="tab"></span>',
      '  <button class="open-m" @click="open = true">open</button>',
      '  <qi-modal :open="open" title="风控弹窗" @close="open = false"><p class="m-body">确认调仓</p></qi-modal>',
      '</div>',
    ].join('');
    document.body.appendChild(host);

    const dispose = mount(host);
    expect(host.querySelector('qi-card h3')!.textContent).toBe('持仓卡片');
    expect(host.querySelector('qi-badge .qi-badge.ok')!.textContent).toBe('健康');
    expect(host.querySelector('qi-card footer')!.textContent).toBe('页脚');

    const tabBtns = host.querySelectorAll('qi-tabs [role="tab"]');
    expect(tabBtns.length).toBe(2);
    (tabBtns[1] as HTMLButtonElement).click();
    expect(host.querySelector('.cur-tab')!.textContent).toBe('b');

    const backdrop = host.querySelector('qi-modal .qi-modal-backdrop') as HTMLElement;
    expect(backdrop.style.display).toBe('none');
    (host.querySelector('.open-m') as HTMLButtonElement).click();
    expect(backdrop.style.display).toBe('flex');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(backdrop.style.display).toBe('none');

    document.body.removeChild(host);
    dispose();
  });
});
