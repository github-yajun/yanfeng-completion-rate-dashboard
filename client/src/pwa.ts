/**
 * PWA 支持：iOS Safari「添加到主屏幕」后以独立 App 方式打开。
 *
 * 平台会在构建/运行时重写 index.html 的 head（图标会被替换成 appAvatar），
 * 因此在运行时再补一次 manifest / apple-touch-icon 链接，确保一定生效。
 */
function resolveBase(): string {
  // 以主 bundle 的地址反推应用根路径：<base>/assets/index-xxx.js → <base>/
  const el = document.querySelector('script[type="module"][src]') as HTMLScriptElement | null;
  if (el && el.src) {
    try {
      return new URL('../', el.src).href;
    } catch {
      /* ignore */
    }
  }
  const p = window.location.pathname;
  return p.replace(/\/[^/]*$/, '/');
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

  ensureLink('manifest', 'manifest.webmanifest');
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
