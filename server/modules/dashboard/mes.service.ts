import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { promises as fsp } from 'node:fs';
import { join } from 'node:path';

/**
 * MES 直连服务（基于实测 HTTP 协议，绕开 Linux ELF 二进制）
 *
 * 协议（2026-12-02 实测通过）：
 *  - 登录：GET /impp/white/auth/login?loginName=&loginPwd=  header login-platform:10
 *          返回 resultObject.token；业务请求只需 Cookie: userLoginSid=<token>
 *  - 工单：GET /mes/ext/mesWorkOrder/query  （计划开始时间口径 startTimeStart/endTimeEnd）
 *  - 产线：GET /mes/ext/mesWorkCenter/query （workCenterCode 前缀 LIKE，取 workCenterName）
 *  - 站点默认 https://1.94.190.109:86（自签证书跳过校验），可通过环境变量 YF_MES_BASE 覆盖
 */

const DEFAULT_MES_BASE = 'https://1.94.190.109:86';

/**
 * MES 服务地址：优先读取环境变量 YF_MES_BASE，未配置时回落到默认地址。
 * 容错处理（控制台粘贴环境变量时的常见问题）：
 *  - 去掉首尾空白与成对引号（"https://..."、'https://...'）
 *  - 缺少协议头时自动补 https://（如 1.94.190.109:86）
 *  - 末尾多余的斜杠自动清理
 */
function mesBase(): string {
  let raw = String(process.env.YF_MES_BASE || '').trim();
  raw = raw.replace(/^["'`]+|["'`]+$/g, '').trim();
  if (!raw) return DEFAULT_MES_BASE;
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
  return raw.replace(/\/+$/, '');
}
// 关键：MES 服务端对缺失 User-Agent 的请求返回「系统异常」，必须显式携带
const MES_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36 Edg/149.0.0.0';

import {
  BOARD_KEYS,
  normalizeBoard,
  type BoardKey,
  type Craft,
  DEFAULT_DASHBOARD_CONFIG,
} from '../config/dashboard.defaults';
import { ConfigService } from '../config/config.service';
import {
  buildOwnerIndex,
  lookupOwner,
  type DashboardConfig,
  type OwnerIndex,
} from '../../../shared/dashboard-config';

export { BOARD_KEYS, normalizeBoard };
export type { BoardKey, Craft };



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
/** 班次总时长（早班 06:30–18:30、夜班 18:30–06:30，各 720 分钟） */
const SHIFT_MIN = 720;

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

/** 配置里的休息制度 → 计算用的 RestProfile；缺失时回退标准 */
function toRestProfile(p?: { day?: [number, number][]; night?: [number, number][] }): RestProfile {
  if (!p) return REST_STANDARD;
  const seg = (v?: [number, number][]) =>
    Array.isArray(v) ? v.filter((x) => Array.isArray(x) && x.length === 2).map(([a, b]) => [Number(a), Number(b)]) : [];
  const day = seg(p.day);
  const night = seg(p.night);
  const total = day.reduce((s, [a, b]) => s + Math.max(0, b - a), 0);
  return { day, night, netWorkMin: Math.max(1, SHIFT_MIN - total) };
}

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
  // 净工作总时长由休息段反推（班次固定 720 分钟），这样配置页改了休息段就自动生效
  const totalRest = rests.reduce((s, [a, b]) => s + Math.max(0, b - a), 0);
  const netWorkMin = Math.max(1, SHIFT_MIN - totalRest);
  const workMin = Math.max(0, elapsedMin - restMin);
  return workMin / netWorkMin;
}

// 结果缓存 TTL：多屏/多标签同时观看时只打一次 MES。
// 60 秒缓存：看板对 MES 的请求频次为 60 秒 / 次（新 MES 单请求约 1.2 秒，全厂构建约 42 秒）
const CACHE_MS = 60000;

// 烧录 / 标定的可疑品来自 SN 质检（/mes/ext/report/mesProduceSn/query）：
// qcStatus=20 表示该 SN 被质检判为可疑，按工单号查出的 totalCount 就是该工单的可疑数量。
// 请求只要 1 条记录（pageSize=1）就能拿到 totalCount，响应极小；
// 并发 12 路实测 12 个工单 240ms，当班烧录+标定合计约 20~30 张工单，增量约 0.3 秒。
const SN_QC_SUSPECT = '20';
const SN_CONCURRENCY = 12;
const SN_CACHE_MS = 60000;

interface WorkOrderRow {
  no: string;
  part: string;
  desc: string;
  plan: number;
  done: number;
  /** 可疑品数量（该工单 suspiciousPartQty） */
  suspect: number;
  status: string;
  /** 命中的项目；未命中为空串（前端据「是否全部为空」决定负责人列显示与否） */
  project: string;
  /** 命中的负责人；未命中为空串 */
  owner: string;
}

/** 工位卡片上的「项目：负责人」条目；空数组表示不显示该行 */
interface OwnerTagItem {
  project: string;
  owner: string;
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
  /** 卡片右下角「项目：负责人」；空数组表示该工位当班没有命中负责人，不渲染该行 */
  ownerTag: OwnerTagItem[];
  /** 延班生产中：当班无完成数、上一班 10 分钟内有报工时，整卡展示上一班数据 */
  handover?: boolean;
  /** 本卡工单中最后报工时间（modifyDatetime 最大值，毫秒；无工单为 0） */
  lastModifyMs?: number;
  /** 存在延班：本班次内该产线上班延班时长（毫秒，>0 表示上一班在本班开班后仍生产了这么久） */
  overrunMs?: number;
  /** 停机：来自「产线状态上报」多维表格，按产线代码精确命中 */
  down?: boolean;
  /** 停机原因（自由文本，可能较长） */
  downReason?: string;
  /** 问题类型（选择题，来自同一张表） */
  downType?: string;
  /** 本次刷新才转为停机（用于卡片显示「New! · 停机」，只出现一次） */
  downNew?: boolean;
  /** 停机起始时间（取表格「开始时间」，缺失时回落到记录时间） */
  downSince?: string;
  /** 当班停线、当班恢复时的累计停机分钟数（向上取整）；用于在「存在延班」位置显示「停机 N 分钟」 */
  downRecoveredMin?: number;
  /** 停机明细（同一产线当班停线记录），点击卡片时展示「停机详细」 */
  downRecords?: Array<{ reason: string; startAt: string; endAt: string; impact: string; reporter: string }>;
  /** 线别（来自班组长维护，按产线代码匹配；空串表示未维护，前端隐藏） */
  lineLevel: string;
  /** 当班班组长（早班取 dayLeader、晚班取 nightLeader；空串表示未维护，前端隐藏） */
  leader: string;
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

/**
 * 延班卡专用：按"整班完成率"的绝对阈值取色，不看班次进度基准。
 * <83% 红、83%~90% 黄、>90% 绿（与 healthStatus 的 base=1 结果一致，这里显式写死，避免以后动基准逻辑时误改）。
 */
function absoluteStatus(rate: number): HealthStatus {
  if (rate < 0.83) return 'danger';
  if (rate <= 0.9) return 'warn';
  return 'ok';
}

/**
 * 卡片上的「项目：负责人」：
 *  - 按项目聚合该工位当班的完成数，项目按完成数从大到小排序（主项目在前）；
 *  - 同一项目内的负责人去重后按出现顺序用 " / " 连接；
 *  - 全部未命中返回空数组，前端据此不渲染该行。
 */
function buildOwnerTag(orders: WorkOrderRow[]): OwnerTagItem[] {
  const byProject = new Map<string, { done: number; owners: Set<string> }>();
  orders.forEach((o) => {
    if (!o.project || !o.owner) return;
    const cur = byProject.get(o.project) ?? { done: 0, owners: new Set<string>() };
    cur.done += o.done;
    o.owner
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((p) => cur.owners.add(p));
    byProject.set(o.project, cur);
  });
  return [...byProject.entries()]
    .sort((a, b) => b[1].done - a[1].done)
    .map(([project, v]) => ({ project, owner: [...v.owners].join(' / ') }));
}

@Injectable()
export class MesService implements OnModuleInit {
  private readonly logger = new Logger(MesService.name);

  constructor(private readonly config: ConfigService) {}

  private token = '';
  private tokenExpireAt = 0;
  private loginPromise: Promise<string> | null = null; // 登录去重：并发只发一次
  private lineNameCache = new Map<string, string>();
  /** 上一班最后报工时间缓存：key = 产线|上一班起点，TTL 60s */
  private prevModifyCache = new Map<string, { at: number; ms: number }>();
  /**
   * 「产线状态上报」实时数据：优先走飞书开放接口（响应体 created_time 作为记录时间），
   * 每 15 秒刷新一次；本地无 LARK_APP_ID/SECRET 时回落到 .cache/line-status.json。
   */
  private lineStatusMapCache = new Map<string, any>();
  /** 同一产线的停机记录（按记录时间倒序），供「停机详细」浮层使用 */
  private lineStatusHistory = new Map<string, any[]>();
  private lineStatusAt = 0;
  /** 最近一次刷新用的数据源：lark=飞书接口，file=本地回落文件，none=两者都不可用 */
  private lineStatusSource: 'lark' | 'file' | 'none' = 'none';
  private lineStatusError = '';
  private lineStatusInflight: Promise<void> | null = null;
  private lineStatusTimer: NodeJS.Timeout | null = null;
  /** 上一轮各工位是否处于停机：key=station|line，用于识别「刚转为停机」 */
  private prevDownState = new Map<string, boolean>();
  /** 停机起始时间→现在 的累计生产数量缓存：key=产线|起始时间，TTL 60s */
  private prodQtyCache = new Map<string, { at: number; qty: number }>();
  // 产线代码 → 产线名称全表（配置页展示用），10 分钟缓存
  private lineNameAll: Record<string, string> = {};
  private lineNameAllAt = 0;
  private boardCache = new Map<BoardKey, { at: number; data: any }>();
  /** 上一次成功构建且非空的结果：MES 整体不可用时兜底返回，避免现场看到 0/0 */
  private lastGood = new Map<BoardKey, { at: number; data: any }>();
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
    const url = new URL(mesBase() + path);
    // 按环境变量里配置的协议选择 http / https 模块
    const lib = await import(url.protocol === 'http:' ? 'http' : 'https');
    Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));

    return new Promise((resolve, reject) => {
      const req = lib.get(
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
      req.setTimeout(12000, () => req.destroy(new Error('MES 请求超时')));
    });
  }

  /** 业务查询：自动带登录 Cookie */
  private async mesGet(path: string, params: Record<string, string>): Promise<any> {
    const token = await this.ensureLogin();
    return this.rawGet(path, params, { Cookie: `userLoginSid=${token}` });
  }

  /**
   * 上一班窗口：与当班首尾相接（各 12 小时）。
   * 只用于「延班生产中」判定，因此 base 取 1（不参与健康度降级）。
   */
  private prevWindow(now: Date): { night: boolean; start: string; end: string; elapsedMin: number; base: number } {
    const cur = this.shiftWindow(now);
    const fmt = (d: Date) => {
      const bj = new Date(d.getTime() + 8 * 60 * 60 * 1000);
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${bj.getUTCFullYear()}-${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())} ${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}:${pad(bj.getUTCSeconds())}`;
    };
    const startDate = new Date(`${cur.start.replace(' ', 'T')}+08:00`);
    const prevStart = new Date(startDate.getTime() - 12 * 60 * 60 * 1000);
    return {
      night: !cur.night,
      start: fmt(prevStart),
      end: cur.start,
      elapsedMin: 720,
      base: 1,
    };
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
  /** 一次拉全部产线名称（352 条约 200ms）；配置页「产线名称」列用 */
  async getLineNames(): Promise<Record<string, string>> {
    if (Object.keys(this.lineNameAll).length && Date.now() - this.lineNameAllAt < 10 * 60 * 1000) {
      return this.lineNameAll;
    }
    try {
      const data = await this.mesGet('/mes/ext/mesWorkCenter/query', {
        currentPage: '1',
        pageSize: '5000',
        ascOrDesc: '2',
        isValid: '1',
        orderByParam: 'createDatetime',
        workCenterCode: '',
        areaCode: '',
        craftRouteType: '',
        centerType: '',
      });
      const map: Record<string, string> = {};
      (data.resultList || []).forEach((r: any) => {
        const code = String(r.workCenterCode || '').trim();
        if (code) map[code] = String(r.workCenterName || '').trim();
      });
      if (Object.keys(map).length) {
        this.lineNameAll = map;
        this.lineNameAllAt = Date.now();
      }
      return this.lineNameAll;
    } catch (e: any) {
      this.logger.warn(`产线名称全表查询失败: ${e.message}`);
      return this.lineNameAll;
    }
  }

  private async lineName(line: string): Promise<string> {
    if (this.lineNameCache.has(line)) return this.lineNameCache.get(line)!;
    const known = this.lineNameAll[line];
    if (known) {
      this.lineNameCache.set(line, known);
      return known;
    }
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


  onModuleInit() {
    // 每 15 秒拉一次「产线状态上报」
    this.refreshLineStatus();
    this.lineStatusTimer = setInterval(() => void this.refreshLineStatus(), 15_000);
    if (typeof this.lineStatusTimer.unref === 'function') this.lineStatusTimer.unref();
  }

  private buildLineStatusMap(rows: any[]): Map<string, any> {
    const map = new Map<string, any>();
    for (const r of rows) {
      const line = String(r?.line ?? '').trim().toUpperCase();
      if (!line) continue;
      const ms = r.recordMs ?? this.parseMesTime(r.recordAt);
      const prev = map.get(line);
      if (!prev || ms > prev.recordMs) map.set(line, { ...r, line, recordMs: ms });
    }
    return map;
  }

  /** 毫秒时间戳 → 北京时间 'YYYY-MM-DD HH:mm:ss' */
  private bjString(ms: number): string {
    const d = new Date((ms || 0) + 8 * 60 * 60 * 1000);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  }

  /** 飞书 tenant_access_token（进程内缓存，提前 5 分钟过期） */
  private larkTokenCache: { token: string; exp: number } | null = null;

  private async larkToken(): Promise<string> {
    if (this.larkTokenCache && Date.now() < this.larkTokenCache.exp) return this.larkTokenCache.token;
    const appId = process.env.LARK_APP_ID || process.env.FEISHU_APP_ID;
    const appSecret = process.env.LARK_APP_SECRET || process.env.FEISHU_APP_SECRET;
    if (!appId || !appSecret) throw new Error('缺少飞书应用凭据（LARK_APP_ID/LARK_APP_SECRET 或 FEISHU_APP_ID/FEISHU_APP_SECRET）');
    const resp = await fetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    });
    const json: any = await resp.json();
    if (json?.code !== 0 || !json?.tenant_access_token) {
      throw new Error(`获取 tenant_access_token 失败：code=${json?.code} msg=${json?.msg}`);
    }
    this.larkTokenCache = { token: json.tenant_access_token, exp: Date.now() + Math.max(60, (json.expire ?? 7200) - 300) * 1000 };
    return this.larkTokenCache.token;
  }

  /**
   * 从飞书多维表格拉取「产线状态上报」。
   * 关键：必须带 automatic_fields=true，记录时间取响应体的 created_time（毫秒）。
   */
  private async fetchLineStatusFromLark(): Promise<any[] | null> {
    if (!(process.env.LARK_APP_ID || process.env.FEISHU_APP_ID)) return null;
    const appToken = process.env.LINE_STATUS_BASE_TOKEN || 'YVnEbPAHNalV4Nsxqj9cqhS3njR';
    const tableId = process.env.LINE_STATUS_TABLE_ID || 'tbl04AOzxkpC7bBs';
    const token = await this.larkToken();
    const rows: any[] = [];
    let pageToken = '';
    for (let i = 0; i < 20; i += 1) {
      const url = new URL(`https://open.feishu.cn/open-apis/bitable/v1/apps/${appToken}/tables/${tableId}/records`);
      url.searchParams.set('page_size', '500');
      url.searchParams.set('automatic_fields', 'true');
      if (pageToken) url.searchParams.set('page_token', pageToken);
      const resp = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      const json: any = await resp.json();
      if (json?.code !== 0) throw new Error(`读取多维表格失败：code=${json?.code} msg=${json?.msg}`);
      const items: any[] = json?.data?.items ?? [];
      items.forEach((it) => {
        const f = it?.fields ?? {};
        const pick = (v: any): string => {
          if (Array.isArray(v)) return v.map((x: any) => (x && typeof x === 'object' ? x.text ?? x.name ?? '' : String(x))).join('/');
          if (v && typeof v === 'object') return v.text ?? v.name ?? '';
          return v == null ? '' : String(v);
        };
        const startRaw = f['开始时间'];
        const endRaw = f['结束时间'];
        const createdMs = Number(it?.created_time ?? 0) || 0;
        rows.push({
          line: pick(f['产线']).trim(),
          down: pick(f['是否停机']).trim() === '是',
          reason: pick(f['停机原因']).trim(),
          type: pick(f['问题类型']).trim(),
          // 日期字段接口返回毫秒时间戳，统一转成北京时间字符串
          startAt: typeof startRaw === 'number' ? this.bjString(startRaw) : pick(startRaw) || null,
          // 结束时间已填写 = 已恢复生产
          endAt: typeof endRaw === 'number' ? this.bjString(endRaw) : pick(endRaw) || null,
          impact: pick(f['影响人数']),
          reporter: pick(f['工作人员']),
          recordMs: createdMs,
          recordAt: createdMs ? this.bjString(createdMs) : null,
          recordId: it?.record_id,
        });
      });
      if (!json?.data?.has_more || !json?.data?.page_token) break;
      pageToken = json.data.page_token;
    }
    return rows;
  }

  private async refreshLineStatus(): Promise<void> {
    if (this.lineStatusInflight) return this.lineStatusInflight;
    this.lineStatusInflight = (async () => {
      try {
        let rows = await this.fetchLineStatusFromLark();
        this.lineStatusSource = rows ? 'lark' : 'file';
        if (!rows) {
          // 本地无飞书应用凭据：回落到脚本生成的缓存文件
          const file = join(process.cwd(), '.cache', 'line-status.json');
          const raw = await fsp.readFile(file, 'utf8');
          rows = JSON.parse(raw)?.rows ?? [];
        }
        this.lineStatusMapCache = this.buildLineStatusMap(rows);
        const hist = new Map<string, any[]>();
        rows.forEach((r: any) => {
          const line = String(r?.line ?? '').trim().toUpperCase();
          if (!line) return;
          const list = hist.get(line) ?? [];
          list.push(r);
          hist.set(line, list);
        });
        hist.forEach((list, key) =>
          hist.set(
            key,
            list.sort((a, b) => (b.recordMs ?? 0) - (a.recordMs ?? 0)).slice(0, 50),
          ),
        );
        this.lineStatusHistory = hist;
        this.lineStatusAt = Date.now();
      } catch (e: any) {
        this.lineStatusSource = 'none';
        this.lineStatusError = String(e?.message ?? e);
        this.logger.warn(`产线状态上报刷新失败：${e?.message ?? e}`);
      } finally {
        this.lineStatusInflight = null;
      }
    })();
    return this.lineStatusInflight;
  }

  /** 任意时间写法 → MES 需要的 "YYYY-MM-DD HH:mm:ss"（北京时间） */
  private toMesTime(raw: string): string {
    const ms = this.parseMesTime(raw);
    const d = new Date((ms || Date.now()) + 8 * 60 * 60 * 1000);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  }

  /** 某产线在 [since, now] 期间的累计生产数量（MES 报工记录 qty 求和） */
  private async prodQtySince(line: string, sinceRaw: string, threshold = 30): Promise<number> {
    const sinceIso = this.toMesTime(sinceRaw);
    const key = `${line}|${sinceIso}`;
    const hit = this.prodQtyCache.get(key);
    if (hit && Date.now() - hit.at < 60_000) return hit.qty;
    const fmt = (d: Date) => {
      const bj = new Date(d.getTime() + 8 * 60 * 60 * 1000);
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${bj.getUTCFullYear()}-${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())} ${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}:${pad(bj.getUTCSeconds())}`;
    };
    let total = 0;
    // 只需要判断"是否超过阈值"，累计超过即可提前返回，避免翻完所有页
    const PAGE = 100;
    for (let page = 1; page <= 8; page += 1) {
      const data: any = await this.mesGet('/mes/ext/report/mesProductionRecord/query', {
        currentPage: String(page),
        pageSize: String(PAGE),
        ascOrDesc: '2',
        isValid: '1',
        orderByParam: 'createDatetime',
        workOrderNo: '',
        partNo: '',
        partNoQueryMode: '1',
        workCenterCodeQueryMode: '1',
        partName: '',
        equipmentCode: '',
        productSn: '',
        custSn: '',
        equipmentName: '',
        mouldNo: '',
        shiftGroup: '',
        isTest: '',
        isComplete: '',
        workCenterCode: line,
        workCellCode: '',
        orderFlag: '',
        organizeCode: this.organizeCode,
        completeDateTimeStart: sinceIso,
        completeDateTimeEnd: fmt(new Date()),
        reportStatusList: '',
      });
      const rows = (data?.resultList ?? []) as any[];
      rows.forEach((r) => {
        if (String(r?.workCenterCode ?? '').trim().toUpperCase() !== line.toUpperCase()) return;
        total += Number(r?.qty ?? 0) || 0;
      });
      if (total > threshold) break;
      const totalCount = Number(data?.totalCount ?? 0);
      if (rows.length < PAGE || page * PAGE >= totalCount) break;
    }
    this.prodQtyCache.set(key, { at: Date.now(), qty: total });
    return total;
  }


  /** 组内排序：停机优先（最新停机排最前）→ 延班生产中 → 完成率升序 */
  private compareStations = (a: any, b: any): number => {
    const ad = a?.down ? 1 : 0;
    const bd = b?.down ? 1 : 0;
    if (ad !== bd) return bd - ad;
    if (ad && bd) {
      const am = this.parseMesTime(a.downSince || '');
      const bm = this.parseMesTime(b.downSince || '');
      if (am !== bm) return bm - am; // 停机时间倒序：最新的在前
    }
    const hx = a?.handover ? 0 : 1;
    const hy = b?.handover ? 0 : 1;
    if (hx !== hy) return hx - hy;
    return (a?.rate ?? 0) - (b?.rate ?? 0);
  };

  /**
   * 停机标记规则（对应需求 1.1 / 1.2 / 1.3 / 1.4）：
   *  - 无命中记录：不标记
   *  - 最新记录在本班：是停机→标记；否→不标记
   *  - 最新记录不在本班：无工单→不标记；有工单且无完成数→标记；
   *    有工单且有完成数→自停机起始时间起累计生产量 >30 取消标记，否则标记
   */
  private async applyDownStatus(agg: Map<string, StationAgg>, win: { start: string; base: number }): Promise<void> {
    if (this.lineStatusAt === 0) await this.refreshLineStatus();
    const statusMap = this.lineStatusMapCache;
    if (statusMap.size === 0) return;
    const shiftStartMs = new Date(`${win.start.replace(' ', 'T')}+08:00`).getTime();
    const MARK_THRESHOLD = 30;
    const keyOf = (a: StationAgg) => `${a.station}|${a.line}`;
    const mark = (a: StationAgg, rec: any) => {
      // 上一轮不是停机、这一轮是 → 视为「刚停机」，卡片显示 New!（只出现一次）
      a.downNew = !this.prevDownState.get(keyOf(a));
      a.down = true;
      a.downType = rec.type || '';
      a.downReason = rec.reason || '';
      a.downSince = rec.startAt || rec.recordAt || '';
    };
    const nowMs = Date.now();
    const DAY_MS = 24 * 60 * 60 * 1000;
    const shiftEndMs = shiftStartMs + 12 * 60 * 60 * 1000; // 班次固定 12 小时
    const pending: Array<{ a: StationAgg; rec: any }> = [];
    agg.forEach((a) => {
      const rec = statusMap.get(String(a.line ?? '').trim().toUpperCase());
      if (!rec) return; // 1.2 / 1.4 未命中
      const startMs = this.parseMesTime(rec.startAt || rec.recordAt || '');
      const endMs = this.parseMesTime(rec.endAt || '');
      /*
       * 结束时间已填写 → 说明已恢复生产：不显示停机标识。
       * 若为「当班停线、当班恢复」（开始与结束都落在本班内），
       * 在「存在延班」位置显示累计停机分钟数（向上取整 = 结束时间 - 开始时间）。
       */
      if (endMs > 0) {
        if (startMs >= shiftStartMs && endMs >= startMs && endMs <= shiftEndMs) {
          const line = String(a.line ?? '').trim().toUpperCase();
          const valid = (this.lineStatusHistory.get(line) ?? [])
            .filter((r) => this.parseMesTime(r.startAt || '') >= shiftStartMs && this.parseMesTime(r.endAt || '') > 0)
            .slice(0, 50);
          // 卡片徽标与详情合计保持一致：取所有当班停机记录的累计分钟数，而非最后一条
          const totalMin = valid.reduce((sum, r) => {
            const s2 = this.parseMesTime(r.startAt || '');
            const e2 = this.parseMesTime(r.endAt || '');
            return sum + Math.max(0, Math.ceil((e2 - s2) / 60000));
          }, 0);
          a.downRecoveredMin = Math.max(1, totalMin);
          a.downRecords = valid.map((r) => ({
            reason: [r.type, r.reason].filter(Boolean).join('·'),
            startAt: r.startAt || '',
            endAt: r.endAt || '',
            impact: r.impact || '',
            reporter: r.reporter || '',
          }));
        }
        return;
      }
      // 最新记录为"否"：不标记（1.1.2.1 / 1.1.2.2）
      if (!rec.down) return;
      // 停机已超过 24 小时：默认恢复生产，不显示停机标识
      if (startMs > 0 && nowMs - startMs > DAY_MS) return;
      const inShift = rec.recordMs >= shiftStartMs;

      // 无工单：本班记录标记（1.1.1）；跨班记录无变化（1.3 前置条件）
      if (!(a.plan > 0)) {
        if (inShift) mark(a, rec);
        return;
      }
      // 有工单但无完成数：两种情形都标记（1.1.1 / 1.3.1.1）
      if (a.done === 0) {
        mark(a, rec);
        return;
      }

      /*
       * 有工单且有完成数：统一做「是否已恢复生产」判定（原 1.3.1.2 提升为通用兜底）。
       * 现实数据里存在"记录时间在本班、开始时间却填成上一班"的情况
       * （例：EOL016 记录 12-11 06:48、开始时间 12-10 18:30），
       * 若只按记录时间分班，这类卡会一直挂着上一班的停机。
       * 只要停机开始后的累计产量超过阈值即视为已恢复；正在停机的产线产量不会增长，不会被误清。
       */
      pending.push({ a, rec });
    });
    const BATCH = 16;
    for (let i = 0; i < pending.length; i += BATCH) {
      await Promise.all(
        pending.slice(i, i + BATCH).map(async ({ a, rec }) => {
          try {
            const since = rec.startAt || rec.recordAt;
            const qty = await this.prodQtySince(a.line, since, MARK_THRESHOLD);
            if (qty <= MARK_THRESHOLD) mark(a, rec); // 1.3.1.2.2
          } catch (e: any) {
            this.logger.warn(`产线 ${a.line} 停机生产量查询失败：${e?.message ?? e}`);
            mark(a, rec); // 查不到按仍停机处理，避免漏报
          }
        }),
      );
    }
    // 本轮结束：记录每个工位的最新停机状态，下一轮据此判断是否「刚停机」
    agg.forEach((a, key) => this.prevDownState.set(key, !!a.down));
  }

  /** MES 返回行的统一过滤规则（产线精确匹配 / 有效状态 / 未删除 / 排除 COGI） */
  private pickValidRows(resultList: any[], line: string): any[] {
    return (resultList || []).filter((r: any) => {
      const lineCode = String(r.workCenterCode || '').trim();
      if (lineCode !== line) return false;
      if (EXCLUDE_LINES.has(lineCode)) return false;
      if (!VALID_STATUS.has(r.workOrderStatus)) return false;
      if (r.isDeleted === 1) return false;
      if (String(r.remark || '').toUpperCase().includes('COGI')) return false;
      return true;
    });
  }

  /** 解析 MES 的时间字段（兼容 "YYYY-MM-DD HH:mm:ss" 与 ISO 两种写法） */
  private parseMesTime(raw: any): number {
    const str = String(raw ?? '').trim();
    if (!str) return 0;
    const ms = new Date(str.replace(' ', 'T') + '+08:00').getTime();
    if (Number.isFinite(ms)) return ms;
    const fallback = new Date(str).getTime();
    return Number.isFinite(fallback) ? fallback : 0;
  }

  /**
   * 上一班某产线「任一工单的最后报工时间」（取 modifyDatetime 最大值）。
   * 结果按「产线 + 上一班起点」缓存 60 秒，避免同一产线下多个工位重复查询。
   */
  private async prevLastModifyMs(
    line: string,
    prevWin: { start: string; end: string },
    ttlMs = 60_000,
  ): Promise<number> {
    const key = `${line}|${prevWin.start}`;
    const hit = this.prevModifyCache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.ms;
    const data: any = await this.mesGet('/mes/ext/mesWorkOrder/query', {
      currentPage: '1',
      pageSize: '500',
      organizeCode: this.organizeCode,
      ascOrDesc: '2',
      orderByParam: 'modifyDatetime',
      isValid: '1',
      buttonCode: '',
      comButtonCode: '',
      keyIds: '',
      workCenterCode: line,
      startTimeStart: prevWin.start,
      endTimeEnd: prevWin.end,
    });
    const rows = this.pickValidRows(data?.resultList || [], line);
    let max = 0;
    rows.forEach((r: any) => {
      const ms = this.parseMesTime(r.modifyDatetime);
      if (ms > max) max = ms;
    });
    this.prevModifyCache.set(key, { at: Date.now(), ms: max });
    return max;
  }

  /** 查询某个工位的当班工单汇总 */
  private async queryStation(
    station: string,
    line: string,
    craft: Craft,
    win: { start: string; end: string; base: number },
    ownerIndex: OwnerIndex,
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
    const rows = this.pickValidRows(data.resultList || [], line);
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
    const orders: WorkOrderRow[] = rows.slice(0, MAX_ORDERS_PER_STATION).map((r: any) => {
      const part = String(r.partNo || '');
      // 负责人：只认「完全命中」——完整件号相等，或去掉纯数字版本号后唯一基号相等；不做近似猜测
      const hit = lookupOwner(ownerIndex, part);
      return {
        no: String(r.workOrderNo || ''),
        part,
        desc: String(r.partName || ''),
        plan: Number(r.qty || 0),
        done: Number(r.completeQty || 0),
        suspect: suspectOf(r),
        status: STATUS_TEXT[r.workOrderStatus] || String(r.workOrderStatus ?? ''),
        project: hit?.project ?? '',
        owner: hit?.owner ?? '',
      };
    });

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
      ownerTag: buildOwnerTag(orders),
      lineLevel: '',
      leader: '',
      lastModifyMs: rows.reduce((m: number, r: any) => Math.max(m, this.parseMesTime(r.modifyDatetime)), 0),
    };
  }

  /** 看板完整数据（带 25 秒缓存与并发去重） */
  async getDashboard(board: BoardKey): Promise<any> {
    const cached = this.boardCache.get(board);
    if (cached && Date.now() - cached.at < CACHE_MS) return this.withFreshDownStatus(cached.data);

    const inflight = this.boardInflight.get(board);
    if (inflight) return inflight;

    const task = this.buildDashboard(board)
      .then((data) => {
        const stationCount = (data?.groups ?? []).reduce((n: number, g: any) => n + (g.stations?.length ?? 0), 0);
        if (stationCount > 0) {
          this.lastGood.set(board, { at: Date.now(), data });
        } else {
          // 本轮一个工位都没拿到：多为 MES 整体不可用（超时/断开），沿用上次成功数据（30 分钟内）
          const prev = this.lastGood.get(board);
          if (prev && Date.now() - prev.at < 30 * 60 * 1000) {
            const stale = { ...structuredClone(prev.data), stale: true, staleFrom: prev.data.fetchTime };
            this.boardCache.set(board, { at: Date.now(), data: stale });
            return stale;
          }
        }
        this.boardCache.set(board, { at: Date.now(), data });
        return data;
      })
      .finally(() => this.boardInflight.delete(board));

    this.boardInflight.set(board, task);
    return task;
  }

  /**
   * 停机状态按「产线状态上报」的 15 秒轮询结果实时覆盖：
   *  - 看板本体（工单/完成/进度）仍走 40 秒缓存，重算成本高；
   *  - 停机标记只依赖表数据 + 已缓存的工单/完成数，因此在每次请求时基于副本重算，
   *    保证前端 60 秒轮询内能拿到不超过 15 秒前的停机状态，且不污染缓存。
   */
  private async withFreshDownStatus(data: any): Promise<any> {
    if (!data?.groups || this.lineStatusAt === 0) return data;
    try {
      const copy = structuredClone(data);
      const agg = new Map<string, any>();
      copy.groups.forEach((g: any) => {
        (g.stations ?? []).forEach((st: any) => {
          delete st.down;
          delete st.downReason;
          delete st.downSince;
          delete st.downNew;
          delete st.downRecoveredMin;
          delete st.downRecords;
          agg.set(`${st.station}|${st.line}`, st);
        });
      });
      const win = this.shiftWindow(new Date());
      await this.applyDownStatus(agg, win);
      // 停机状态可能刚变化，按「停机优先 + 停机时间倒序」重排组内顺序
      copy.groups.forEach((g: any) => (g.stations ?? []).sort(this.compareStations));
      return copy;
    } catch {
      return data;
    }
  }

  /**
   * 把「配置」解析成某块看板要渲染的结构：
   *  - 工序：crafts 里 boards 含当前看板的，顺序沿用配置里的工序顺序
   *  - 工位：stations 里 craft 匹配的「工位 + 产线」
   *  - 车间卡：sections 里 boards 含当前看板的
   * 配置不可用时回退到内置默认配置（等同改造前的硬编码行为）。
   */
  private resolveBoard(cfg: DashboardConfig, board: BoardKey) {
    const craftList = (cfg.crafts ?? []).filter((c) => (c.boards ?? []).includes(board));
    const stationByCraft = new Map<string, [string, string][]>();
    (cfg.stations ?? []).forEach((s) => {
      if (!s?.craft || !s.station || !s.line) return;
      // 配置页「是否显示」显式关掉的工位直接跳过（缺省 true）
      if (s.enabled === false) return;
      const list = stationByCraft.get(s.craft) ?? [];
      list.push([s.station, s.line]);
      stationByCraft.set(s.craft, list);
    });
    return {
      subtitle: cfg.boards?.[board]?.subtitle ?? '',
      groups: craftList.map((c) => ({
        key: c.key,
        label: c.label,
        rest: c.rest,
        stations: stationByCraft.get(c.key) ?? [],
      })),
      sections: (cfg.sections ?? []).filter((s) => (s.boards ?? []).includes(board)),
    };
  }

  private async buildDashboard(board: BoardKey): Promise<any> {
    // 配置服务出任何问题都不能拖垮看板本身：兜底用内置默认配置
    let cfg: DashboardConfig;
    try {
      cfg = await this.config.getForDashboard();
    } catch (e: any) {
      this.logger.warn(`读取看板配置失败，回退内置默认配置：${e?.message ?? e}`);
      cfg = DEFAULT_DASHBOARD_CONFIG;
    }
    const def = this.resolveBoard(cfg, board);
    const ownerIndex = buildOwnerIndex(cfg.owners ?? []);
    const win = this.shiftWindow(new Date());

    // 各工序基准：休息制度不同 → 同一时刻基准不同（一楼注塑无休息，净工作 720min，基准更高）
    const restByKey = new Map<string, RestProfile>();
    (cfg.restProfiles ?? []).forEach((p) => {
      restByKey.set(p.key, toRestProfile(p));
    });
    const baseByCraft = new Map<Craft, number>();
    def.groups.forEach((g) => {
      const rest = restByKey.get(g.rest) ?? REST_STANDARD;
      baseByCraft.set(g.key, baseOf(win.elapsedMin, win.night, rest));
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
    // 每批 24 个：新 MES 域名（new-mes.ksmyl.com）单请求约 1.2~1.3 秒，加大并发把构建压回 25 秒内
    const BATCH = 24;
    for (let i = 0; i < targets.length; i += BATCH) {
      const batch = targets.slice(i, i + BATCH);
      const before = agg.size;
      const rows = await Promise.all(
        batch.map((t) =>
          this.queryStation(t.station, t.line, t.group, { ...win, base: baseOfCraft(t.group) }, ownerIndex).catch((e: any) => {
            this.logger.warn(`工位 ${t.station} 查询失败: ${e.message}`);
            return null;
          }),
        ),
      );
      rows.forEach((r, idx) => {
        if (r) agg.set(batch[idx].key, r);
      });
      // 首批全部失败：判定 MES 整体不可用，立即退出（否则要等 2~3 分钟才返回空看板）
      if (i === 0 && agg.size === before) {
        this.logger.warn(`MES 整体不可用：首个批次 ${batch.length} 个工位全部查询失败，提前结束本次构建`);
        break;
      }
    }

    /*
     * 延班生产中：当班有工单但无完成数时，看上一班是否还在生产（最后报工 ≤10 分钟）。
     * 两段式，兼顾"开班瞬间必须准"与"平时不要给 MES 加压"：
     *  - 开班 30 分钟内：当班与上一班同时取数（不先做产线级探测），逐工位直接判定；
     *  - 30 分钟 ~ 4 小时：先按产线探测"上一班最后报工"，只有 ≤10 分钟的产线才取上一班整卡。
     *  - 超过 4 小时：不判延班，一律显示当班。
     */
    const HANDOVER_EARLY_MIN = 30; // 开班 30 分钟内：两班同时取数
    const HANDOVER_CHECK_MIN = 240; // 开班 4 小时内才做延班判定
    const HANDOVER_IDLE_MS = 10 * 60 * 1000; // 上一班最后报工在 10 分钟内
    if (win.elapsedMin <= HANDOVER_CHECK_MIN) {
      const nowMs = Date.now();
      const prev = this.prevWindow(new Date());
      const earlyMode = win.elapsedMin <= HANDOVER_EARLY_MIN;
      const candidates = [...agg.values()].filter((a) => a.plan > 0 && a.done === 0);
      const HBATCH = earlyMode ? 12 : 16;
      for (let i = 0; i < candidates.length; i += HBATCH) {
        const batch = candidates.slice(i, i + HBATCH);
        await Promise.all(
          batch.map(async (a) => {
            try {
              if (!earlyMode) {
                // 平时：先做产线级轻量探测；上一班无工单或已停线 10 分钟以上 → 直接当班
                const lastMs = await this.prevLastModifyMs(a.line, prev);
                if (!lastMs) return;
                if (nowMs - lastMs > HANDOVER_IDLE_MS) return;
              }
              // 取上一班整卡（含 lastModifyMs）
              const prevAgg = await this.queryStation(a.station, a.line, a.craft, prev, ownerIndex);
              if (!prevAgg) return; // 上一班无有效工单 → 显示当班
              // 两个阶段统一用"上一班最后报工是否在 10 分钟内"做最终判定
              const prevLast = prevAgg.lastModifyMs ?? 0;
              if (!prevLast || nowMs - prevLast > HANDOVER_IDLE_MS) return;
              Object.assign(a, prevAgg, { handover: true });
              // 延班卡取色按整班完成率的绝对阈值，而不是当班进度基准
              a.status = absoluteStatus(a.rate);
            } catch (e: any) {
              this.logger.warn(`工位 ${a.station} 延班判定失败：${e?.message ?? e}`);
            }
          }),
        );
      }
    }

    /*
     * 存在延班：上一班在本班开班后仍继续生产 → 记录其延班时长。
     * 已恢复当班（不再处于延班生产中）的卡片，若延班时长 > 1 小时，则在完成率下方标记「存在延班」。
     * 按产线查一次并缓存 5 分钟，避免每个工位都重复打 MES。
     */
    const OVERRUN_MIN_MS = 60 * 60 * 1000;
    if (win.elapsedMin <= 480) {
      const shiftStartMs = new Date(`${win.start.replace(' ', 'T')}+08:00`).getTime();
      const prevWin = this.prevWindow(new Date());
      const runningLines = [...new Set([...agg.values()].filter((a) => !a.handover).map((a) => a.line))];
      const overrunByLine = new Map<string, number>();
      const OBATCH = 12;
      for (let i = 0; i < runningLines.length; i += OBATCH) {
        const batch = runningLines.slice(i, i + OBATCH);
        await Promise.all(
          batch.map(async (line) => {
            try {
              const lastMs = await this.prevLastModifyMs(line, prevWin, 300_000);
              if (!lastMs) return;
              const over = lastMs - shiftStartMs;
              if (over > OVERRUN_MIN_MS) overrunByLine.set(line, over);
            } catch (e: any) {
              this.logger.warn(`产线 ${line} 延班时长查询失败：${e?.message ?? e}`);
            }
          }),
        );
      }
      agg.forEach((a) => {
        if (a.handover) return;
        const over = overrunByLine.get(a.line);
        if (over) a.overrunMs = over;
      });
    }

    // 线别 / 班组长：按产线代码匹配「班组长维护」，早班取 dayLeader、晚班取 nightLeader
    // 延班卡片展示上一班，班组长也取上一班对应的早/晚班
    const leaderByLine = new Map<string, { level: string; dayLeader: string; nightLeader: string }>();
    (cfg.leaders ?? []).forEach((l) => {
      const code = String(l?.lineCode ?? '').trim().toUpperCase();
      if (!code) return;
      leaderByLine.set(code, {
        level: String(l?.level ?? '').trim(),
        dayLeader: String(l?.dayLeader ?? '').trim(),
        nightLeader: String(l?.nightLeader ?? '').trim(),
      });
    });
    agg.forEach((a) => {
      const hit = leaderByLine.get(String(a.line ?? '').trim().toUpperCase());
      if (!hit) return;
      const isNightShift = a.handover ? !win.night : win.night;
      a.lineLevel = hit.level;
      a.leader = isNightShift ? hit.nightLeader : hit.dayLeader;
    });

    // 停机标记：来自「产线状态上报」多维表格（规则见 applyDownStatus 注释）
    await this.applyDownStatus(agg, win);

    // 延班卡片展示的是上一班数据，不计入当班整体汇总（避免当班完成数虚高）
    const sum = (arr: StationAgg[]) => ({
      plan: arr.reduce((s, x) => s + (x.handover ? 0 : x.plan), 0),
      done: arr.reduce((s, x) => s + (x.handover ? 0 : x.done), 0),
      suspect: arr.reduce((s, x) => s + x.suspect, 0),
    });
    const rateOf = (o: { plan: number; done: number }) => (o.plan > 0 ? o.done / o.plan : 0);

    const groups = def.groups
      .map((g) => {
        const stations = g.stations
          .map(([st, line]) => agg.get(`${st}|${line}`))
          .filter(Boolean)
          // 排序：停机置顶（按停机时间倒序）→ 延班生产中 → 其余按完成率升序
          .sort(this.compareStations) as StationAgg[];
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
    const sections = (def.sections ?? [])
      .map((sec) => {
        const picked = groups.filter((g) => (sec.crafts ?? []).includes(g.key));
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
      // 停机数据源自检：前端据此区分「真的没停机」和「没接到数据」
      lineStatus: {
        source: this.lineStatusSource,
        lines: this.lineStatusMapCache.size,
        at: this.lineStatusAt,
        error: this.lineStatusError,
      },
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
      // 合格率阈值随配置下发，前端不再硬编码（改阈值只需在配置页改，不用发版）
      rules: (cfg.crafts ?? []).reduce<Record<string, { red: number; green: number; greenStrict?: boolean }>>(
        (acc, c) => {
          acc[c.key] = { red: c.passRed, green: c.passGreen, greenStrict: !!c.greenStrict };
          return acc;
        },
        {},
      ),
    };
  }
}
