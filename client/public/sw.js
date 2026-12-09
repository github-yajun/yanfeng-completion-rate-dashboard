/* 计划完成率看板 Service Worker
 * 目标：满足 PWA 安装条件 + 静态资源加速；绝不缓存业务接口数据，避免看板数据过期。
 */
const CACHE = 'yf-board-assets-v1';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }
  // 只处理同源请求
  if (url.origin !== self.location.origin) return;

  // 业务接口一律直连，永不缓存（看板要实时）
  if (url.pathname.includes('/api/')) return;

  // 页面导航：网络优先，断网时回落缓存
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(async () => {
        const cached = await caches.match(req);
        return cached || Response.error();
      }),
    );
    return;
  }

  // 构建产物（带内容哈希）：缓存优先，命中即用
  if (url.pathname.includes('/assets/') || url.pathname.endsWith('.png') || url.pathname.endsWith('.svg')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res && res.ok) cache.put(req, res.clone());
        return res;
      })(),
    );
  }
});
