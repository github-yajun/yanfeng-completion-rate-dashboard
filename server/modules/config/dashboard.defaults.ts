/**
 * 看板默认配置（车间 / 工序 / 工位 / 合格率阈值）。
 * 这里是「出厂默认值」：配置页保存过的数据会覆盖它，但结构不变。
 * 原先是 dashboard/mes.service.ts 内的硬编码常量，抽出来便于配置化与持久化。
 */
import type {
  DashboardConfig,
  CraftConfig,
  RestProfileConfig,
  SectionConfig,
} from '../../../shared/dashboard-config';
import { SOP_OWNER_SEED } from './sop-owner.seed';
import { DEFAULT_LINE_LEADERS } from './line-leaders.defaults';


/** 工序标识（同时作为前端分组的 key）；改为 string 以支持配置页新增工序 */
export type Craft = string;

/** 看板标识：all = 全部工序（首页），assembly = 自动装配线 & 焊接，burncal = 烧录 & 标定，zpcj = 装配车间 */
export type BoardKey = 'all' | 'assembly' | 'burncal' | 'zpcj' | 'zscj';

/** 工位定义：[工位代码, 产线代码]。用数组而非对象，因为装配车间存在同一工位代码挂多条产线的情况（如 ZP010） */
export type StationDef = [station: string, line: string];

export interface GroupDef {
  key: Craft;
  label: string;
  stations: StationDef[];
}

/** 各工序的工位清单：全系统唯一来源，看板只做组合 */
export const STATIONS: Record<Craft, StationDef[]> = {
  auto: [
    ['FCTZDFB3', 'L13C108A'],
    ['FCTZDFB4', 'L13C108B'],
    ['FCTZDFB6', 'L13C108C'],
    ['FCTZDFB7', 'L13C108D'],
    ['FCTZDFB8', 'L13C108E'],
    ['FCTZDFB9', 'L13C108F'],
  ],
  weld: [
    ['SGHJ001', 'L17C108HJA'],
    ['SMTHJ007', 'L09C108F'],
    ['SMTHJ-010', 'L09C108V'],
    ['SMTHJ-008', 'L09C108S'],
  ],
  burn: [
    ['SMTS001', 'L11C108A'],
    ['SMTS002', 'L11C108B'],
    ['SMTS003', 'L11C108C'],
    ['SMTS004', 'L11C108D'],
    ['SMTS005', 'L11C108E'],
    ['SMTS006', 'L11C108H'],
  ],
  cal: [
    ['SMTB001', 'L12C108A'],
    ['SMTB002', 'L12C108B'],
    ['SMTB003', 'L12C108C'],
    ['SMTB004', 'L12C108D'],
    ['SMTB005', 'L12C108E'],
    ['SMTB006', 'L12C108F'],
    ['SMTB007', 'L12C108G'],
    ['SMTB008', 'L12C108H'],
    ['SMTB009', 'L12C108I'],
    ['SMTB010', 'L12C108J'],
    ['SMTB011', 'L12C108K'],
    ['SMTB012', 'L12C108L'],
    ['SMTB013', 'L12C108M'],
    ['SMTB014', 'L12C108S'],
    ['SMTB015', 'L12C108O'],
    ['SMTB016', 'L12C108P'],
    ['SMTB017', 'L12C108W'],
    ['SMTB018', 'L12C108X'],
    ['SMTB019', 'L12C108Y'],
    ['SMTB020', 'L12C108Z'],
    ['SMTB021', 'L12C108AJ'],
    ['SMTB022', 'L12C108AK'],
    ['SMTB023', 'L12C108AL'],
    ['SMTB024', 'L12C108AM'],
  ],
  hj: [
    ['HJ024', 'L03C108B'],
    ['HJ014', 'L03C108A'],
    ['HJ023', 'L01C108L'],
    ['HJ022', 'L01C108K'],
    ['HJ021', 'L01C108J'],
    ['HJ020', 'L01C108I'],
    ['HJ018', 'L01C108G'],
    ['HJ016', 'L01C108F'],
    ['HJ013', 'L01C108E'],
    ['HJ008', 'L01C108D'],
    ['HJ003', 'L01C108C'],
    ['HJ001', 'L01C108A'],
  ],
  hzj: [
    ['YHCJ-L-FC', 'L17C108BE'],
    ['F1L_HZJDGBZDTM', 'L12C108Q'],
    ['D01_HZJZTHJSB', 'L09C108I'],
    ['F1L_HZJZTHJSB', 'L09C108G'],
  ],
  dhlh: [
    ['LH_03', 'L17C108CN'],
    ['LH_02', 'L17C108CM'],
    ['LH_01', 'L17C108CL'],
  ],
  qt: [
    ['ITO002&4', 'O04C108A'],
    ['TP001', 'O03C108A'],
    ['DT001', 'L20C108A'],
    ['BD001', 'L12C108N'],
  ],
  xxcs: [
    ['EOL034', 'L28C108Z'],
    ['EOL033', 'L28C108Y'],
    ['EOL032', 'L28C108X'],
    ['EOL031', 'L28C108W'],
    ['EOL027', 'L28C108V'],
    ['EOL026', 'L28C108U'],
    ['EOL025', 'L28C108T'],
    ['EOL024', 'L28C108S'],
    ['EOL023', 'L28C108R'],
    ['EOL022', 'L28C108Q'],
    ['EOL021', 'L28C108P'],
    ['EOL020', 'L28C108O'],
    ['EOL018', 'L28C108N'],
    ['EOL017', 'L28C108M'],
    ['EOL016', 'L28C108L'],
    ['EOL015', 'L28C108K'],
    ['EOL011', 'L28C108I'],
    ['EOL010', 'L28C108H'],
    ['EOL009', 'L28C108G'],
    ['EOL008', 'L28C108F'],
    ['EOL007', 'L28C108E'],
    ['EOL090', 'L28C108DE'],
    ['EOL089', 'L28C108DD'],
    ['EOL006', 'L28C108D'],
    ['EOL096', 'L28C108CZ'],
    ['EOL095', 'L28C108CY'],
    ['EOL094', 'L28C108CX'],
    ['EOL093', 'L28C108CV'],
    ['EOL080', 'L28C108CU'],
    ['EOL091', 'L28C108CT'],
    ['EOL092', 'L28C108CE'],
    ['EOL002', 'L28C108CB'],
    ['EOL083', 'L28C108BY'],
    ['EOL082', 'L28C108BQ'],
    ['EOL088', 'L28C108BP'],
    ['EOL078', 'L28C108BL'],
    ['EOL076', 'L28C108BJ'],
    ['EOL075', 'L28C108BI'],
    ['EOL074', 'L28C108BH'],
    ['EOL073', 'L28C108BG'],
    ['EOL071', 'L28C108BE'],
    ['EOL070', 'L28C108BD'],
    ['EOL068', 'L28C108BB'],
    ['EOL066', 'L28C108AZ'],
    ['EOL065', 'L28C108AY'],
    ['EOL064', 'L28C108AX'],
    ['EOL060', 'L28C108AT'],
    ['EOL059', 'L28C108AS'],
    ['EOL055', 'L28C108AO'],
    ['EOL053', 'L28C108AN'],
    ['EOL052', 'L28C108AM'],
    ['EOL051', 'L28C108AL'],
    ['EOL050', 'L28C108AK'],
    ['EOL049', 'L28C108AJ'],
    ['EOL048', 'L28C108AI'],
    ['EOL047', 'L28C108AH'],
    ['EOL045', 'L28C108AG'],
    ['EOL044', 'L28C108AF'],
    ['EOL043', 'L28C108AE'],
    ['EOL041', 'L28C108AD'],
    ['EOL040', 'L28C108AC'],
    ['EOL039', 'L28C108AB'],
    ['EOL035', 'L28C108AA'],
    ['EOLX07', 'L17C108Z'],
    ['EOL_X03', 'L17C108X'],
    ['EOLX08', 'L17C108VAA'],
    ['EOLX03', 'L17C108V'],
    ['EOLX22', 'L17C108CR'],
    ['EOLX21', 'L17C108CQ'],
    ['EOLX20', 'L17C108CP'],
    ['EOLX19', 'L17C108CK'],
    ['EOLX18', 'L17C108CJ'],
    ['EOLX17', 'L17C108CI'],
    ['EOLX16', 'L17C108CH'],
    ['EOLX15', 'L17C108CG'],
    ['EOLX14', 'L17C108CF'],
    ['EOLX13', 'L17C108CE'],
    ['EOLX12', 'L17C108CD'],
    ['EOLX11', 'L17C108CC'],
    ['EOLX09', 'L17C108AW'],
    ['EOLX06', 'L17C108AE'],
    ['EOLX05', 'L17C108AD'],
    ['EOLX04', 'L17C108AC'],
    ['EOLX02', 'L17C108AB'],
    ['EOLX01', 'L17C108AA'],
  ],
  zp: [
    ['ZP027', 'L22C108B'],
    ['ZP012', 'L22C108A'],
    ['BMWZP', 'L19C108J'],
    ['ZP015', 'L19C108D'],
    ['ZP016', 'L19C108E'],
    ['ZP017', 'L19C108F'],
    ['ZP018', 'L19C108G'],
    ['ZP009', 'L19C108C'],
    ['ZP008', 'L19C108B'],
    ['ZP007', 'L19C108A'],
    ['ZP-020-L', 'L17C108S'],
    ['ZP014', 'L17C108R'],
    ['ZP010', 'L17C108Q'],
    ['ZP024', 'L17C108P'],
    ['ZP023', 'L17C108O'],
    ['ZP022', 'L17C108N'],
    ['ZP021', 'L17C108M'],
    ['ZP020', 'L17C108L'],
    ['ZP_JHA2', 'L17C108JHA1'],
    ['ZP010', 'L17C108J'],
    ['ZP009', 'L17C108I'],
    ['ZP008', 'L17C108H'],
    ['ZP007', 'L17C108G'],
    ['ZP006', 'L17C108F'],
    ['ZP005', 'L17C108E'],
    ['ZP004', 'L17C108D'],
    ['ZP003', 'L17C108C'],
    ['ZP031', 'L17C108BY'],
    ['ZP001', 'L17C108BA'],
    ['ZP002', 'L17C108B'],
    ['ZP001', 'L17C108A'],
    ['ZP013', 'L08C108ZP'],
    ['ZP014', 'L01C108B'],
  ],
  zs1: [
    ['HT150T', 'I02C108A'],
    ['HT190T', 'I04C108A'],
    ['DE210T', 'I06C108A'],
    ['FNK_220TA', 'I07C108A'],
    ['FNK_220TB', 'I07C108C'],
    ['FNK_220TC', 'I07C108B'],
    ['FNK_220TD', 'I07C108D'],
    ['FNK_220TE', 'I07C108E'],
    ['FNK_220TF', 'I07C108F'],
    ['EN350T', 'I09C108A'],
    ['HT450TB', 'I13C108B'],
    ['HT470TA', 'I14C108A'],
    ['HT650TC', 'I16C108C'],
    ['EN650TA', 'I16C108B'],
    ['EN650TB', 'I16C108A'],
    ['EN700TA WPX', 'I18C108A'],
    ['EN700TB WPX', 'I18C108B'],
    ['HT450TA', 'I13C108A'],
    ['HT360TA', 'I10C108A'],
    ['HT300TA', 'I26C108A'],
    ['HT300TB', 'I26C108B'],
  ],
  zs2: [
    ['EOL085', 'L28C108CR'],
    ['EOL086', 'L28C108CQ'],
    ['HJ-017', 'L02C108A'],
  ],
};

export const CRAFT_LABELS: Record<Craft, string> = {
  auto: '自动装配线',
  weld: '焊接',
  burn: '烧录',
  cal: '标定',
  hj: '灯板焊接',
  hzj: '化妆镜',
  dhlh: '点亮老化',
  qt: '其他',
  xxcs: '下线测试',
  zp: '总成装配',
  zs1: '一楼注塑',
  zs2: '一楼装配',
};

export const group = (key: Craft): GroupDef => ({ key, label: CRAFT_LABELS[key], stations: STATIONS[key] });

/**
 * 看板注册表：每个看板 = 副标题（可为空，即不显示副标题）+ 若干工序分组。
 * 新增一块看板只需在此加一项，前后端无需改结构。
 */
export const BOARDS: Record<BoardKey, { subtitle: string; groups: GroupDef[] }> = {
  // 首页：全部 12 道工序（烧录 → 标定 → 焊接 → 自动装配线 → 装配车间 6 组 → 注塑车间 2 组），不显示副标题
  all: {
    subtitle: '',
    groups: [
      group('burn'),
      group('cal'),
      group('weld'),
      group('auto'),
      group('hj'),
      group('hzj'),
      group('dhlh'),
      group('qt'),
      group('xxcs'),
      group('zp'),
      group('zs1'),
      group('zs2'),
    ],
  },
  assembly: {
    subtitle: '自动装配线 & 焊接',
    groups: [group('auto'), group('weld')],
  },
  burncal: {
    subtitle: '烧录 & 标定',
    groups: [group('burn'), group('cal')],
  },
  // 装配车间：六道工序，副标题为「装配车间」
  zpcj: {
    subtitle: '装配车间',
    groups: [group('hj'), group('hzj'), group('dhlh'), group('qt'), group('xxcs'), group('zp')],
  },
  // 注塑车间：一楼注塑 + 一楼装配，副标题为「注塑车间」
  zscj: {
    subtitle: '注塑车间',
    groups: [group('zs1'), group('zs2')],
  },
};

/**
 * 车间级汇总：把若干工序分组合并成一个「车间」口径的指标卡。
 * 口径与工序分组一致——计划/完成/可疑品分别求和后再算比率（按完成数加权），
 * 不是各工序完成率的算术平均。目前只有首页需要车间卡片。
 */
export interface SectionDef {
  key: string;
  label: string;
  groups: Craft[];
}

export const SECTIONS: Record<BoardKey, SectionDef[]> = {
  all: [
    { key: 'zpcj', label: '装配车间', groups: ['hj', 'hzj', 'dhlh', 'qt', 'xxcs', 'zp'] },
    { key: 'zscj', label: '注塑车间', groups: ['zs1', 'zs2'] },
    { key: 'assembly', label: 'SMT装配车间', groups: ['auto', 'weld'] },
    { key: 'burncal', label: '烧录&标定车间', groups: ['burn', 'cal'] },
  ],
  assembly: [],
  burncal: [],
  zpcj: [],
  zscj: [],
};

export const BOARD_KEYS = Object.keys(BOARDS) as BoardKey[];

export function normalizeBoard(v?: string): BoardKey {
  if (v === 'assembly' || v === 'burncal' || v === 'zpcj' || v === 'zscj') return v;
  return 'all';
}

/** 默认合格率阈值（按工序 key）：与原前端 PASS_RULES 完全一致 */
export const DEFAULT_PASS_RULES: Record<string, { red: number; green: number; greenStrict?: boolean }> = {
  overall: { red: 0.95, green: 0.98 },
  burn: { red: 0.98, green: 0.99, greenStrict: true },
  cal: { red: 0.98, green: 0.99, greenStrict: true },
  weld: { red: 0.95, green: 0.98 },
  auto: { red: 0.8, green: 0.9 },
  hj: { red: 0.95, green: 0.98 },
  hzj: { red: 0.95, green: 0.98 },
  dhlh: { red: 0.95, green: 0.98 },
  qt: { red: 0.95, green: 0.98 },
  xxcs: { red: 0.95, green: 0.98 },
  zp: { red: 0.95, green: 0.98 },
  zs1: { red: 0.8, green: 0.9 },
  zs2: { red: 0.95, green: 0.98 },
  assembly: { red: 0.95, green: 0.98 },
  zpcj: { red: 0.95, green: 0.98 },
  burncal: { red: 0.98, green: 0.99, greenStrict: true },
};

/** 默认休息制度：标准（白/夜各 5 段共 90min，净 630min）与无休息（净 720min） */
export const DEFAULT_REST_PROFILES: RestProfileConfig[] = [
  { key: 'none', label: '无休息', day: [], night: [] },
  {
    key: 'standard',
    label: '标准休息',
    day: [
      [0, 15],
      [135, 150],
      [270, 300],
      [495, 510],
      [705, 720],
    ],
    night: [
      [0, 15],
      [135, 150],
      [270, 300],
      [495, 510],
      [705, 720],
    ],
  },
];

/** 工序的休息制度（默认只有一楼注塑不休息） */
const REST_OF: Record<string, 'standard' | 'none'> = { zs1: 'none' };

/** 工序 → 出现在哪些看板（由 BOARDS 反推，避免两处维护） */
const BOARDS_OF: Record<string, BoardKey[]> = {};
BOARD_KEYS.forEach((b) => {
  BOARDS[b].groups.forEach((g) => {
    if (!BOARDS_OF[g.key]) BOARDS_OF[g.key] = [];
    if (!BOARDS_OF[g.key].includes(b)) BOARDS_OF[g.key].push(b);
  });
});

/** 车间 → 出现在哪些看板 */
const SECTION_BOARDS: Record<string, BoardKey[]> = {};
BOARD_KEYS.forEach((b) => {
  SECTIONS[b].forEach((sec) => {
    if (!SECTION_BOARDS[sec.key]) SECTION_BOARDS[sec.key] = [];
    if (!SECTION_BOARDS[sec.key].includes(b)) SECTION_BOARDS[sec.key].push(b);
  });
});

/** 车间定义并集（顺序取首次出现） */
const SECTION_UNION: SectionDef[] = [];
BOARD_KEYS.forEach((b) => {
  SECTIONS[b].forEach((sec) => {
    if (!SECTION_UNION.some((x) => x.key === sec.key)) SECTION_UNION.push(sec);
  });
});

/** 工序展示顺序：以首页（all）的排列为准，未列入的追加在后 */
const CRAFT_ORDER: string[] = [
  ...BOARDS.all.groups.map((g) => g.key),
  ...Object.keys(CRAFT_LABELS).filter((k) => !BOARDS.all.groups.some((g) => g.key === k)),
];

/** 出厂默认配置：配置页没有保存过数据时使用 */
export const DEFAULT_DASHBOARD_CONFIG: DashboardConfig = {
  boards: BOARD_KEYS.reduce(
    (acc, b) => {
      acc[b] = { subtitle: BOARDS[b].subtitle };
      return acc;
    },
    {} as DashboardConfig['boards'],
  ),
  crafts: CRAFT_ORDER.map<CraftConfig>((k) => {
    const rule = DEFAULT_PASS_RULES[k] ?? { red: 0.95, green: 0.98 };
    return {
      key: k,
      label: CRAFT_LABELS[k],
      rest: REST_OF[k] ?? 'standard',
      passRed: rule.red,
      passGreen: rule.green,
      greenStrict: rule.greenStrict ?? false,
      boards: BOARDS_OF[k] ?? [],
    };
  }),
  sections: SECTION_UNION.map<SectionConfig>((sec) => ({
    key: sec.key,
    label: sec.label,
    crafts: [...sec.groups],
    boards: SECTION_BOARDS[sec.key] ?? [],
  })),
  stations: Object.entries(STATIONS).flatMap(([craft, list]) =>
    list.map(([station, line]) => ({ craft, station, line })),
  ),
  owners: SOP_OWNER_SEED.map((o) => ({ project: o.project, part: o.part, desc: o.desc, owner: o.owner })),
  leaders: DEFAULT_LINE_LEADERS,
  restProfiles: DEFAULT_REST_PROFILES,
  // 空名单：第一个打开配置页的人自动成为管理员（见 ConfigPermissionService）
  // 出厂名单：与当前维护人员一致；后续在配置页「权限管理」里增删
  permissions: {
    members: [
      { userId: '1798917196525587', name: 'Cao Hui (Jim.Suzhou.CN)', level: 'read', tabs: ['section', 'craft', 'station', 'rest', 'owner'] },
      { userId: '1798916922377366', name: 'Ze.Xianghe (Shanghai.CN)', level: 'edit', tabs: ['section', 'craft', 'station', 'rest', 'owner'] },
      { userId: '186963185259393', name: 'Wang Chao (Suzhou.CN)', level: 'edit', tabs: ['section', 'craft', 'station', 'rest', 'owner'] },
      { userId: '178939236890762', name: 'Jiang Wei04 (Shanghai.CN)', level: 'edit', tabs: ['section', 'craft', 'station', 'rest', 'owner'] },
      { userId: '178917572742235', name: 'Zeng Xin (Shanghai.CN)', level: 'edit', tabs: ['section', 'craft', 'station', 'rest', 'owner'] },
      { userId: '185169368315468', name: 'Zhang Zheng (Suzhou.CN)', level: 'edit', tabs: ['section', 'craft', 'station', 'rest', 'owner'] },
      { userId: '185791466291044', name: 'Ding Fei (Jinfu.Suzhou.CN)', level: 'edit', tabs: ['section', 'craft', 'station', 'rest', 'owner'] },
      { userId: '185893083817034', name: 'Tang Ruiyu (Suzhou.CN)', level: 'edit', tabs: ['section', 'craft', 'station', 'rest', 'owner'] },
      { userId: '1798918340932666', name: 'Chen Yayun (chenyayun.Shanghai.CN)', level: 'manage', tabs: ['section', 'craft', 'station', 'rest', 'owner'] },
    ],
  },
};
