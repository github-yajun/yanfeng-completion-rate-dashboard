/**
 * 生成审核用的看板快照：直连真实 MES，按默认配置算出一份完整 DashboardData。
 * 仅供本地预览使用，不参与线上运行。
 * 用法：node scripts/snapshot.mjs burncal|all|zpcj|zscj|assembly
 */
import 'dotenv/config';

// 审核用：可把「当前时刻」固定到指定时间，让快照落在班次中段，颜色更有代表性
if (process.env.SNAPSHOT_NOW) {
  const fixed = new Date(process.env.SNAPSHOT_NOW).getTime();
  const RealDate = Date;
  // @ts-ignore
  global.Date = class extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [fixed]));
    }
    static now() {
      return fixed;
    }
  };
}

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
process.env.NODE_ENV = process.env.NODE_ENV || 'development';

const { MesService } = require('../dist/server/modules/dashboard/mes.service.js');
const { DEFAULT_DASHBOARD_CONFIG } = require('../dist/server/modules/config/dashboard.defaults.js');

// 验证「是否显示」：可用 SNAPSHOT_DISABLE 指定要关掉的工位（逗号分隔），仅用于自测
const DISABLE = (process.env.SNAPSHOT_DISABLE || '').split(',').map((x) => x.trim()).filter(Boolean);
const CFG = DISABLE.length
  ? {
      ...DEFAULT_DASHBOARD_CONFIG,
      stations: DEFAULT_DASHBOARD_CONFIG.stations.map((s) =>
        DISABLE.includes(s.station) ? { ...s, enabled: false } : s,
      ),
    }
  : DEFAULT_DASHBOARD_CONFIG;
const stubConfig = { getForDashboard: async () => CFG };
const svc = new MesService(stubConfig);

const boards = process.argv.slice(2);
const targets = boards.length ? boards : ['all', 'burncal', 'zpcj', 'zscj', 'assembly'];
const out = {};
// 顺带把产线名称全表存进快照，预览页「工位维护」要展示
out.__lineNames = await svc.getLineNames();

for (const b of targets) {
  const t0 = Date.now();
  out[b] = await svc.getDashboard(b);
  console.log(b, 'ok', ((Date.now() - t0) / 1000).toFixed(1) + 's', 'stations', (out[b].groups || []).reduce((n, g) => n + g.stations.length, 0));
}
fsWrite(out);
function fsWrite(data) {
  const fsn = require('node:fs');
  let merged = data;
  try {
    const prev = JSON.parse(fsn.readFileSync('.cache/preview-data.json', 'utf8'));
    merged = { ...prev, ...data };
  } catch {}
  fsn.writeFileSync('.cache/preview-data.json', JSON.stringify(merged));
  console.log('written .cache/preview-data.json', (JSON.stringify(merged).length / 1024).toFixed(0) + 'KB', 'boards:', Object.keys(merged).join(','));
}
