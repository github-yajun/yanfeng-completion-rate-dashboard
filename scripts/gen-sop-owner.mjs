/**
 * 从 SOP 分工表（xlsx，经 sheet-agent 读出的完整 Markdown 表）生成负责人种子数据。
 * 一次性脚本：node scripts/gen-sop-owner.mjs <md文件路径>
 * 生成结果写入 server/modules/config/sop-owner.seed.ts，运行时不再依赖 xlsx。
 */
import { readFileSync, writeFileSync } from 'node:fs';

const src = process.argv[2];
if (!src) {
  console.error('用法: node scripts/gen-sop-owner.mjs <markdown文件>');
  process.exit(1);
}

const text = readFileSync(src, 'utf8');
const lines = text.split(/\r?\n/);

/** @type {{part:string,project:string,owner:string,oem:string}[]} */
const rows = [];
let skipped = 0;

for (const line of lines) {
  if (!line.startsWith('| ')) continue;
  const cells = line
    .split('|')
    .slice(1, -1)
    .map((c) => c.replace(/\*\*/g, '').trim());
  if (cells.length !== 7) continue;
  const [no, oem, project, part, name, , owner] = cells;
  if (!/^\d+$/.test(no)) continue; // 跳过表头与分隔行
  if (!part || part === '(空)') { skipped++; continue; }
  // 件号形态：纯 ASCII、长度 ≥6（含 L946 / SGM458 这类纯数字件号与 Y0354988-01 这类字母件号）
  if (!/^[A-Za-z0-9][A-Za-z0-9.\-]*$/.test(part) || part.length < 6) { skipped++; continue; }
  if (!project || project.length > 20 || !owner || owner.length > 12 || /[，。；]/.test(owner)) {
    skipped++;
    continue;
  }
  rows.push({
    part: part.replace(/\s+/g, ''),
    project: project.replace(/\s+/g, ''),
    // 零件名称里的多余空格压成一个，保留原文
    desc: name.replace(/\s+/g, ' ').trim(),
    // 责任人单元格内有多人时用换行分隔，统一成 " / "
    owner: owner
      .split(/\s{2,}|\n|、|\//)
      .map((s) => s.trim())
      .filter(Boolean)
      .join(' / '),
    oem,
  });
}

const uniq = new Map();
let dup = 0;
for (const r of rows) {
  const k = r.part.toUpperCase();
  if (uniq.has(k)) { dup++; continue; }
  uniq.set(k, r);
}

const out = [...uniq.values()];
const body = out
  .map(
    (r) =>
      `  { part: ${JSON.stringify(r.part)}, project: ${JSON.stringify(r.project)}, desc: ${JSON.stringify(r.desc)}, owner: ${JSON.stringify(r.owner)} },`,
  )
  .join('\n');

const file = `/**
 * 自动生成，请勿手改。
 * 来源：SOP量产项目分工.xlsx（Sheet1 (2)，A1:F713）
 * 生成脚本：scripts/gen-sop-owner.mjs
 * 行数：${out.length}（源表 ${rows.length} 行，重复件号 ${dup} 条已去重）
 */
export interface SopOwnerSeed {
  /** 零件号，保留源表写法（匹配时再做归一化） */
  part: string;
  /** 项目 */
  project: string;
  /** 零件描述（源表 D 列「零件名称」） */
  desc: string;
  /** 负责人，多人时以 " / " 分隔 */
  owner: string;
}

export const SOP_OWNER_SEED: SopOwnerSeed[] = [
${body}
];
`;

writeFileSync('server/modules/config/sop-owner.seed.ts', file, 'utf8');
console.log(`生成 ${out.length} 条（源 ${rows.length} 行，去重 ${dup} 条，跳过空件号 ${skipped} 行）`);
console.log('重复件号示例：', [...rows.map((r) => r.part.toUpperCase())].filter((v, i, a) => a.indexOf(v) !== i).slice(0, 5).join(', '));
