import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { FileService } from '@lark-apaas/fullstack-nestjs-core';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import type {
  ConfigResponse,
  DashboardConfig,
  OwnerConfig,
} from '../../../shared/dashboard-config';
import { DEFAULT_DASHBOARD_CONFIG } from './dashboard.defaults';
import { backfillLeaderTab, enforceProtectedAdmin } from '../../../shared/config-permission';

/** 单行表：id 固定为 dashboard，整份配置存 jsonb */
const TABLE = 'dashboard_config';
// 表由平台设计器创建，主键是 uuid 类型；用固定 UUID 作为单行配置的主键
const ROW_ID = '00000000-0000-0000-0000-000000000001';
/** 本地预览专用落盘文件：仅在非 production 且数据库不可用时使用，保证能完整试操作 */
const LOCAL_FILE = '.cache/dashboard-config.json';
/** 文件存储里的配置路径 */
const FILE_PATH = 'config/dashboard.json';

/** 注入令牌来自平台 DataPaas 模块（不直接 import 该包，避免多一层传递依赖） */
const DRIZZLE_TOKEN = 'DRIZZLE_DATABASE';

@Injectable()
export class ConfigService {
  private readonly logger = new Logger(ConfigService.name);
  private cache: { at: number; config: DashboardConfig } | null = null;
  private tableReady = false;
  private unavailable = false;
  private unavailableAt = 0;
  private lastError = '';
  private lastUpdatedAt: string | null = null;

  constructor(
    @Optional() @Inject(DRIZZLE_TOKEN) private readonly db: any,
    @Optional() private readonly files: FileService,
  ) {}

  /** 从数据库读取（开发环境用；线上没有表时静默返回 null） */
  private async readFromDb(): Promise<DashboardConfig | null> {
    if (!this.db) return null;
    try {
      const raw: any = await this.db.execute(
        sql`SELECT payload FROM dashboard_config WHERE id = ${ROW_ID} LIMIT 1`,
      );
      const list: any[] = Array.isArray(raw) ? raw : (raw?.rows ?? []);
      if (!list.length) return null;
      return this.mergeWithDefaults(list[0].payload);
    } catch {
      return null;
    }
  }

  /**
   * 首选存储：平台文件存储（TOS）。
   * 线上库禁止 DDL，建不了表，所以配置改成存 JSON 文件，开发/线上都可用。
   */
  private async readFromFile(): Promise<DashboardConfig | null> {
    if (!this.files) return null;
    try {
      const bucket = await this.files.getDefaultBucket();
      const res: any = await this.files.from(bucket).download(FILE_PATH);
      const content = res?.content;
      if (!content) return null;
      const text = typeof content.text === 'function' ? await content.text() : Buffer.from(content).toString('utf8');
      return this.mergeWithDefaults(JSON.parse(text));
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      if (!/not found|404|NoSuchKey|does not exist/i.test(msg)) {
        this.logger.warn(`读取配置文件失败：${msg.slice(0, 160)}`);
      }
      return null;
    }
  }

  private async writeToFile(config: DashboardConfig): Promise<void> {
    const bucket = await this.files!.getDefaultBucket();
    await this.files!.from(bucket).upload(Buffer.from(JSON.stringify(config), 'utf8'), {
      filePath: FILE_PATH,
      fileName: 'dashboard.json',
      contentType: 'application/json',
      upsert: true,
    });
  }

  /** 建表（幂等）。失败只尝试一次，避免每个请求都撞库 */
  private async ensureTable(): Promise<boolean> {
    if (this.tableReady) return true;
    if (!this.db) return false;
    // 失败后 60 秒再试一次，方便在数据面板建完表后无需重启即生效
    if (this.unavailable && Date.now() - this.unavailableAt < 60000) return false;
    try {
      // 先看表在不在：平台运行环境通常禁用 DDL，直接 CREATE 会白白失败
      if (await this.tableExists()) {
        this.tableReady = true;
        return true;
      }
      await this.db.execute(
        sql`CREATE TABLE IF NOT EXISTS dashboard_config (
          id varchar(64) PRIMARY KEY,
          payload jsonb NOT NULL,
          updated_at timestamptz NOT NULL DEFAULT now()
        )`,
      );
      this.tableReady = true;
      return true;
    } catch (e: any) {
      this.unavailable = true;
      this.unavailableAt = Date.now();
      this.lastError = e?.message ?? String(e);
      this.logger.warn(`配置表不可用，回退到内置默认配置：${this.lastError}`);
      return false;
    }
  }

  /** 探测表是否已存在（SELECT 1 比 DDL 安全，平台一般禁运行时建表） */
  private async tableExists(): Promise<boolean> {
    try {
      await this.db.execute(sql`SELECT 1 FROM dashboard_config LIMIT 1`);
      return true;
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      // 表不存在 → 可以尝试建；其它错误（权限、连接）直接判定不可用
      if (/does not exist|not exist|undefined table|42P01/i.test(msg)) return false;
      throw e;
    }
  }

  /** 读取本地预览文件（仅非 production） */
  private readLocal(): DashboardConfig | null {
    if (process.env.NODE_ENV === 'production') return null;
    try {
      if (!existsSync(LOCAL_FILE)) return null;
      const raw = JSON.parse(readFileSync(LOCAL_FILE, 'utf8'));
      return this.mergeWithDefaults(raw);
    } catch {
      return null;
    }
  }

  private writeLocal(config: DashboardConfig): void {
    if (process.env.NODE_ENV === 'production') return;
    try {
      mkdirSync(dirname(LOCAL_FILE), { recursive: true });
      writeFileSync(LOCAL_FILE, JSON.stringify(config, null, 2), 'utf8');
    } catch (e: any) {
      this.logger.warn(`本地配置落盘失败：${e?.message}`);
    }
  }

  /**
   * 后置归一：车间卡**不在本车间看板显示**（车间 key 与看板 key 同名）。
   * 单车间看板的「整体完成率」本身就等于该车间，再放一张同名车间卡完全重复，
   * 因此这里统一把「本车间看板」从 boards 里剔除，配置页也不再给出该选项。
   */
  private normalizeSections(cfg: DashboardConfig): DashboardConfig {
    const OWN: Record<string, string> = { zpcj: 'zpcj', zscj: 'zscj', assembly: 'assembly', burncal: 'burncal' };
    return {
      ...cfg,
      sections: (cfg.sections ?? []).map((sec) => {
        const own = OWN[sec.key];
        const boards = (sec.boards ?? []).filter((b) => b !== own);
        return { ...sec, boards: boards.length ? boards : (['all'] as any) };
      }),
    };
  }

  /**
   * 休息制度归一："无休息"是内置默认制度，永远存在、排第一、内容固定为空，
   * 防止配置页误删或改坏它（否则基准完成率会失真）。
   */
  private normalizeRest(cfg: DashboardConfig): DashboardConfig {
    const others = (cfg.restProfiles ?? []).filter((p) => p && p.key && p.key !== 'none');
    return {
      ...cfg,
      restProfiles: [{ key: 'none', label: '无休息', day: [], night: [] }, ...others],
    };
  }

  private normalize(cfg: DashboardConfig): DashboardConfig {
    const base = this.normalizeRest(this.normalizeSections(cfg));
    // 固定管理员无论库里存了什么，都要在场且可管理
    return {
      ...base,
      permissions: { members: enforceProtectedAdmin(backfillLeaderTab(base.permissions?.members)) },
    };
  }

  /** 读取配置；数据库不可用时回退到本地文件 / 内置默认值，绝不抛错 */
  async getConfig(): Promise<ConfigResponse> {
    // 1) 平台文件存储优先（线上库禁止 DDL，这是唯一在线上可写的地方）
    if (this.files) {
      const fromFile = await this.readFromFile();
      // 文件还没写过时，回落到数据库（开发环境用），再回落到默认值
      const fromDb = fromFile ? null : await this.readFromDb();
      const config = this.normalize(fromFile ?? fromDb ?? DEFAULT_DASHBOARD_CONFIG);
      this.cache = { at: Date.now(), config };
      return {
        config,
        storage: 'file',
        updatedAt: null,
        message: fromFile ? undefined : '尚未保存过配置，当前展示内置默认值',
      };
    }
    const ok = await this.ensureTable();
    if (!ok) {
      const local = this.readLocal();
      return {
        config: this.normalize(local ?? DEFAULT_DASHBOARD_CONFIG),
        storage: 'default',
        updatedAt: null,
        message: local
          ? '本地预览模式：数据库未连接，配置改动只保存在本机，不会影响线上'
          : `配置存储不可用：请先在妙搭「数据」面板新建 dashboard_config 表（id varchar 主键 / payload jsonb / updated_at timestamptz），当前展示内置默认配置（${this.lastError.slice(0, 120)}）`,
      };
    }
    try {
      const raw: any = await this.db.execute(
        sql`SELECT payload, updated_at FROM dashboard_config WHERE id = ${ROW_ID} LIMIT 1`,
      );
      const list: any[] = Array.isArray(raw) ? raw : (raw?.rows ?? []);
      if (!list.length) {
        this.lastUpdatedAt = null;
        return { config: this.normalize(DEFAULT_DASHBOARD_CONFIG), storage: 'db', updatedAt: null };
      }
      const payload = list[0].payload as DashboardConfig;
      const config = this.normalize(this.mergeWithDefaults(payload));
      this.cache = { at: Date.now(), config };
      this.lastUpdatedAt = list[0].updated_at ? new Date(list[0].updated_at).toISOString() : null;
      return { config, storage: 'db', updatedAt: this.lastUpdatedAt };
    } catch (e: any) {
      this.logger.warn(`读取配置失败，回退默认：${e?.message}`);
      return {
        config: DEFAULT_DASHBOARD_CONFIG,
        storage: 'default',
        updatedAt: null,
        message: `读取配置失败：${String(e?.message ?? e).slice(0, 160)}`,
      };
    }
  }

  /** 供看板服务使用的轻量读取（带 5 秒缓存，避免每次刷新都查库） */
  async getForDashboard(): Promise<DashboardConfig> {
    if (this.cache && Date.now() - this.cache.at < 5000) return this.cache.config;
    const res = await this.getConfig();
    this.cache = { at: Date.now(), config: res.config };
    return res.config;
  }

  /** 整份保存；返回保存后的配置 */
  async saveConfig(input: DashboardConfig): Promise<ConfigResponse> {
    const config = this.normalize(this.mergeWithDefaults(input));
    // 写入前再强制一次：即使前端被绕过，固定管理员也不会被删掉或降级
    config.permissions = { members: enforceProtectedAdmin(config.permissions?.members) };
    // 1) 平台文件存储优先
    if (this.files) {
      try {
        await this.writeToFile(config);
        this.cache = { at: Date.now(), config };
        return {
          config,
          storage: 'file',
          updatedAt: new Date().toISOString(),
          message: '已保存',
        };
      } catch (e: any) {
        const err: any = new Error(`保存失败：${String(e?.message ?? e).slice(0, 160)}`);
        err.status = 503;
        throw err;
      }
    }
    const ok = await this.ensureTable();
    if (!ok) {
      // 本地预览：落盘，保证交互可完整试用
      if (process.env.NODE_ENV !== 'production') {
        this.writeLocal(config);
        this.cache = { at: Date.now(), config };
        return {
          config,
          storage: 'default',
          updatedAt: new Date().toISOString(),
          message: '本地预览模式：改动已保存到本机文件，未写入线上数据库',
        };
      }
      const err: any = new Error(
        `配置存储不可用，无法保存：${this.lastError || '数据库未连接'}`,
      );
      err.status = 503;
      throw err;
    }
    await this.db.execute(
      sql`INSERT INTO dashboard_config (id, payload, updated_at)
          VALUES (${ROW_ID}, ${JSON.stringify(config)}::jsonb, now())
          ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = now()`,
    );
    this.cache = { at: Date.now(), config };
    const res = await this.getConfig();
    return res;
  }

  /**
   * 合并默认值：只做结构兜底（缺字段补默认），不清洗业务数据。
   * 这样即使配置页保存了不完整的数据，看板也不会崩。
   */
  private mergeWithDefaults(input: Partial<DashboardConfig> | null | undefined): DashboardConfig {
    const base = DEFAULT_DASHBOARD_CONFIG;
    if (!input || typeof input !== 'object') return base;
    const leaders = Array.isArray(input.leaders)
      ? input.leaders
          .map((l) => ({
            lineCode: String(l?.lineCode ?? '').trim().toUpperCase(),
            level: String(l?.level ?? '').trim(),
            dayLeader: String(l?.dayLeader ?? '').trim(),
            nightLeader: String(l?.nightLeader ?? '').trim(),
          }))
          .filter((l) => l.lineCode)
      : base.leaders;

    const owners = Array.isArray(input.owners)
      ? input.owners
          .map((o): OwnerConfig => ({
            part: String(o?.part ?? '').trim(),
            project: String(o?.project ?? '').trim(),
            desc: String(o?.desc ?? '').trim(),
            owner: String(o?.owner ?? '').trim(),
          }))
          .filter((o) => o.part && o.owner)
      : base.owners;
    return {
      boards: { ...base.boards, ...(input.boards ?? {}) },
      crafts: Array.isArray(input.crafts) && input.crafts.length ? input.crafts : base.crafts,
      sections: Array.isArray(input.sections) ? input.sections : base.sections,
      stations: Array.isArray(input.stations) ? input.stations : base.stations,
      leaders,
      owners,
      restProfiles:
        Array.isArray(input.restProfiles) && input.restProfiles.length
          ? input.restProfiles
          : base.restProfiles,
      permissions:
        input.permissions && Array.isArray(input.permissions.members)
          ? input.permissions
          : base.permissions,
    };
  }
}
