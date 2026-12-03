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

// 工位 -> 产线代码映射（烧录 SMTS + 标定 SMTB），来自设计方案 v2
const STATION_LINES: Record<string, { line: string; craft: 'burn' | 'cal' }> = {
  SMTS001: { line: 'L11C108A', craft: 'burn' },
  SMTS002: { line: 'L11C108B', craft: 'burn' },
  SMTS003: { line: 'L11C108C', craft: 'burn' },
  SMTS004: { line: 'L11C108D', craft: 'burn' },
  SMTS005: { line: 'L11C108E', craft: 'burn' },
  SMTS006: { line: 'L11C108H', craft: 'burn' },
  SMTB001: { line: 'L12C108A', craft: 'cal' },
  SMTB002: { line: 'L12C108B', craft: 'cal' },
  SMTB003: { line: 'L12C108C', craft: 'cal' },
  SMTB004: { line: 'L12C108D', craft: 'cal' },
  SMTB005: { line: 'L12C108E', craft: 'cal' },
  SMTB006: { line: 'L12C108F', craft: 'cal' },
  SMTB007: { line: 'L12C108G', craft: 'cal' },
  SMTB008: { line: 'L12C108H', craft: 'cal' },
  SMTB009: { line: 'L12C108I', craft: 'cal' },
  SMTB010: { line: 'L12C108J', craft: 'cal' },
  SMTB011: { line: 'L12C108K', craft: 'cal' },
  SMTB012: { line: 'L12C108L', craft: 'cal' },
  SMTB013: { line: 'L12C108M', craft: 'cal' },
  SMTB014: { line: 'L12C108N', craft: 'cal' },
  SMTB015: { line: 'L12C108P', craft: 'cal' },
  SMTB016: { line: 'L12C108P', craft: 'cal' },
  SMTB017: { line: 'L12C108W', craft: 'cal' },
  SMTB018: { line: 'L12C108X', craft: 'cal' },
  SMTB019: { line: 'L12C108Y', craft: 'cal' },
  SMTB020: { line: 'L12C108Z', craft: 'cal' },
  SMTB021: { line: 'L12C108AJ', craft: 'cal' },
  SMTB022: { line: 'L12C108AK', craft: 'cal' },
  SMTB023: { line: 'L12C108AL', craft: 'cal' },
  SMTB024: { line: 'L12C108AM', craft: 'cal' },
};

// 筛除的产线/工位（用户要求）
const EXCLUDE_LINES = new Set(['L12C108AA']);
const EXCLUDE_STATIONS = new Set(['SMTFXSL', 'BD002']);

// 计入的工单状态：20 已发布 / 30 在加工 / 50 已完成；40 关闭不计
const VALID_STATUS = new Set([20, 30, 50]);

const STATUS_TEXT: Record<number, string> = { 20: '已发布', 30: '在加工', 40: '关闭', 50: '已完成' };

// 单工位最多回传的工单明细条数（防止 60 秒轮询响应过大）
const MAX_ORDERS_PER_STATION = 20;

// 班次休息时间（分钟，自班次起点 06:30 / 18:30 起算），早/夜各 90min，净工作 630min
const DAY_REST = [[0, 10], [120, 130], [240, 270], [390, 400], [510, 520], [630, 640], [710, 720]];
const NIGHT_REST = [[0, 10], [120, 130], [240, 270], [390, 400], [510, 520], [630, 640], [710, 720]];
const NET_WORK_MIN = 630;

interface WorkOrderRow {
  no: string;
  part: string;
  desc: string;
  plan: number;
  done: number;
  status: string;
}

interface StationAgg {
  station: string;
  line: string;
  craft: 'burn' | 'cal';
  desc: string;
  plan: number;
  done: number;
  rate: number;
  status: 'ok' | 'warn' | 'danger';
  orders: WorkOrderRow[];
  orderTotal: number;
}

@Injectable()
export class MesService {
  private readonly logger = new Logger(MesService.name);
  private token = '';
  private tokenExpireAt = 0;
  private loginPromise: Promise<string> | null = null; // 登录去重：并发只发一次
  private lineNameCache = new Map<string, string>();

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
    const night = h >= 18 || h < 6;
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
      const mins = (h >= 18 ? h - 18 : h + 6) * 60 + m;
      elapsedMin = Math.max(0, mins);
    }

    const rests = night ? NIGHT_REST : DAY_REST;
    const restMin = rests.reduce(
      (s, [a, b]) => s + Math.max(0, Math.min(elapsedMin, b) - Math.max(0, a)),
      0,
    );
    const workMin = Math.max(0, elapsedMin - restMin);
    const base = workMin / NET_WORK_MIN;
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

  /** 查询某个工位的当班工单汇总 */
  private async queryStation(
    station: string,
    line: string,
    craft: 'burn' | 'cal',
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

    let plan = 0;
    let done = 0;
    for (const r of rows) {
      plan += Number(r.qty || 0);
      done += Number(r.completeQty || 0);
    }
    if (plan <= 0) return null;

    const rate = done / plan;
    const h = win.base > 0 ? rate / win.base : 1;
    const status = h < 0.83 ? 'danger' : h <= 0.9 ? 'warn' : 'ok';
    const desc = await this.lineName(line);

    // 工单明细：与汇总同口径（同一批过滤后的行），最多回传 20 条
    const orders: WorkOrderRow[] = rows.slice(0, MAX_ORDERS_PER_STATION).map((r: any) => ({
      no: String(r.workOrderNo || ''),
      part: String(r.partNo || ''),
      desc: String(r.partName || ''),
      plan: Number(r.qty || 0),
      done: Number(r.completeQty || 0),
      status: STATUS_TEXT[r.workOrderStatus] || String(r.workOrderStatus ?? ''),
    }));

    return { station, line, craft, desc, plan, done, rate, status, orders, orderTotal: rows.length };
  }

  /** 看板完整数据 */
  async getDashboard(): Promise<any> {
    const win = this.shiftWindow(new Date());
    const stations = Object.entries(STATION_LINES).filter(
      ([st, v]) => !EXCLUDE_STATIONS.has(st) && !EXCLUDE_LINES.has(v.line),
    );

    // 分批并发（每批 6 个），避免 MES 服务端限流
    const results: (StationAgg | null)[] = [];
    const BATCH = 6;
    for (let i = 0; i < stations.length; i += BATCH) {
      const batch = stations.slice(i, i + BATCH);
      const batchResults = await Promise.all(
        batch.map(([st, v]) =>
          this.queryStation(st, v.line, v.craft, win).catch((e: any) => {
            this.logger.warn(`工位 ${st} 查询失败: ${e.message}`);
            return null;
          }),
        ),
      );
      results.push(...batchResults);
    }
    const list = results.filter(Boolean) as StationAgg[];

    const sortRate = (a: StationAgg, b: StationAgg) => a.rate - b.rate;
    const burn = list.filter((x) => x.craft === 'burn').sort(sortRate);
    const cal = list.filter((x) => x.craft === 'cal').sort(sortRate);

    const sum = (arr: StationAgg[]) => ({
      plan: arr.reduce((s, x) => s + x.plan, 0),
      done: arr.reduce((s, x) => s + x.done, 0),
    });
    const b = sum(burn);
    const c = sum(cal);
    const all = sum(list);
    const rate = (o: { plan: number; done: number }) => (o.plan > 0 ? o.done / o.plan : 0);

    const h = win.base > 0 ? rate(all) / win.base : 1;
    const overallStatus = h < 0.83 ? 'danger' : h <= 0.9 ? 'warn' : 'ok';

    // 北京时间展示
    const bj = new Date(Date.now() + 8 * 60 * 60 * 1000);
    const pad = (n: number) => String(n).padStart(2, '0');
    const dateText = `${bj.getUTCFullYear()}/${pad(bj.getUTCMonth() + 1)}/${pad(bj.getUTCDate())}`;
    const fetchTime = `${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}:${pad(bj.getUTCSeconds())}`;

    return {
      dateText,
      shift: win.night ? '晚班' : '早班',
      fetchTime,
      base: win.base,
      overall: { plan: all.plan, done: all.done, rate: rate(all), status: overallStatus },
      burn: { plan: b.plan, done: b.done, rate: rate(b) },
      cal: { plan: c.plan, done: c.done, rate: rate(c) },
      burnStations: burn,
      calStations: cal,
    };
  }
}
