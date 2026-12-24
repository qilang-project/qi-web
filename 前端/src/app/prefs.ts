/**
 * 用户显示偏好：显示币种 + 涨跌配色（配合 qi-web 启用用户偏好 的 /_qi/prefs）。
 *
 *   await Qi.prefs.load();
 *   Qi.prefs.money(1200, 'USD')            → 按用户选的币种换算并格式化
 *   <b :class="pnl >= 0 ? 'qi-rise' : 'qi-fall'">
 *
 * 涨跌色（--qi-rise / --qi-fall）跟随 <html data-updown>；成败色（--qi-ok / --qi-danger）不受影响。
 */
import { signal, type ReadonlySignal } from './signals';

export type ColorScheme = 'green_up' | 'red_up';

export interface PrefsData {
  currency?: string;
  color_scheme?: ColorScheme;
  /** 1 单位该币种折合多少基准币，基准币自身为 1 */
  rates?: Record<string, number>;
}

const URL_PREFS = '/_qi/prefs';
const currency = signal<string>('auto');
const colorScheme = signal<ColorScheme>('green_up');
const rates = signal<Record<string, number>>({});

function apply(p: PrefsData): void {
  if (p.currency) currency(p.currency);
  if (p.rates) rates(p.rates);
  if (p.color_scheme) {
    colorScheme(p.color_scheme);
    if (typeof document !== 'undefined') document.documentElement.setAttribute('data-updown', p.color_scheme);
  }
}

async function call(url: string, init: RequestInit): Promise<Record<string, unknown>> {
  const res = await fetch(url, { credentials: 'same-origin', ...init });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error : 'HTTP ' + res.status);
  return body;
}

/** 换算金额；缺任一方汇率时返回 null，绝不把两种币当成同一种 */
export function convert(amount: number, from: string, to: string): number | null {
  if (from === to) return amount;
  const r = rates();
  return r[from] > 0 && r[to] > 0 ? (amount * r[from]) / r[to] : null;
}

/** 按币种格式化（美元写 $，其他用 $ 的货币带前缀，如 HK$），如 formatMoney(-12.5, 'USD') → "-$12.50" */
export function formatMoney(amount: number, cur: string): string {
  try {
    return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: cur }).format(amount).replace('US$', '$');
  } catch {
    return cur + ' ' + amount.toFixed(2);
  }
}

export const prefs = {
  currency: currency as ReadonlySignal<string>,
  colorScheme: colorScheme as ReadonlySignal<ColorScheme>,
  rates: rates as ReadonlySignal<Record<string, number>>,
  apply,
  async load(url = URL_PREFS): Promise<void> {
    apply((await call(url, {})) as PrefsData);
  },
  async save(next: PrefsData, url = URL_PREFS): Promise<void> {
    const body = { currency: next.currency || currency.peek(), color_scheme: next.color_scheme || colorScheme.peek() };
    await call(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    apply(body);
  },
  convert,
  /** 换算成用户选的币种再格式化。auto 或缺汇率时按原币种显示；auto 要换成别的币种传 autoCurrency */
  money(amount: number, from: string, autoCurrency = from): string {
    const to = currency() === 'auto' ? autoCurrency : currency();
    const v = convert(amount, from, to);
    return v === null ? formatMoney(amount, from) : formatMoney(v, to);
  },
};
