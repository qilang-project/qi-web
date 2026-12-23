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

/**
 * 客户端等比压缩图片为 JPEG DataURL（适用于券商截图/表单多模态上传）。
 */
export function compressImage(file: Blob, maxSide = 1600, quality = 0.85): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => resolve(String(reader.result || ''));
      img.onload = () => {
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        if (w > maxSide || h > maxSide) {
          const ratio = Math.min(maxSide / w, maxSide / h);
          w = Math.round(w * ratio);
          h = Math.round(h * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result || ''));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}
