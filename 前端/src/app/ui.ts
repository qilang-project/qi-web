/**
 * QiUI 内置 UI 交互原语：toast 通知栈、Promise 化 confirm、响应式 modal 控制器。
 */
import { signal, type Signal } from './signals';
import { injectStyle, qiConfirm } from '../confirm';

declare const __QI_APP_CSS__: string;

let styleInjected = false;

export function injectAppStyle(): void {
  if (styleInjected || typeof document === 'undefined') return;
  styleInjected = true;
  injectStyle();
  if (typeof __QI_APP_CSS__ === 'string' && __QI_APP_CSS__.length > 0) {
    const s = document.createElement('style');
    s.setAttribute('data-qi-app-style', '1');
    s.textContent = __QI_APP_CSS__;
    document.head.appendChild(s);
  }
}

export type ToastKind = 'info' | 'ok' | 'warn' | 'err';

export function toast(message: string, kind: ToastKind = 'info', durationMs = 3200): void {
  if (typeof document === 'undefined') return;
  injectAppStyle();
  let stack = document.getElementById('qi-toast-stack');
  if (!stack) {
    stack = document.createElement('div');
    stack.id = 'qi-toast-stack';
    document.body.appendChild(stack);
  }
  const item = document.createElement('div');
  item.className = 'qi-toast qi-toast-' + kind;
  item.textContent = message;
  stack.appendChild(item);

  const remove = () => {
    item.classList.add('qi-toast-out');
    setTimeout(() => {
      if (item.parentNode) item.parentNode.removeChild(item);
    }, 200);
  };
  item.addEventListener('click', remove);
  if (durationMs > 0) {
    setTimeout(remove, durationMs);
  }
}

export function confirm(message: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    qiConfirm(message, () => {
      settled = true;
      resolve(true);
    });
    const modalEl = document.getElementById('qi-modal');
    if (modalEl) {
      const cancelBtn = modalEl.querySelector('.qi-modal-cancel');
      const onCancel = () => {
        if (!settled) { settled = true; resolve(false); }
      };
      if (cancelBtn) cancelBtn.addEventListener('click', onCancel, { once: true });
      modalEl.addEventListener('click', (e) => {
        if (e.target === modalEl) onCancel();
      }, { once: true });
    }
  });
}

export interface ModalController {
  readonly open: Signal<boolean>;
  show(): void;
  hide(): void;
  toggle(): void;
}

export function createModal(initial = false): ModalController {
  const open = signal<boolean>(initial);
  return {
    open,
    show: () => open(true),
    hide: () => open(false),
    toggle: () => open(!open.peek()),
  };
}
