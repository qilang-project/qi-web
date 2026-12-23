import { describe, it, expect, vi } from 'vitest';
import { signal } from '../src/app/signals';
import { each, html, render, svg, unsafeHtml } from '../src/app/template';
import { component, mountComponent } from '../src/app/component';

describe('QiUI html/svg template engine', () => {
  it('细粒度更新文本、class 与事件而不重建宿主元素', () => {
    const host = document.createElement('div');
    const count = signal(1);
    const active = signal(false);
    const clicked = vi.fn();

    const dispose = render(
      html`<button class=${() => ({ btn: true, active: active() })} @click=${clicked}>计数:${count}</button>`,
      host,
    );

    const btn = host.querySelector('button')!;
    expect(btn.textContent).toBe('计数:1');
    expect(btn.classList.contains('btn')).toBe(true);
    expect(btn.classList.contains('active')).toBe(false);

    count(9);
    active(true);
    expect(host.querySelector('button')).toBe(btn);
    expect(btn.textContent).toBe('计数:9');
    expect(btn.classList.contains('active')).toBe(true);

    btn.click();
    expect(clicked).toHaveBeenCalledTimes(1);
    dispose();
  });

  it('默认转义文本防 XSS，unsafeHtml 显式放行受信 HTML', () => {
    const host = document.createElement('div');
    const raw = '<img src=x onerror=alert(1)>';
    const dispose = render(
      html`<p class="safe">${raw}</p><div class="raw">${unsafeHtml('<b>bold</b>')}</div>`,
      host,
    );
    expect(host.querySelector('.safe img')).toBeNull();
    expect(host.querySelector('.safe')!.textContent).toBe(raw);
    expect(host.querySelector('.raw b')!.textContent).toBe('bold');
    dispose();
  });

  it('qi.each 按 key 复用真实 DOM 节点并在重排时保持节点引用不变', () => {
    const host = document.createElement('div');
    const items = signal([
      { id: 'NVDA', price: 140 },
      { id: 'AAPL', price: 220 },
      { id: 'TSM', price: 195 },
    ]);

    const dispose = render(
      html`<ul>${each(items, (it) => it.id, (it) => html`<li data-id=${it.id}>${it.id}</li>`)}</ul>`,
      host,
    );

    const nvdaBefore = host.querySelector('li[data-id="NVDA"]')!;
    const tsmBefore = host.querySelector('li[data-id="TSM"]')!;

    // 反转并删除 AAPL
    items([
      { id: 'TSM', price: 198 },
      { id: 'NVDA', price: 150 },
    ]);

    const lis = Array.from(host.querySelectorAll('li'));
    expect(lis.map((n) => n.getAttribute('data-id'))).toEqual(['TSM', 'NVDA']);
    expect(lis[0]).toBe(tsmBefore);
    expect(lis[1]).toBe(nvdaBefore);
    dispose();
  });

  it('qi.svg 在正确 SVG 命名空间下渲染动态图形', () => {
    const host = document.createElement('div');
    const r = signal(12);
    const dispose = render(
      html`<svg viewBox="0 0 100 100">${svg`<circle cx="50" cy="50" r=${r}></circle>`}</svg>`,
      host,
    );
    const circle = host.querySelector('circle')!;
    expect(circle.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(circle.getAttribute('r')).toBe('12');
    r(28);
    expect(circle.getAttribute('r')).toBe('28');
    dispose();
  });

  it('qi.component 注册并在模板中挂载', () => {
    component<{ code: string }>('ticker-badge', (props) => html`<span class="badge">${props.code}</span>`);
    const host = document.createElement('div');
    const dispose = render(html`<div>${mountComponent('ticker-badge', { code: 'NVDA' })}</div>`, host);
    expect(host.querySelector('.badge')!.textContent).toBe('NVDA');
    dispose();
  });
});
