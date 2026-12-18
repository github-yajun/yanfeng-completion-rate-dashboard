/**
 * 拉取飞书多维表格「产线状态上报」的停机数据，落盘为本地缓存供看板服务读取。
 * 用法：node scripts/fetch-line-status.mjs
 * 依赖：本机已登录的 lark-cli（仅本地预览/审核用；线上请改走开放接口，见 README）。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const BASE_TOKEN = process.env.LINE_STATUS_BASE_TOKEN || 'YVnEbPAHNalV4Nsxqj9cqhS3njR';
const TABLE_ID = process.env.LINE_STATUS_TABLE_ID || 'tbl04AOzxkpC7bBs';
const OUT = path.resolve('.cache/line-status.json');

const tmpRel = '.cache/_line-status.ndjson';
const tmp = path.resolve(tmpRel);
fs.mkdirSync('.cache', { recursive: true });

const CLI = process.env.LARK_CLI || 'lark-cli';
const args = [
  'base', '+record-list',
  '--base-token', BASE_TOKEN,
  '--table-id', TABLE_ID,
  '--page-size', '2000',
  '--format', 'ndjson',
  '--output', tmpRel,
  '--as', 'user',
];
// Windows 下 lark-cli 是 .cmd 包装，直接 execFile 会 EINVAL，统一走 shell 执行
const cmd = [CLI, ...args].map((a) => (/[\s"']/.test(a) ? `"${a}"` : a)).join(' ');
const LOCAL_NDJSON = process.env.LINE_STATUS_FROM_NDJSON;
if (LOCAL_NDJSON) {
  fs.copyFileSync(LOCAL_NDJSON, tmp);
} else {
  execFileSync(process.platform === 'win32' ? 'bash' : 'sh', ['-lc', cmd], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}

const rows = fs
  .readFileSync(tmp, 'utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l));

const pick = (v) => {
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'object' && x ? x.text ?? x.name ?? '' : String(x))).join('/');
  if (v && typeof v === 'object') return v.text ?? v.name ?? '';
  return v ?? '';
};

const out = rows.map((r) => ({
  line: String(pick(r['产线']) || '').trim(),
  down: String(pick(r['是否停机']) || '').trim() === '是',
  reason: String(pick(r['停机原因']) || '').trim(),
  type: String(pick(r['问题类型']) || '').trim(),
  startAt: pick(r['开始时间']) || null,
  endAt: pick(r['结束时间']) || null,
  impact: pick(r['影响人数']),
  reporter: pick(r['工作人员']),
  // 记录时间：优先专用「记录时间」字段，其次系统「创建时间」；都没有时回落到「开始时间」
  recordAt: pick(r['记录时间']) || pick(r['创建时间']) || pick(r['开始时间']) || null,
  recordId: r.record_id,
}));

fs.writeFileSync(OUT, JSON.stringify({ fetchedAt: new Date().toISOString(), rows: out }, null, 1));
fs.unlinkSync(tmp);
console.log(`written ${OUT} rows=${out.length} lines=${new Set(out.map((r) => r.line).filter(Boolean)).size}`);
