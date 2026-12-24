/**
 * 页面与服务器版本检查（配合 qi-web 启用版本检查 / 托管单页应用）。
 *
 * <html data-qi-version-check> 时自动开启：
 *   - 网页文件换新了   → 提示刷新（不自动刷新，用户可能正在填写）；
 *   - 接口 404 且服务器启动后网页文件变过 → 提示重启服务器，而不是只看到一个莫名的 404。
 */
interface VersionStatus {
  server?: string;
  files?: string;
  stale?: boolean;
}

export interface VersionCheckHandle {
  check(apiMissing?: boolean): Promise<void>;
  stop(): void;
}

const BAR_ID = 'qi-version-bar';

function showBar(text: string, withReload: boolean): void {
  let bar = document.getElementById(BAR_ID);
  if (!bar) {
    bar = document.createElement('div');
    bar.id = BAR_ID;
    bar.setAttribute('role', 'status');
    document.body.appendChild(bar);
  }
  bar.textContent = text;
  if (withReload) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '刷新';
    btn.addEventListener('click', () => location.reload());
    bar.appendChild(btn);
  }
}

export function enableVersionCheck(url = '/_qi/version', intervalMs = 60000): VersionCheckHandle {
  let loaded = '';
  let stopped = false;

  const stop = () => {
    stopped = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('qi:api-missing', onMissing);
  };

  const check = async (apiMissing = false) => {
    if (stopped) return;
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (res.status === 404 || res.status === 405) { stop(); return; }
      if (!res.ok) return;
      const st = (await res.json()) as VersionStatus;
      const files = String(st.files || '');
      if (!loaded) loaded = files;
      if (files !== loaded) {
        showBar('页面有新版本', true);
      } else if (apiMissing && st.stale) {
        showBar('服务器还是旧版本，请重启服务器', false);
      }
    } catch { /* 断网或服务器重启中，下次再查 */ }
  };
  const onVisible = () => { if (document.visibilityState === 'visible') void check(); };
  const onMissing = () => { void check(true); };

  const timer = setInterval(onVisible, intervalMs);
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('qi:api-missing', onMissing);
  void check();
  return { check, stop };
}

export function autoStartVersionCheck(): void {
  if (typeof document === 'undefined') return;
  if (document.documentElement.hasAttribute('data-qi-version-check')) enableVersionCheck();
}
