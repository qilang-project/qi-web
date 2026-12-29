import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { resetIndicatorState, setIndicatorDisabled, startLoading, stopLoading } from '../src/indicator';

describe('qi-web LiveView 加载指示器（topbar + data-indicator + qi-busy）', () => {
  beforeEach(() => {
    resetIndicatorState();
    document.documentElement.removeAttribute('data-qi-indicator');
    document.body.removeAttribute('data-qi-indicator');
    document.body.innerHTML = '';
  });

  afterEach(() => {
    resetIndicatorState();
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  it('耗时超过 120ms 浮现顶部进度条 #qi-live-bar，回帧后收尾淡出并派发事件', () => {
    vi.useFakeTimers();
    const events: string[] = [];
    const onStart = (e: Event) => events.push('start:' + (e as CustomEvent).detail.kind);
    const onStop = (e: Event) => events.push('stop:' + (e as CustomEvent).detail.kind);
    window.addEventListener('qi:loading-start', onStart);
    window.addEventListener('qi:loading-stop', onStop);

    startLoading(null, 'patch', '__参数__');
    expect(document.body.classList.contains('qi-busy')).toBe(true);
    expect(document.getElementById('qi-live-bar')).toBeNull(); // 120ms 内不闪烁

    vi.advanceTimersByTime(130);
    const bar = document.getElementById('qi-live-bar')!;
    expect(bar).not.toBeNull();
    expect(bar.classList.contains('is-active')).toBe(true);

    stopLoading('patch');
    expect(document.body.classList.contains('qi-busy')).toBe(false);
    expect(bar.classList.contains('is-done')).toBe(true);

    vi.advanceTimersByTime(260);
    expect(bar.classList.contains('is-active')).toBe(false);
    expect(events).toEqual(['start:patch', 'stop:patch']);

    window.removeEventListener('qi:loading-start', onStart);
    window.removeEventListener('qi:loading-stop', onStop);
  });

  it('data-indicator 精准激活目标骨架/指示器并在回帧后清理', () => {
    document.body.innerHTML = [
      '<button id="btn" data-click="拉取" data-indicator="#skel">刷新</button>',
      '<div id="skel" class="qi-indicator-show">skeleton</div>',
    ].join('');
    const btn = document.getElementById('btn')!;
    const skel = document.getElementById('skel')!;

    startLoading(btn, 'event', '拉取');
    expect(skel.classList.contains('qi-indicator-active')).toBe(true);
    expect(skel.getAttribute('aria-busy')).toBe('true');

    stopLoading('event');
    expect(skel.classList.contains('qi-indicator-active')).toBe(false);
    expect(skel.hasAttribute('aria-busy')).toBe(false);
  });

  it('支持 data-qi-indicator="off" 与配置项关闭顶部进度条', () => {
    vi.useFakeTimers();
    document.documentElement.setAttribute('data-qi-indicator', 'off');
    startLoading(null, 'event', '保存');
    vi.advanceTimersByTime(300);
    expect(document.getElementById('qi-live-bar')).toBeNull();
    stopLoading('event');

    document.documentElement.removeAttribute('data-qi-indicator');
    setIndicatorDisabled(true);
    startLoading(null, 'event', '保存');
    vi.advanceTimersByTime(300);
    expect(document.getElementById('qi-live-bar')).toBeNull();
    stopLoading('event');
  });
});
