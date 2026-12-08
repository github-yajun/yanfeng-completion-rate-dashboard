import { Injectable, Logger } from '@nestjs/common';

/**
 * MES 直连服务（基于实测 HTTP 协议，绕开 Linux ELF 二进制）
 *
 * 协议（2026-12-02 实测通过）：
 *  - 登录：GET /impp/white/auth/login?loginName=&loginPwd=  header login-platform:10
 *          返回 resultObject.token；业务请求只需 Cookie: userLoginSid=<token>
 *  - 工单：GET /mes/ext/mesWorkOrder/query  （计划开始时间口径 startTimeStart/endTimeEnd）
 *  - 产线：GET /mes/ext/mesWorkCenter/query （workCenterCode 前缀 LIKE，取 workCenterName）
 *  - 站点 https://1.94.190.109:86 自签证书，跳过校验
 */

const MES_BASE = 'https://1.94.190.109:86';
// 关键：MES 服务端对缺失 User-Agent 的请求返回「系统异常」，必须显式携带
const MES_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36 Edg/149.0.0.0';

/** 工序标识（同时作为前端分组的 key） */
type Craft =
  | 'auto'
  | 'weld'
  | 'burn'
  | 'cal'
  // 装配车间
  | 'hj'
  | 'hzj'
  | 'dhlh'
  | 'qt'
  | 'xxcs'
  | 'zp'
  // 注塑车间
  | 'zs1'
  | 'zs2';

/** 看板标识：all = 全部工序（首页），assembly = 自动装配线 & 焊接，burncal = 烧录 & 标定，zpcj = 装配车间 */
export type BoardKey = 'all' | 'assembly' | 'burncal' | 'zpcj' | 'zscj';

/** 工位定义：[工位代码, 产线代码]。用数组而非对象，因为装配车间存在同一工位代码挂多条产线的情况（如 ZP010） */
type StationDef = [station: string, line: string];

interface GroupDef {
  key: Craft;
  label: string;
  stations: StationDef[];
}

/** 各工序的工位清单：全系统唯一来源，看板只做组合 */
const STATIONS: Record<Craft, StationDef[]> = {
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

const CRAFT_LABELS: Record<Craft, string> = {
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

const group = (key: Craft): GroupDef => ({ key, label: CRAFT_LABELS[key], stations: STATIONS[key] });

/**
 * 看板注册表：每个看板 = 副标题（可为空，即不显示副标题）+ 若干工序分组。
 * 新增一块看板只需在此加一项，前后端无需改结构。
 */
const BOARDS: Record<BoardKey, { subtitle: string; groups: GroupDef[] }> = {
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
interface SectionDef {
  key: string;
  label: string;
  groups: Craft[];
}

const SECTIONS: Record<BoardKey, SectionDef[]> = {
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

// 筛除的产线/工位（用户要求）
const EXCLUDE_LINES = new Set(['L12C108AA']);
const EXCLUDE_STATIONS = new Set(['SMTFXSL', 'BD002']);

// 计入的工单状态：20 已发布 / 30 在加工 / 50 已完成；40 关闭不计
const VALID_STATUS = new Set([20, 30, 50]);

const STATUS_TEXT: Record<number, string> = { 20: '已发布', 30: '在加工', 40: '关闭', 50: '已完成' };

// 单工位最多回传的工单明细条数（防止 60 秒轮询响应过大）
const MAX_ORDERS_PER_STATION = 20;

// 班次休息时间：分钟区间 [起, 止)，自班次起点 06:30 / 18:30 起算；止为开区间（18:29:59 仍属休息）
// 早班 06:30:00–18:29:59：06:30:00–06:44:59 / 08:45:00–08:59:59 / 11:00:00–11:29:59 / 14:45:00–14:59:59 / 18:15:00–18:29:59
// 夜班 18:30:00–06:29:59：18:30:00–18:44:59 / 20:45:00–20:59:59 / 23:00:00–23:29:59 / 02:45:00–02:59:59 / 06:15:00–06:29:59
// 早/夜各 90min，净工作 630min
const DAY_REST = [[0, 15], [135, 150], [270, 300], [495, 510], [705, 720]];
const NIGHT_REST = [[0, 15], [135, 150], [270, 300], [495, 510], [705, 720]];
const NET_WORK_MIN = 630;

/**
 * 休息制度：不同工序的班中休息不同，但**班次窗口本身不变**
 * （早班 06:30–18:29:59、夜班 18:30–06:29:59，各 720min）。
 * 差异只影响「净工作时间」与由此算出的基准完成率：
 *  - standard：两班各 5 段共 90min，净工作 630min（SMT、装配车间、一楼装配均按此）
 *  - none：注塑车间无休息，净工作 720min（同样时刻基准更高，即进度要求更快）
 */
interface RestProfile {
  day: number[][];
  night: number[][];
  netWorkMin: number;
}

const REST_STANDARD: RestProfile = { day: DAY_REST, night: NIGHT_REST, netWorkMin: NET_WORK_MIN };
const REST_NONE: RestProfile = { day: [], night: [], netWorkMin: 720 };

/** 按工序指定休息制度；未列出的工序一律「标准」 */
const CRAFT_REST: Partial<Record<Craft, RestProfile>> = {
  zs1: REST_NONE, // 一楼注塑：无休息时间
};

/**
 * 由「班次已过分钟数」算基准完成率（净工作分钟 ÷ 净工作总时长）。
 * 休息区间为左闭右开，与 elapsedMin 取交集后累加。
 */
function baseOf(elapsedMin: number, night: boolean, rest: RestProfile): number {
  const rests = night ? rest.night : rest.day;
  const restMin = rests.reduce(
    (s, [a, b]) => s + Math.max(0, Math.min(elapsedMin, b) - Math.max(0, a)),
    0,
  );
  const workMin = Math.max(0, elapsedMin - restMin);
  return workMin / rest.netWorkMin;
}

// 结果缓存 TTL：多屏/多标签同时观看时只打一次 MES。
// 装配车间单次需查 144 个产线（约 7 秒），40 秒缓存可让 60 秒轮询稳定复用同一次结果
const CACHE_MS = 40000;

// 烧录 / 标定的可疑品来自 SN 质检（/mes/ext/report/mesProduceSn/query）：
// qcStatus=20 表示该 SN 被质检判为可疑，按工单号查出的 totalCount 就是该工单的可疑数量。
// 请求只要 1 条记录（pageSize=1）就能拿到 totalCount，响应极小；
// 并发 12 路实测 12 个工单 240ms，当班烧录+标定合计约 20~30 张工单，增量约 0.3 秒。
const SN_QC_SUSPECT = '20';
const SN_CONCURRENCY = 12;
const SN_CACHE_MS = 40000;

interface WorkOrderRow {
  no: string;
  part: string;
  desc: string;
  plan: number;
  done: number;
  /** 可疑品数量（该工单 suspiciousPartQty） */
  suspect: number;
  status: string;
}

interface StationAgg {
  station: string;
  line: string;
  craft: Craft;
  desc: string;
  plan: number;
  done: number;
  rate: number;
  /** 可疑品数量（MES suspiciousPartQty 之和） */
  suspect: number;
  /** 合格率 = 1 - 可疑品数 / 完成数；完成数为 0 时为 null（无可判定的产出） */
  passRate: number | null;
  status: 'ok' | 'warn' | 'danger';
  orders: WorkOrderRow[];
  orderTotal: number;
}

type HealthStatus = 'ok' | 'warn' | 'danger';

/**
 * 合格率 = 1 - 可疑品数 / 完成数。
 * 完成数为 0 时无可判定产出，返回 null（前端显示「—」）；
 * 可疑品数异常大于完成数时下限收敛到 0，避免出现负合格率。
 */
function passRateOf(suspect: number, done: number): number | null {
  if (done <= 0) return null;
  return Math.max(0, Math.min(1, 1 - suspect / done));
}

/** 健康度：实时完成率 ÷ 基准完成率，<83% 红 / 83–90% 黄 / >90% 绿 */
function healthStatus(rate: number, base: number): HealthStatus {
  const h = base > 0 ? rate / base : 1;
  return h < 0.83 ? 'danger' : h <= 0.9 ? 'warn' : 'ok';
}

@Injectable()
export class MesService {
  private readonly logger = new Logger(MesService.name);
  private token = '';
  private tokenExpireAt = 0;
  private loginPromise: Promise<string> | null = null; // 登录去重：并发只发一次
  private lineNameCache = new Map<string, string>();
  private boardCache = new Map<BoardKey, { at: number; data: any }>();
  private boardInflight = new Map<BoardKey, Promise<any>>();
  // SN 可疑数量：按工单号缓存（与看板缓存同频），并做同键并发去重
  private snSuspectCache = new Map<string, { at: number; n: number }>();
  private snInflight = new Map<string, Promise<number>>();
  // SN 查询并发槽位（全局信号量）：实测单次约 150ms，12 路并发 12 个工单约 240ms
  private snActive = 0;
  private snQueue: (() => void)[] = [];

  private get loginName() {
    return process.env.YF_LOGIN_NAME || '';
  }
  private get loginPwd() {
    return process.env.YF_LOGIN_PWD || '';
  }
  private get organizeCode() {
    return process.env.YF_ORGANIZE_CODE || 'C108';
  }

  /**
   * 登录并缓存 token（TTL 50 分钟）。凭证只从环境变量读取，绝不写日志。
   */
  private async ensureLogin(): Promise<string> {
    const now = Date.now();
    if (this.token && now < this.tokenExpireAt) return this.token;
    // 已有登录在进行中：复用同一个 Promise，避免并发重复登录触发服务端限流
    if (this.loginPromise) return this.loginPromise;

    if (!this.loginName || !this.loginPwd) {
      throw new Error('MES 凭证未配置：请在妙搭环境变量设置 YF_LOGIN_NAME / YF_LOGIN_PWD');
    }

    this.loginPromise = (async () => {
      const data = await this.rawGet('/impp/white/auth/login', {
        loginName: this.loginName,
        loginPwd: this.loginPwd,
      }, { 'login-platform': '10' });
      if (!data.success || !data.resultObject?.token) {
        throw new Error(`MES 登录失败: ${data.msg || data.code || 'unknown'}`);
      }
      this.token = data.resultObject.token;
      this.tokenExpireAt = Date.now() + 50 * 60 * 1000;
      this.logger.log('MES 登录成功，token 已缓存 50 分钟');
      return this.token;
    })();

    try {
      return await this.loginPromise;
    } finally {
      this.loginPromise = null;
    }
  }

  /**
   * 用 node:https 直连（自签证书需在 agent 层跳过校验）。
   * 统一封装 GET，返回 JSON；extraHeaders 可注入登录 header 或 Cookie。
   */
  private async rawGet(
    path: string,
    params: Record<string, string>,
    extraHeaders: Record<string, string> = {},
  ): Promise<any> {
    const https = await import('https');
    const url = new URL(MES_BASE + path);
    Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));

    return new Promise((resolve, reject) => {
      const req = https.get(
        url.toString(),
        {
          headers: { Accept: 'application/json, text/plain, */*', 'User-Agent': MES_UA, ...extraHeaders },
          rejectUnauthorized: false, // 自签证书
        },
        (res) => {
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () => {
            try {
              resolve(JSON.parse(body));
            } catch {
              reject(new Error(`MES ${path} 响应非 JSON: ${body.slice(0, 120)}`));
            }
          });
        },
      );
      req.on('error', reject);
      req.setTimeout(20000, () => req.destroy(new Error('MES 请求超时')));
    });
  }

  /** 业务查询：自动带登录 Cookie */
  private async mesGet(path: string, params: Record<string, string>): Promise<any> {
    const token = await this.ensureLogin();
    return this.rawGet(path, params, { Cookie: `userLoginSid=${token}` });
  }

  /** 查询当班窗口（北京时间） */
  private shiftWindow(now: Date): { night: boolean; start: string; end: string; elapsedMin: number; base: number } {
    // 北京时间 = UTC+8
    const bj = new Date(now.getTime() + 8 * 60 * 60 * 1000);
    const h = bj.getUTCHours();
    const m = bj.getUTCMinutes();
    // 班次分界：早班 06:30–18:30（390–1110min），晚班 18:30–次日 06:30
    const t = h * 60 + m;
    const night = t >= 1110 || t < 390;
    const y = bj.getUTCFullYear();
    const mo = String(bj.getUTCMonth() + 1).padStart(2, '0');
    const d = String(bj.getUTCDate()).padStart(2, '0');
    const pad = (n: number) => String(n).padStart(2, '0');

    let start: string, end: string, elapsedMin: number;
    if (!night) {
      // 早班 06:30 - 18:30
      start = `${y}-${mo}-${d} 06:30:00`;
      end = `${y}-${mo}-${d} 18:30:00`;
      elapsedMin = Math.max(0, h * 60 + m - 390);
    } else {
      // 夜班 18:30 - 次日 06:30
      const startDay = h >= 18 ? new Date(bj.getTime()) : new Date(bj.getTime() - 24 * 60 * 60 * 1000);
      const sy = startDay.getUTCFullYear();
      const smo = String(startDay.getUTCMonth() + 1).padStart(2, '0');
      const sd = String(startDay.getUTCDate()).padStart(2, '0');
      const endDay = new Date(startDay.getTime() + 24 * 60 * 60 * 1000);
      const ey = endDay.getUTCFullYear();
      const emo = String(endDay.getUTCMonth() + 1).padStart(2, '0');
      const ed = String(endDay.getUTCDate()).padStart(2, '0');
      start = `${sy}-${smo}-${sd} 18:30:00`;
      end = `${ey}-${emo}-${ed} 06:30:00`;
      // 已过分钟：以 18:30 为起点（0 点前按 h>=18、0 点后按 h+24 折算到同一天）
      const mins = (h >= 18 ? h * 60 + m : (h + 24) * 60 + m) - 1110;
      elapsedMin = Math.max(0, mins);
    }

    // 基准按「标准休息制度」计算（页面上展示的班次基准、整体完成率健康度都用这个口径）；
    // 注塑等无休息工序在分组/工位层用 baseOf() 单独重算，见 buildDashboard
    const base = baseOf(elapsedMin, night, REST_STANDARD);
    return { night, start, end, elapsedMin, base };
  }

  /** 产线名称联查（带缓存） */
  private async lineName(line: string): Promise<string> {
    if (this.lineNameCache.has(line)) return this.lineNameCache.get(line)!;
    try {
      const data = await this.mesGet('/mes/ext/mesWorkCenter/query', {
        currentPage: '1',
        pageSize: '50',
        ascOrDesc: '2',
        isValid: '1',
        orderByParam: 'createDatetime',
        workCenterCode: line,
        areaCode: '',
        craftRouteType: '',
        centerType: '',
      });
      const rows = data.resultList || [];
      const exact = rows.find((r: any) => r.workCenterCode === line);
      const name = exact?.workCenterName || rows[0]?.workCenterName || '';
      this.lineNameCache.set(line, name);
      return name;
    } catch (e: any) {
      this.logger.warn(`产线 ${line} 名称联查失败: ${e.message}`);
      return '';
    }
  }

  /** 占用一个 SN 并发槽位（满了就排队） */
  private async acquireSnSlot(): Promise<void> {
    if (this.snActive < SN_CONCURRENCY) {
      this.snActive++;
      return;
    }
    // 排队等待；放行时配额直接转移给等待者，不经过先减后加，避免瞬间超发
    await new Promise<void>((resolve) => this.snQueue.push(resolve));
  }

  /** 释放槽位：有等待者就转交，否则归还配额 */
  private releaseSnSlot(): void {
    const next = this.snQueue.shift();
    if (next) {
      next();
      return;
    }
    this.snActive--;
  }

  /**
   * 单个工单的 SN 可疑数量（qcStatus=20 的条数）。
   * 带 40 秒缓存与同键并发去重：多屏/多块看板同时刷新时同一工单只查一次。
   * 查询失败直接抛出，由调用方按 0 兜底并告警——不因个别工单把整块看板打挂。
   */
  private async suspectCount(workOrderNo: string): Promise<number> {
    const hit = this.snSuspectCache.get(workOrderNo);
    if (hit && Date.now() - hit.at < SN_CACHE_MS) return hit.n;

    const running = this.snInflight.get(workOrderNo);
    if (running) return running;

    const task = (async () => {
      await this.acquireSnSlot();
      try {
        const data = await this.mesGet('/mes/ext/report/mesProduceSn/query', {
          isValid: '1',
          orderByParam: 'createDatetime',
          productSn: '',
          partNo: '',
          partName: '',
          snStatus: '',
          qcStatus: SN_QC_SUSPECT,
          printCount: '',
          printStatus: '',
          workCenterCode: '',
          workCellCode: '',
          custSn: '',
          organizeCode: this.organizeCode,
          createDateTimeStart: '',
          createDateTimeEnd: '',
          workOrderNo,
          currentPage: '1',
          pageSize: '1', // 只需要 totalCount
          ascOrDesc: '2',
        });
        if (typeof data?.totalCount !== 'number') {
          throw new Error(`返回缺少 totalCount（code=${data?.code} msg=${data?.msg ?? ''}）`);
        }
        const n = data.totalCount;
        this.snSuspectCache.set(workOrderNo, { at: Date.now(), n });
        return n;
      } finally {
        this.releaseSnSlot();
      }
    })().finally(() => this.snInflight.delete(workOrderNo));

    this.snInflight.set(workOrderNo, task);
    return task;
  }

  /** 查询某个工位的当班工单汇总 */
  private async queryStation(
    station: string,
    line: string,
    craft: Craft,
    win: { start: string; end: string; base: number },
  ): Promise<StationAgg | null> {
    const data = await this.mesGet('/mes/ext/mesWorkOrder/query', {
      currentPage: '1',
      pageSize: '500',
      organizeCode: this.organizeCode,
      ascOrDesc: '2',
      orderByParam: 'createDatetime',
      isValid: '1',
      buttonCode: '',
      comButtonCode: '',
      keyIds: '',
      workCenterCode: line,
      startTimeStart: win.start,
      endTimeEnd: win.end,
    });

    // 过滤规则（MES workCenterCode 是前缀匹配，必须再按返回行做精确过滤）：
    //  1) 产线代码必须精确等于目标产线，避免 L12C108A 命中 L12C108AA / L12C108AJ 等
    //  2) 排除用户指定产线
    //  3) 状态为已发布/在加工/已完成，isDeleted=1 视为已删除
    //  4) 备注含 COGI 的工单不计入
    const rows = (data.resultList || []).filter((r: any) => {
      const lineCode = String(r.workCenterCode || '').trim();
      if (lineCode !== line) return false;
      if (EXCLUDE_LINES.has(lineCode)) return false;
      if (!VALID_STATUS.has(r.workOrderStatus)) return false;
      if (r.isDeleted === 1) return false;
      if (String(r.remark || '').toUpperCase().includes('COGI')) return false;
      return true;
    });
    if (rows.length === 0) return null; // 无工单工位不显示

    // 可疑品来源：烧录 / 标定不走工单表的 suspiciousPartQty，改为按工单号查 SN 质检状态=20 的条数。
    // 实测工单表字段与实际质检结果经常不一致（例：工单 C1082026120400019 完成 4500、工单表可疑 0，
    // 但 SN 质检可疑 24 条），故这两道工序单独取数；其余工序仍用工单表字段。
    const useSnSuspect = craft === 'burn' || craft === 'cal';
    const suspectByNo = new Map<string, number>();
    if (useSnSuspect) {
      // 并发查询（全局信号量限流），单工单失败按 0 计并告警，不影响整块看板
      await Promise.all(
        rows.map(async (r: any) => {
          const no = String(r.workOrderNo || '').trim();
          if (!no) return;
          try {
            suspectByNo.set(no, await this.suspectCount(no));
          } catch (e: any) {
            this.logger.warn(`工单 ${no} SN 可疑查询失败: ${e.message}`);
            suspectByNo.set(no, 0);
          }
        }),
      );
    }
    const suspectOf = (r: any) => {
      const no = String(r.workOrderNo || '').trim();
      return useSnSuspect ? suspectByNo.get(no) ?? 0 : Number(r.suspiciousPartQty || 0);
    };

    let plan = 0;
    let done = 0;
    let suspect = 0;
    for (const r of rows) {
      plan += Number(r.qty || 0);
      done += Number(r.completeQty || 0);
      suspect += suspectOf(r);
    }
    if (plan <= 0) return null;

    const rate = done / plan;
    const desc = await this.lineName(line);

    // 工单明细：与汇总同口径（同一批过滤后的行），最多回传 20 条
    const orders: WorkOrderRow[] = rows.slice(0, MAX_ORDERS_PER_STATION).map((r: any) => ({
      no: String(r.workOrderNo || ''),
      part: String(r.partNo || ''),
      desc: String(r.partName || ''),
      plan: Number(r.qty || 0),
      done: Number(r.completeQty || 0),
      suspect: suspectOf(r),
      status: STATUS_TEXT[r.workOrderStatus] || String(r.workOrderStatus ?? ''),
    }));

    return {
      station,
      line,
      craft,
      desc,
      plan,
      done,
      rate,
      suspect,
      passRate: passRateOf(suspect, done),
      status: healthStatus(rate, win.base),
      orders,
      orderTotal: rows.length,
    };
  }

  /** 看板完整数据（带 25 秒缓存与并发去重） */
  async getDashboard(board: BoardKey): Promise<any> {
    const cached = this.boardCache.get(board);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.data;

    const inflight = this.boardInflight.get(board);
    if (inflight) return inflight;

    const task = this.buildDashboard(board)
      .then((data) => {
        this.boardCache.set(board, { at: Date.now(), data });
        return data;
      })
      .finally(() => this.boardInflight.delete(board));

    this.boardInflight.set(board, task);
    return task;
  }

  private async buildDashboard(board: BoardKey): Promise<any> {
    const def = BOARDS[board];
    const win = this.shiftWindow(new Date());

    // 各工序基准：休息制度不同 → 同一时刻基准不同（一楼注塑无休息，净工作 720min，基准更高）
    const baseByCraft = new Map<Craft, number>();
    def.groups.forEach((g) => {
      baseByCraft.set(g.key, baseOf(win.elapsedMin, win.night, CRAFT_REST[g.key] || REST_STANDARD));
    });
    const baseOfCraft = (k: Craft) => baseByCraft.get(k) ?? win.base;

    // 拍平成待查询工位列表，按批次并发（每批 6 个），避免 MES 服务端限流
    // 拍平成待查询工位列表；装配车间同一工位代码可能挂多条产线，故用「工位|产线」做聚合键
    const targets = def.groups.flatMap((g) =>
      g.stations
        .filter(([st, line]) => !EXCLUDE_STATIONS.has(st) && !EXCLUDE_LINES.has(line))
        .map(([st, line]) => ({ group: g.key, station: st, line, key: `${st}|${line}` })),
    );

    const agg = new Map<string, StationAgg>();
    // 每批 12 个：首页全量 184 个工位约 12~14 秒跑完，再大容易触发 MES 侧限流
    const BATCH = 12;
    for (let i = 0; i < targets.length; i += BATCH) {
      const batch = targets.slice(i, i + BATCH);
      const rows = await Promise.all(
        batch.map((t) =>
          this.queryStation(t.station, t.line, t.group, { ...win, base: baseOfCraft(t.group) }).catch((e: any) => {
            this.logger.warn(`工位 ${t.station} 查询失败: ${e.message}`);
            return null;
          }),
        ),
      );
      rows.forEach((r, idx) => {
        if (r) agg.set(batch[idx].key, r);
      });
    }

    const sum = (arr: StationAgg[]) => ({
      plan: arr.reduce((s, x) => s + x.plan, 0),
      done: arr.reduce((s, x) => s + x.done, 0),
      suspect: arr.reduce((s, x) => s + x.suspect, 0),
    });
    const rateOf = (o: { plan: number; done: number }) => (o.plan > 0 ? o.done / o.plan : 0);

    const groups = def.groups
      .map((g) => {
        const stations = g.stations
          .map(([st, line]) => agg.get(`${st}|${line}`))
          .filter(Boolean)
          .sort((a, b) => (a as StationAgg).rate - (b as StationAgg).rate) as StationAgg[];
        const s = sum(stations);
        const rate = rateOf(s);
        return {
          key: g.key,
          label: g.label,
          plan: s.plan,
          done: s.done,
          rate,
          // 合格率按完成数加权（可疑品合计 ÷ 完成合计），不是各工位合格率的平均数
          suspect: s.suspect,
          passRate: passRateOf(s.suspect, s.done),
          status: healthStatus(rate, baseOfCraft(g.key)),
          base: baseOfCraft(g.key),
          stations,
        };
      })
      .filter((g) => g.stations.length > 0); // 无工单的分组整组不渲染（避免只剩标题）

    const allStations = [...agg.values()];
    const all = sum(allStations);
    const overallRate = rateOf(all);

    // 车间汇总：只统计当班有数据的工序分组，全空的车间卡片不渲染
    const sections = (SECTIONS[board] || [])
      .map((sec) => {
        const picked = groups.filter((g) => sec.groups.includes(g.key as Craft));
        const t = sum(picked as unknown as StationAgg[]);
        const rate = rateOf(t);
        // 车间基准按成员工序的计划数加权：注塑车间含「无休息」的一楼注塑与「标准」的一楼装配，
        // 直接取某一条都不对，按 plan 加权后约等于占比最大的那一道工序
        const planSum = picked.reduce((s, g) => s + g.plan, 0);
        const secBase =
          planSum > 0
            ? picked.reduce((s, g) => s + g.plan * (g.base ?? win.base), 0) / planSum
            : win.base;
        return {
          key: sec.key,
          label: sec.label,
          plan: t.plan,
          done: t.done,
          rate,
          suspect: t.suspect,
          passRate: passRateOf(t.suspect, t.done),
          status: healthStatus(rate, secBase),
        };
      })
      .filter((sec) => sec.plan > 0 || sec.done > 0);

    // 北京时间展示
    const bj = new Date(Date.now() + 8 * 60 * 60 * 1000);
    const pad = (n: number) => String(n).padStart(2, '0');
    const dateText = `${bj.getUTCFullYear()}/${pad(bj.getUTCMonth() + 1)}/${pad(bj.getUTCDate())}`;
    const fetchTime = `${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}:${pad(bj.getUTCSeconds())}`;

    return {
      board,
      subtitle: def.subtitle,
      dateText,
      shift: win.night ? '晚班' : '早班',
      fetchTime,
      base: win.base,
      overall: {
        plan: all.plan,
        done: all.done,
        rate: overallRate,
        suspect: all.suspect,
        passRate: passRateOf(all.suspect, all.done),
        status: healthStatus(overallRate, win.base),
      },
      groups,
      sections,
    };
  }
}
