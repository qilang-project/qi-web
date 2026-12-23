/**
 * QiUI 开发期热重载客户端（配合 qi-web 服务端 启用热重载() 使用）。
 *
 * 工作方式：
 *   - 轻量轮询 /_qi/live-reload（返回 { boot_id, version, css_only, file }）；
 *   - 若服务端未开启热重载（404），立刻静默停止，生产环境零噪音零开销；
 *   - CSS-only 改动：热替换所有 <link rel="stylesheet"> 的 href 查询串，零刷新保状态；
 *   - HTML/JS 改动或服务端重编译重启（boot_id 变化）：自动 location.reload()。
 */

export interface LiveReloadHandle {
  stop(): void;
}

interface ReloadStatus {
  boot_id?: string;
  version?: number;
  css_only?: boolean;
  file?: string;
}

function hotSwapCss(ver: number): void {
  if (typeof document === 'undefined') return;
  const links = Array.from(document.querySelectorAll('link[rel="stylesheet"]')) as HTMLLinkElement[];
  for (const link of links) {
    const raw = link.getAttribute('href');
    if (!raw || raw.indexOf('http://') === 0 || raw.indexOf('https://') === 0) continue;
    const clean = raw.replace(/([?&])_qi_lr=\d+/, '').replace(/[?&]$/, '');
    const sep = clean.indexOf('?') >= 0 ? '&' : '?';
    link.setAttribute('href', clean + sep + '_qi_lr=' + ver);
  }
}

export function enableLiveReload(url = '/_qi/live-reload', intervalMs = 600): LiveReloadHandle {
  let stopped = false;
  let bootId = '';
  let lastVersion = -1;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let offline = false;

  const schedule = (ms: number) => {
    if (stopped) return;
    timer = setTimeout(() => { void tick(); }, ms);
  };

  const tick = async () => {
    if (stopped) return;
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (res.status === 404 || res.status === 405) {
        // 生产环境未挂热重载端点：静默退出
        stopped = true;
        return;
      }
      if (!res.ok) {
        offline = true;
        schedule(1200);
        return;
      }
      const data = (await res.json()) as ReloadStatus;
      const curBoot = String(data.boot_id || '');
      const curVer = Number(data.version || 0);

      if (!bootId) {
        bootId = curBoot;
        lastVersion = curVer;
        offline = false;
        schedule(intervalMs);
        return;
      }

      if (curBoot && curBoot !== bootId) {
        // 服务端重新编译重启 -> 全页刷新
        location.reload();
        return;
      }

      if (offline) {
        location.reload();
        return;
      }

      if (curVer > lastVersion) {
        lastVersion = curVer;
        if (data.css_only) {
          hotSwapCss(curVer);
        } else {
          location.reload();
          return;
        }
      }
      schedule(intervalMs);
    } catch {
      // 服务端正在重启，保持退避探测，重启完即刻自动刷新
      offline = true;
      schedule(1000);
    }
  };

  schedule(intervalMs);

  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}

export function autoStartLiveReload(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (document.documentElement.hasAttribute('data-qi-no-reload')) return;
  const host = window.location && window.location.hostname;
  const explicit = document.documentElement.hasAttribute('data-qi-reload');
  if (explicit || host === '127.0.0.1' || host === 'localhost') {
    enableLiveReload();
  }
}
