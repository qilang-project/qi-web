import { describe, it, expect } from 'vitest';
import { mount } from '../src/app/directives';
import { component, scope } from '../src/app/component';
import { html } from '../src/app/template';

describe('QiUI HTML declarative directives (q-*)', () => {
  it('q-scope / q-text / q-show / q-if / @click / :class / q-cloak 全链路响应', () => {
    const root = document.createElement('div');
    root.innerHTML = [
      '<section q-scope="counter-demo" q-cloak>',
      '  <span class="val" q-text="count"></span>',
      '  <span class="dbl" q-text="count * 2"></span>',
      '  <div class="box" q-show="count > 0" :class="{ big: count >= 2 }">ok</div>',
      '  <template q-if="count >= 2"><em class="hi">REACHED</em></template>',
      '  <button class="inc" @click="inc()">+</button>',
      '</section>',
    ].join('');

    scope('counter-demo', () => ({
      count: 0,
      inc(this: { count: number }) { this.count += 1; },
    }));

    const dispose = mount(root);
    const sec = root.querySelector('section')!;
    expect(sec.hasAttribute('q-cloak')).toBe(false);
    expect(root.querySelector('.val')!.textContent).toBe('0');
    expect((root.querySelector('.box') as HTMLElement).style.display).toBe('none');
    expect(root.querySelector('.hi')).toBeNull();

    (root.querySelector('.inc') as HTMLButtonElement).click();
    expect(root.querySelector('.val')!.textContent).toBe('1');
    expect(root.querySelector('.dbl')!.textContent).toBe('2');
    expect((root.querySelector('.box') as HTMLElement).style.display).toBe('');
    expect(root.querySelector('.box')!.classList.contains('big')).toBe(false);

    (root.querySelector('.inc') as HTMLButtonElement).click();
    expect(root.querySelector('.val')!.textContent).toBe('2');
    expect(root.querySelector('.box')!.classList.contains('big')).toBe(true);
    expect(root.querySelector('.hi')!.textContent).toBe('REACHED');
    dispose();
  });

  it('q-model 双向绑定 input / checkbox / select', () => {
    const root = document.createElement('div');
    root.innerHTML = [
      '<div q-scope="{ ticker: \'NVDA\', live: false, kind: \'ETF\' }">',
      '  <input class="t" type="text" q-model="ticker">',
      '  <input class="c" type="checkbox" q-model="live">',
      '  <select class="s" q-model="kind"><option value="股票">股票</option><option value="ETF">ETF</option></select>',
      '  <p class="out" q-text="ticker + \':\' + live + \':\' + kind"></p>',
      '</div>',
    ].join('');

    const dispose = mount(root);
    const inp = root.querySelector('.t') as HTMLInputElement;
    const chk = root.querySelector('.c') as HTMLInputElement;
    const sel = root.querySelector('.s') as HTMLSelectElement;

    expect(inp.value).toBe('NVDA');
    expect(chk.checked).toBe(false);
    expect(sel.value).toBe('ETF');

    inp.value = 'TSM';
    inp.dispatchEvent(new Event('input'));
    chk.checked = true;
    chk.dispatchEvent(new Event('change'));
    sel.value = '股票';
    sel.dispatchEvent(new Event('change'));

    expect(root.querySelector('.out')!.textContent).toBe('TSM:true:股票');
    dispose();
  });

  it('q-for + q-key 复用 DOM 节点并响应数组增删改', () => {
    const root = document.createElement('div');
    root.innerHTML = [
      '<div q-scope="list-demo">',
      '  <ul><template q-for="item in rows" q-key="item.code"><li :data-code="item.code" q-text="item.code + \':\' + item.qty"></li></template></ul>',
      '  <button class="swap" @click="swap()">swap</button>',
      '</div>',
    ].join('');

    scope('list-demo', () => ({
      rows: [
        { code: 'NVDA', qty: 10 },
        { code: 'AAPL', qty: 20 },
      ],
      swap(this: { rows: Array<{ code: string; qty: number }> }) {
        this.rows = [
          { code: 'AAPL', qty: 25 },
          { code: 'NVDA', qty: 10 },
        ];
      },
    }));

    const dispose = mount(root);
    const aaplEl = root.querySelector('li[data-code="AAPL"]')!;
    (root.querySelector('.swap') as HTMLButtonElement).click();

    const lis = Array.from(root.querySelectorAll('li'));
    expect(lis.map((n) => n.textContent)).toEqual(['AAPL:25', 'NVDA:10']);
    expect(lis[0]).toBe(aaplEl);
    dispose();
  });

  it('q-component 与指令系统无缝混用（双模互通）', () => {
    component<{ label: string }>('stat-pill', (props) => html`<b class="pill">${() => props.label}</b>`);
    const root = document.createElement('div');
    root.innerHTML = '<div q-scope="{ sym: \'NVDA\' }"><span q-component="stat-pill" :label="sym"></span><button @click="sym = \'TSM\'">chg</button></div>';

    const dispose = mount(root);
    expect(root.querySelector('.pill')!.textContent).toBe('NVDA');
    (root.querySelector('button') as HTMLButtonElement).click();
    expect(root.querySelector('.pill')!.textContent).toBe('TSM');
    dispose();
  });

  it('scope init() 与 onMount(state) 在响应式代理上执行并自动刷新 DOM', async () => {
    scope('init-demo', ({ onMount }) => {
      onMount((state) => { state.ready = 'YES'; });
      return {
        label: 'INIT',
        ready: 'NO',
        init(this: { label: string }) { this.label = 'LOADED'; },
      };
    });
    const root = document.createElement('div');
    root.innerHTML = '<div q-scope="init-demo"><span class="a" q-text="label"></span><span class="b" q-text="ready"></span></div>';
    const dispose = mount(root);
    await Promise.resolve();
    expect(root.querySelector('.a')!.textContent).toBe('LOADED');
    expect(root.querySelector('.b')!.textContent).toBe('YES');
    dispose();
  });

  it('binds @event and camelCases :kebab-prop on q-component hosts', () => {
    component('host-emit-box', (props, { el }) => html`
      <button type="button" class="emit-btn" @click=${() => {
        el.dispatchEvent(new CustomEvent('pick-item', { detail: props.selectedId, bubbles: true }));
      }}>${() => String(props.selectedId || '')}</button>
    `);
    scope('host-emit-demo', () => ({
      cur: 'NVDA',
      picked: '',
      onPick(v: string) { this.picked = v; },
    }));
    const root = document.createElement('div');
    root.innerHTML = '<div q-scope="host-emit-demo"><div q-component="host-emit-box" :selected-id="cur" @pick-item="onPick($event.detail)"></div><span class="out" q-text="picked"></span></div>';
    const dispose = mount(root);
    const btn = root.querySelector('.emit-btn') as HTMLButtonElement;
    expect(btn.textContent).toBe('NVDA');
    btn.click();
    expect(root.querySelector('.out')!.textContent).toBe('NVDA');
    dispose();
  });
});
