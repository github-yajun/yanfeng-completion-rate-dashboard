/** 看板标识：all = 全部工序（首页），assembly = 自动装配线 & 焊接，burncal = 烧录 & 标定，zpcj = 装配车间，zscj = 注塑车间 */
export type BoardKey = 'all' | 'assembly' | 'burncal' | 'zpcj' | 'zscj';

export const BOARD_KEYS: BoardKey[] = ['all', 'assembly', 'burncal', 'zpcj', 'zscj'];

export const BOARD_LABELS: Record<BoardKey, string> = {
  all: '全部工序（首页）',
  assembly: 'SMT 装配（自动装配线 & 焊接）',
  burncal: '烧录 & 标定',
  zpcj: '装配车间',
  zscj: '注塑车间',
};

/** 工序（一道工艺，如「烧录」「灯板焊接」） */
export interface CraftConfig {
  key: string;
  label: string;
  /** 休息制度 key，指向 restProfiles 中的一项（默认 standard / none） */
  rest: string;
  /** 合格率 < passRed 判红 */
  passRed: number;
  /** 合格率 ≥ passGreen 判绿 */
  passGreen: number;
  /** true 表示「必须大于 passGreen 才绿」，等于时归黄（烧录/标定口径） */
  greenStrict?: boolean;
  /** 该工序出现在哪些看板 */
  boards: BoardKey[];
}

/** 车间（若干工序的汇总，用于车间级指标卡） */
export interface SectionConfig {
  key: string;
  label: string;
  /** 包含的工序 key */
  crafts: string[];
  /** 该车间卡片出现在哪些看板 */
  boards: BoardKey[];
}

/** 工位：一条「工位代码 + 产线代码」映射；同一工位代码可挂多条产线 */
export interface StationConfig {
  craft: string;
  station: string;
  line: string;
  /** 产线名称，来自 MES（mesWorkCenter/query），只读展示，不参与业务计算 */
  lineName?: string;
  /** 是否在看板显示；缺省视为 true（历史数据不需要迁移） */
  enabled?: boolean;
}

/** 休息制度：[起始分钟, 结束分钟]，相对班次开始时刻（班次共 720 分钟） */
export type RestSegments = [number, number][];

export interface RestProfileConfig {
  /** 制度 key，工序用 rest 字段引用 */
  key: string;
  /** 制度名称，如「标准休息」「无休息」 */
  label: string;
  /** 白班休息段（06:30 起算） */
  day: RestSegments;
  /** 夜班休息段（18:30 起算） */
  night: RestSegments;
}

/** 负责人：零件号 → 项目 + 负责人 */
export interface OwnerConfig {
  /** 项目 */
  project: string;
  /** 零件号（匹配键） */
  part: string;
  /** 零件描述，仅用于展示/核对，不参与匹配 */
  desc: string;
  /** 负责人，多人时以 " / " 分隔 */
  owner: string;
}

import type { MemberPerm } from './config-permission';

/** 看板默认配置的完整形态（配置页编辑的就是这一份） */
/** 班组长维护：一条产线一条记录（产线名称取 MES，不入库） */
export interface LineLeaderConfig {
  /** 产线代码（MES workCenterCode） */
  lineCode: string;
  /** 线别，如 A01 / B07 / F12 */
  level: string;
  /** 早班班组长 */
  dayLeader: string;
  /** 晚班班组长 */
  nightLeader: string;
}

export interface DashboardConfig {
  /** 每个看板的副标题 */
  boards: Record<BoardKey, { subtitle: string }>;
  crafts: CraftConfig[];
  sections: SectionConfig[];
  stations: StationConfig[];
  owners: OwnerConfig[];
  /** 休息制度清单，工序通过 rest 字段引用 key */
  restProfiles: RestProfileConfig[];
  /** 班组长维护清单（产线代码 / 线别 / 早班 / 晚班班组长） */
  leaders: LineLeaderConfig[];
  /** 配置页的授权名单（用户 + 级别 + 可访问标签页） */
  permissions: { members: MemberPerm[] };
}

export interface ConfigResponse {
  config: DashboardConfig;
  /** db = 读自数据库；default = 数据库不可用，正在用内置默认值 */
  storage: 'db' | 'default' | 'file';
  updatedAt: string | null;
  /** 出错时的原因，便于配置页提示 */
  message?: string;
}

/** 件号归一化：去空白、全角转半角、去尾部点/省略号、大写 */
export function normalizePart(raw: string): string {
  let s = String(raw ?? '');
  // 全角字符转半角（字母数字与常用符号）
  s = s.replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
  s = s.replace(/\u3000/g, ' ');
  s = s.replace(/\s+/g, '');
  s = s.replace(/[.。…]+$/g, '');
  return s.toUpperCase();
}

/** 去掉结尾的纯数字版本后缀（-01 / -2），字母后缀（-38M / -W24 / -CA）一律保留 */
export function basePart(raw: string): string {
  const s = normalizePart(raw);
  const m = /^(.*)-\d{1,2}$/.exec(s);
  return m ? m[1] : s;
}

export interface OwnerIndex {
  exact: Map<string, OwnerConfig>;
  /** 去版本号后的基号；只在表内唯一时才收录，避免一个基号对应多个颜色件时误判 */
  base: Map<string, OwnerConfig>;
}

/**
 * 建立负责人索引。匹配策略（用户口径：必须完全命中才显示，否则隐藏）：
 *  1) 完整件号精确相等 → 命中
 *  2) 去掉纯数字版本号后基号相等，且该基号在表中唯一 → 命中
 * 不做同前缀相邻件号的猜测匹配。
 */
export function buildOwnerIndex(owners: OwnerConfig[]): OwnerIndex {
  const exact = new Map<string, OwnerConfig>();
  const baseCount = new Map<string, number>();
  const baseFirst = new Map<string, OwnerConfig>();

  owners.forEach((o) => {
    const k = normalizePart(o.part);
    if (!k) return;
    if (!exact.has(k)) exact.set(k, o);
    const b = basePart(o.part);
    baseCount.set(b, (baseCount.get(b) ?? 0) + 1);
    if (!baseFirst.has(b)) baseFirst.set(b, o);
  });

  const base = new Map<string, OwnerConfig>();
  baseFirst.forEach((v, k) => {
    if ((baseCount.get(k) ?? 0) === 1) base.set(k, v);
  });

  return { exact, base };
}

/** ino: 按件号查负责人；未命中返回 null */
export function lookupOwner(index: OwnerIndex, partNo: string): OwnerConfig | null {
  const k = normalizePart(partNo);
  if (!k) return null;
  const hit = index.exact.get(k);
  if (hit) return hit;
  const b = basePart(partNo);
  return index.base.get(b) ?? null;
}
