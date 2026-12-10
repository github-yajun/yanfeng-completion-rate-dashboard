/**
 * 本地审核预览服务（只用于评审，不参与线上发布）
 *
 * 提供：
 *  - /app/app_17k6t7t412g/*  前端构建产物（SPA 回退）
 *  - /api/config            配置读写（落盘到 .cache/dashboard-config.json）
 *  - /api/dashboard/completion?board=X  看板数据（读 .cache/preview-data.json 的真实 MES 快照）
 *
 * 启动：node scripts/preview-server.mjs [port]
 */
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { createServer } from 'node:http';

const PORT = Number(process.argv[2] || 5180);
const BASE = '/app/app_17k6t7t412g';
const ROOT = resolve('dist/client');
const CACHE = resolve('.cache');
const CONFIG_FILE = join(CACHE, 'dashboard-config.json');
const SNAPSHOT_FILE = join(CACHE, 'preview-data.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
};

const PLACEHOLDERS = {
  appId: 'app_17k6t7t412g',
  appName: '计划完成率看板',
  appDescription: '当班生产计划完成率',
  appAvatar: '',
  userId: 'preview-user',
  userName: '预览用户',
  tenantId: 'preview-tenant',
  csrfToken: 'preview',
  basename: BASE,
  environment: 'preview',
  __platform__: '{}',
};

function renderIndex() {
  let html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  html = html.replace(/\{\{\s*([a-zA-Z_]+)\s*\}\}/g, (_m, key) =>
    key in PLACEHOLDERS ? String(PLACEHOLDERS[key]) : '',
  );
  return html;
}

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const DEFAULT_CONFIG = require('../dist/server/modules/config/dashboard.defaults.js').DEFAULT_DASHBOARD_CONFIG;

/** 车间卡不在本车间看板显示：与线上 ConfigService 保持一致 */
function normalizeSections(cfg) {
  const OWN = { zpcj: 'zpcj', zscj: 'zscj', assembly: 'assembly', burncal: 'burncal' };
  return {
    ...cfg,
    sections: (cfg.sections ?? []).map((sec) => {
      const own = OWN[sec.key];
      const boards = (sec.boards ?? []).filter((b) => b !== own);
      return { ...sec, boards: boards.length ? boards : ['all'] };
    }),
  };
}

function readConfig() {
  try {
    if (!existsSync(CONFIG_FILE)) return { config: normalizeSections(DEFAULT_CONFIG), updatedAt: null };
    return { config: normalizeSections(JSON.parse(readFileSync(CONFIG_FILE, 'utf8'))), updatedAt: null };
  } catch {
    return { config: normalizeSections(DEFAULT_CONFIG), updatedAt: null };
  }
}

/** 预览用权限：x-preview-as 传用户 ID；none 表示未登录；默认 admin 账号 */
const PERM = require('../dist/shared/config-permission.js');

function previewMe(req) {
  const as = String(req.headers['x-preview-as'] || 'preview-admin').trim();
  const { config } = readConfig();
  const members = config.permissions?.members ?? [];
  if (as === 'none') {
    return { userId: null, userName: null, level: null, caps: PERM.emptyCaps(), source: 'anonymous', message: '本地预览：未登录' };
  }
  if (!members.length) {
    return { userId: as, userName: '预览用户', level: 'manage', caps: PERM.adminCaps(), source: 'bootstrap', message: '本地预览：名单为空，自动视为管理员' };
  }
  const me = members.find((m) => m.userId === as);
  if (!me) {
    return { userId: as, userName: null, level: null, caps: PERM.emptyCaps(), source: 'whitelist', message: '当前账号不在维护名单里' };
  }
  return { userId: me.userId, userName: me.name, level: me.level, caps: PERM.capsForMember(me), source: 'whitelist' };
}

/** 预览用：按配置里的班组长清单，给每张工位卡补线别与当班班组长 */
function enrichLeaders(data) {
  if (!data) return;
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    return;
  }
  const map = new Map();
  (cfg.leaders ?? []).forEach((l) => {
    const code = String(l?.lineCode ?? '').trim().toUpperCase();
    if (code) map.set(code, l);
  });
  const isNight = /夜班|晚班/.test(String(data.shift ?? ''));
  const visit = (st) => {
    if (!st || typeof st !== 'object') return;
    const hit = map.get(String(st.line ?? '').trim().toUpperCase());
    st.lineLevel = hit ? String(hit.level ?? '') : st.lineLevel ?? '';
    st.leader = hit ? String((isNight ? hit.nightLeader : hit.dayLeader) ?? '') : st.leader ?? '';
  };
  (data.groups ?? []).forEach((g) => (g.stations ?? []).forEach(visit));
  (data.crafts ?? []).forEach((c) => (c.stations ?? []).forEach(visit));
  (data.sections ?? []).forEach((s) => (s.stations ?? []).forEach(visit));
  (data.stations ?? []).forEach(visit);
}

function sendJson(res, code, body) {
  const text = JSON.stringify(body);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolveBody) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        resolveBody(null);
      }
    });
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  let path = decodeURIComponent(url.pathname);

  // 接口：兼容带不带基路径两种写法
  const apiPath = path.startsWith(BASE) ? path.slice(BASE.length) : path;

  if (apiPath === '/api/config/lookup') {
    const q = new URL(req.url, 'http://x').searchParams.get('q') || '';
    return sendJson(res, 200, {
      list: [
        { userId: '1798918340932666', name: '蒋伟', email: q || 'wei.jiang12@yanfeng.com', department: '延锋-制造部' },
        { userId: '1798918340932777', name: '李工', email: 'li.gong01@yanfeng.com', department: '延锋-装配车间' },
      ],
    });
  }

  if (apiPath === '/api/config/me') {
    return sendJson(res, 200, previewMe(req));
  }

  if (apiPath === '/api/config') {
    if (req.method === 'GET') {
      const me = previewMe(req);
      if (!Object.values(me.caps.tabs).some((v) => v !== 'none')) {
        return sendJson(res, 403, { error: { message: '当前账号没有看板配置的维护权限，请联系管理员授权' } });
      }
      const { config } = readConfig();
      return sendJson(res, 200, {
        me,
        config,
        storage: 'default',
        updatedAt: null,
        message: '本地审核预览：改动只写入本机 .cache/dashboard-config.json，不会影响线上',
      });
    }
    if (req.method === 'PUT') {
      const body = await readBody(req);
      if (!body) return sendJson(res, 400, { error: { message: '请求体不是合法 JSON' } });
      try {
        mkdirSync(CACHE, { recursive: true });
        writeFileSync(CONFIG_FILE, JSON.stringify(body, null, 2), 'utf8');
        return sendJson(res, 200, {
          config: body,
          storage: 'default',
          updatedAt: new Date().toISOString(),
          message: '已保存到本机（预览模式）',
        });
      } catch (e) {
        return sendJson(res, 500, { error: { message: String(e?.message ?? e) } });
      }
    }
  }

  if (apiPath === '/api/dashboard/completion') {
    const board = url.searchParams.get('board') || 'all';
    try {
      const all = JSON.parse(readFileSync(SNAPSHOT_FILE, 'utf8'));
      const data = all[board] ?? all.all;
      enrichLeaders(data);
      return sendJson(res, 200, data);
    } catch (e) {
      return sendJson(res, 500, { error: { message: `快照不存在：${String(e?.message ?? e)}` } });
    }
  }

  if (apiPath === '/api/dashboard/line-names') {
    try {
      const all = JSON.parse(readFileSync(SNAPSHOT_FILE, 'utf8'));
      return sendJson(res, 200, { names: all.__lineNames ?? {} });
    } catch {
      return sendJson(res, 200, { names: {} });
    }
  }

  if (apiPath === '/api/dashboard/health') return sendJson(res, 200, { ok: true, ts: Date.now() });

  // 静态资源：/app/<id>/assets/x 或 /assets/x
  let rel = path;
  if (rel.startsWith(BASE)) rel = rel.slice(BASE.length);
  if (rel === '' || rel === '/' || rel === '/index.html') {
    // 首页也走占位替换，否则 Router 的 basename 会是 "{{basename}}" 导致不渲染
    const html = renderIndex();
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
    res.end(html);
    return;
  }
  const file = join(ROOT, rel);
  if (file.startsWith(ROOT) && existsSync(file) && statSync(file).isFile()) {
    res.writeHead(200, {
      'content-type': MIME[extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    createReadStream(file).pipe(res);
    return;
  }

  // SPA 回退
  const html = renderIndex();
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
  res.end(html);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`预览服务已启动：http://127.0.0.1:${PORT}${BASE}/config`);
  console.log(`看板首页：http://127.0.0.1:${PORT}${BASE}/`);
});
