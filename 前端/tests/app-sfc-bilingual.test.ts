import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '../src/app/directives';
import { clearComponentCache, defineSFC, loadComponent, scopeCss } from '../src/app/sfc';
import { Qi, 奇 } from '../src/app';

describe('QiUI 0.5.0：{{ expr }} 插值、类 Vue 单文件组件（SFC）<style scoped> 与中英双语指令', () => {
  afterEach(() => {
    clearComponentCache();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
    for (const st of Array.from(document.head.querySelectorAll('style[data-qi-sfc-style]'))) {
      st.remove();
    }
  });

  it('{{ expr }} 文本插值（自动转义防 XSS、Signal 自动解包、q-pre 跳过、插槽内生效）', () => {
    const host = document.createElement('div');
    host.innerHTML = [
      '<div q-scope="{ name: \'Leo\', count: 3, raw: \'<b>xss</b>\' }">',
      '  <p class="greet">你好，{{ name }}，共 {{ count * 2 }} 项</p>',
      '  <p class="safe">{{ raw }}</p>',
      '  <p class="literal" q-pre>{{ name }}</p>',
      '  <button class="bump" @click="count++">+</button>',
      '</div>',
    ].join('');
    document.body.appendChild(host);

    const dispose = mount(host);
    expect(host.querySelector('.greet')!.textContent).toBe('你好，Leo，共 6 项');
    expect(host.querySelector('.safe')!.textContent).toBe('<b>xss</b>');
    expect(host.querySelector('.safe b')).toBeNull();
    expect(host.querySelector('.literal')!.textContent).toBe('{{ name }}');

    (host.querySelector('.bump') as HTMLButtonElement).click();
    expect(host.querySelector('.greet')!.textContent).toBe('你好，Leo，共 8 项');
    dispose();
  });

  it('scopeCss 正确处理普通选择器、伪类/伪元素、暗色祖先 [data-theme]、:host、:deep、@media 与 @keyframes', () => {
    const out = scopeCss(
      [
        '.card { padding: 12px; }',
        '.card:hover, .btn::before { opacity: 0.9; }',
        '[data-theme="dark"] .card { background: #111; }',
        ':host { display: block; }',
        '.wrap :deep(.child) { color: red; }',
        '@media (max-width: 768px) { .card { padding: 8px; } }',
        '@keyframes pulse { 0% { opacity: 0; } 100% { opacity: 1; } }',
      ].join('\n'),
      'data-q-12345678',
      'zt-card',
    );
    expect(out).toContain('.card[data-q-12345678]{');
    expect(out).toContain('.card[data-q-12345678]:hover, .btn[data-q-12345678]::before{');
    expect(out).toContain('[data-theme="dark"] .card[data-q-12345678]{');
    expect(out).toContain('zt-card{');
    expect(out).toContain('.wrap[data-q-12345678] .child{');
    expect(out).toContain('@media (max-width: 768px){ .card[data-q-12345678]{');
    expect(out).toContain('@keyframes pulse{ 0% { opacity: 0; } 100% { opacity: 1; } }');
  });

  it('Vue 风格英文 SFC（<template q-sfc> + <script> + <style scoped>）含响应式 props、内部状态与插槽隔离', () => {
    const host = document.createElement('div');
    host.innerHTML = [
      '<template q-sfc="x-vue-counter">',
      '  <template>',
      '    <div class="box">',
      '      <span class="title">{{ title }}: {{ count }}</span>',
      '      <button type="button" class="inc" @click="inc">+1</button>',
      '      <div class="slot-wrap"><slot></slot></div>',
      '    </div>',
      '  </template>',
      '  <script>',
      '    export default {',
      '      props: ["title", "start"],',
      '      setup(props, { emit }) {',
      '        return {',
      '          count: Number(props.start || 0),',
      '          inc() { this.count++; emit("bumped", this.count); },',
      '        };',
      '      },',
      '    };',
      '  </script>',
      '  <style scoped>',
      '    .box { padding: 14px; }',
      '  </style>',
      '</template>',
      '<div q-scope="{ label: \'组合\', last: 0, note: \'实盘\' }">',
      '  <x-vue-counter :title="label" start="5" @bumped="last = $event.detail">',
      '    <em class="user-slotted">状态：{{ note }}</em>',
      '  </x-vue-counter>',
      '  <span class="last">{{ last }}</span>',
      '</div>',
    ].join('\n');
    document.body.appendChild(host);

    const dispose = mount(host);
    expect(host.querySelector('.title')!.textContent).toBe('组合: 5');
    expect(host.querySelector('.user-slotted')!.textContent).toBe('状态：实盘');

    // <style scoped> 已注入，且作用域属性仅打在组件自身元素，不污染用户插槽节点
    const styleEl = document.head.querySelector('style[data-qi-sfc-style="x-vue-counter"]');
    expect(styleEl).not.toBeNull();
    const scopeAttr = styleEl!.getAttribute('data-qi-scope')!;
    expect(host.querySelector('.box')!.hasAttribute(scopeAttr)).toBe(true);
    expect(host.querySelector('.user-slotted')!.hasAttribute(scopeAttr)).toBe(false);

    (host.querySelector('.inc') as HTMLButtonElement).click();
    expect(host.querySelector('.title')!.textContent).toBe('组合: 6');
    expect(host.querySelector('.last')!.textContent).toBe('6');
    dispose();
  });

  it('中英双语指令与纯中文单文件组件（奇-作用域 / 奇-循环 项 在 列表 / @点击.阻止 / <style 局部> / window.奇）', () => {
    window.Qi = Qi;
    window.奇 = 奇;

    defineSFC(
      'x-cn-card',
      [
        '<template>',
        '  <section class="cn-box">',
        '    <h4 class="cn-title">{{ 标题 }}（{{ 计数 }}）</h4>',
        '    <button type="button" class="cn-btn" @点击.阻止="加一">加一</button>',
        '    <ul 奇-如果="条目.length > 0">',
        '      <template 奇-循环="(项, 号) 在 条目" 奇-键="项.id">',
        '        <li class="cn-li">{{ 号 + 1 }}. {{ 项.名 }}</li>',
        '      </template>',
        '    </ul>',
        '  </section>',
        '</template>',
        '<script>',
        'export default {',
        '  名称: "x-cn-card",',
        '  属性: ["标题", "条目"],',
        '  初始化(属性, { 派发 }) {',
        '    const 计数 = 奇.信号(1);',
        '    return {',
        '      计数,',
        '      加一() { 计数(计数() + 1); 派发("变更", 计数()); },',
        '    };',
        '  },',
        '};',
        '</script>',
        '<style 局部>',
        '  .cn-li { color: green; }',
        '</style>',
      ].join('\n'),
    );

    const host = document.createElement('div');
    host.innerHTML = [
      '<div 奇-作用域="{ 页标题: \'核心持仓\', 清单: [{ id: 1, 名: \'GOOGL\' }, { id: 2, 名: \'VOO\' }], 最新值: 0 }" 奇-遮罩>',
      '  <x-cn-card :标题="页标题" :条目="清单" @变更="最新值 = $事件.detail"></x-cn-card>',
      '  <span class="cn-out" 奇-文本="\'回传:\' + 最新值"></span>',
      '</div>',
    ].join('');
    document.body.appendChild(host);

    const dispose = mount(host);
    expect(host.querySelector('.cn-title')!.textContent).toBe('核心持仓（1）');
    const items = Array.from(host.querySelectorAll('.cn-li')).map((el) => el.textContent);
    expect(items).toEqual(['1. GOOGL', '2. VOO']);

    // q-for 内部生成的元素也同样打上了 <style 局部> 的作用域属性
    const styleEl = document.head.querySelector('style[data-qi-sfc-style="x-cn-card"]');
    expect(styleEl).not.toBeNull();
    const scopeAttr = styleEl!.getAttribute('data-qi-scope')!;
    expect(host.querySelector('.cn-li')!.hasAttribute(scopeAttr)).toBe(true);

    (host.querySelector('.cn-btn') as HTMLButtonElement).click();
    expect(host.querySelector('.cn-title')!.textContent).toBe('核心持仓（2）');
    expect(host.querySelector('.cn-out')!.textContent).toBe('回传:2');
    dispose();
  });

  it('Qi.loadComponent 按 URL 异步加载单文件组件并自动从文件名推导标签名', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<template><span class="rem">{{ msg }}</span></template><script>export default { props: ["msg"] };</script>', { status: 200 })),
    );

    const tag = await loadComponent('/static/components/remote-banner.html');
    expect(tag).toBe('remote-banner');

    const host = document.createElement('div');
    host.innerHTML = '<div q-scope="{ m: \'已加载\' }"><remote-banner :msg="m"></remote-banner></div>';
    document.body.appendChild(host);
    const dispose = mount(host);
    expect(host.querySelector('.rem')!.textContent).toBe('已加载');
    dispose();
  });
});
