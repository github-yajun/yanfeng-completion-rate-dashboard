/**
 * PWA 支持：iOS Safari「添加到主屏幕」后以独立 App 方式打开。
 *
 * 平台会在构建/运行时重写 index.html 的 head（图标会被替换成 appAvatar），
 * 因此在运行时再补一次 manifest / apple-touch-icon 链接，确保一定生效。
 */
function resolveBase(): string {
  // 注意：构建产物走的是静态 CDN 域名，不能拿它反推（Service Worker 必须同源）。
  // 这里按页面地址取应用根：/app/app_xxx/zpcj → /app/app_xxx/
  const m = window.location.pathname.match(/^(\/app\/[^/]+)\//);
  if (m) return m[1] + '/';
  const p = window.location.pathname;
  return p.endsWith('/') ? p : p.replace(/\/[^/]*$/, '/');
}

function ensureLink(rel: string, href: string, extra?: Record<string, string>) {
  const exists = Array.from(document.head.querySelectorAll('link')).some(
    (l) => l.getAttribute('rel') === rel && (l.getAttribute('href') ?? '').endsWith(href),
  );
  if (exists) return;
  const link = document.createElement('link');
  link.rel = rel;
  link.href = href;
  Object.entries(extra ?? {}).forEach(([k, v]) => link.setAttribute(k, v));
  document.head.appendChild(link);
}

function ensureMeta(name: string, content: string) {
  if (document.head.querySelector(`meta[name="${name}"]`)) return;
  const meta = document.createElement('meta');
  meta.name = name;
  meta.content = content;
  document.head.appendChild(meta);
}

/**
 * 隐藏平台注入在右下角的「妙搭生成」角标。
 * 该角标由平台 AppContainer 无条件渲染（无 props 可关），且是纯文本 span，
 * 这里按文本精确匹配隐藏；用 MutationObserver 兜底，防止重渲染后复活。
 */
function hideBuilderBadge() {
  let pending = false;
  const apply = () => {
    pending = false;
    document.querySelectorAll<HTMLElement>('#root span').forEach((el) => {
      if (el.childElementCount !== 0 || (el.textContent ?? '').trim() !== '妙搭生成') return;
      // 角标外层是一个 fixed 容器（隐藏文字后只剩小图标），要连容器一起隐藏
      let box: HTMLElement | null = el;
      while (box && box !== document.body && getComputedStyle(box).position !== 'fixed') {
        box = box.parentElement;
      }
      (box && box !== document.body ? box : el).style.display = 'none';
    });
  };
  const schedule = () => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(apply);
  };
  apply();
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
}

export function setupPwa() {
  hideBuilderBadge();
  const base = resolveBase();

  /*
   * 平台会把 manifest 指向静态 CDN 域名，那样清单里的相对 start_url / scope 会落到 CDN 目录，
   * 安装后打开的是 CDN 地址。这里统一改成同源路径：/app/<id>/manifest.json，
   * 使 start_url="." scope="." 正确解析到应用本身。
   */
  const manifestHref = `${base}manifest.json`;
  const manifestLinks = document.querySelectorAll<HTMLLinkElement>('link[rel="manifest"]');
  if (manifestLinks.length === 0) {
    ensureLink('manifest', 'manifest.json');
  } else {
    manifestLinks.forEach((l) => {
      if (new URL(l.href, location.href).pathname !== new URL(manifestHref, location.href).pathname) {
        l.href = manifestHref;
      }
    });
  }
  ensureLink('apple-touch-icon', 'icons/apple-touch-icon.png', { sizes: '180x180' });
  ensureMeta('apple-mobile-web-app-capable', 'yes');
  ensureMeta('mobile-web-app-capable', 'yes');
  ensureMeta('apple-mobile-web-app-status-bar-style', 'black-translucent');
  ensureMeta('apple-mobile-web-app-title', '完成率看板');
  ensureMeta('theme-color', '#004EA2');

  // Service Worker 只在 https（或 localhost）下注册，避免本地 http 预览报错
  const isHttps = window.location.protocol === 'https:';
  const isLocal = ['localhost', '127.0.0.1'].includes(window.location.hostname);
  if ('serviceWorker' in navigator && (isHttps || isLocal)) {
    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register(`${base}sw.js`, { scope: base })
        .catch((e) => console.warn('Service Worker 注册失败：', e?.message ?? e));
    });
  }
}
