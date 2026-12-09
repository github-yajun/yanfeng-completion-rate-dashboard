import { Injectable, Logger, Optional } from '@nestjs/common';
import { RequestContextService } from '@lark-apaas/fullstack-nestjs-core';
import { AuthorizationSDK } from '@lark-apaas/nestjs-authzpaas';

import {
  CONFIG_TABS,
  adminCaps,
  capsForMember,
  emptyCaps,
  type Cap,
  type ConfigCaps,
  type ConfigMe,
  type ConfigTab,
} from '../../../shared/config-permission';
import { ConfigService } from './config.service';

/** 兜底管理员：环境变量里列出的 userId 始终视为可管理 */
const BOOTSTRAP_ADMIN = (process.env.CONFIG_BOOTSTRAP_ADMIN || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

@Injectable()
export class ConfigPermissionService {
  private readonly logger = new Logger(ConfigPermissionService.name);

  constructor(
    @Optional() private readonly ctx: RequestContextService,
    private readonly config: ConfigService,
    @Optional() private readonly authz: AuthorizationSDK,
  ) {}

  /**
   * 按邮箱 / 姓名查人：借平台通讯录搜索能力，直接返回可写进白名单的妙搭 userId，
   * 管理员不必再让对方去页面上抄 ID。
   */
  async lookup(
    query: string,
  ): Promise<{ userId: string; name: string; email: string; department: string }[]> {
    const q = String(query || '').trim();
    if (!q) return [];
    if (!this.authz) throw new Error('平台通讯录能力未接入');
    const res: any = await this.authz.search.search({ query: q });
    const items: any[] = res?.result?.userResult?.items ?? [];
    const i18n = (v: any) =>
      typeof v === 'string' ? v : (v?.zh_cn ?? v?.en_us ?? v?.ja_jp ?? '');
    return items
      .map((u) => ({
        userId: String(u?.miaodaUserID ?? u?.userID ?? ''),
        name: i18n(u?.name),
        email: u?.email ?? '',
        department: i18n(u?.department?.name),
      }))
      .filter((u) => u.userId)
      .slice(0, 8);
  }

  /**
   * 当前登录用户 userId。取值优先级：
   * 1) 平台注入的 req.userContext.userId（网关带 x-suda-webuser 头时）
   * 2) 请求上下文（RequestContextService，由平台中间件写入）
   * 3) 页面透传头 x-app-user-id（线上未注入网关头时的兜底，见 README 的权限说明）
   */
  currentUserId(req?: any): string | null {
    const fromReq = req?.userContext?.userId;
    if (fromReq) return String(fromReq);
    try {
      const fromCtx = this.ctx?.get?.('userId');
      if (fromCtx) return String(fromCtx);
    } catch {
      /* ignore */
    }
    const header = req?.headers?.['x-app-user-id'];
    if (header) return String(header).trim();
    return null;
  }

  /**
   * 解析当前用户在配置页上的能力。
   *
   * - 白名单里有 → 按级别 + 标签页授权
   * - 白名单为空（还没配过）→ 第一位打开的人自动认领为管理员并写回配置，
   *   避免「谁都没有权限 → 谁也进不去 → 永远配不上」的死锁
   * - 白名单非空但找不到本人 → 没有权限（拦截页会显示 userId，方便管理员加人）
   */
  async resolve(req?: any): Promise<ConfigMe> {
    const userId = this.currentUserId(req);
    if (!userId) {
      return {
        userId: null,
        userName: null,
        level: null,
        caps: emptyCaps(),
        source: 'anonymous',
        message: '未获取到登录身份，请从飞书工作台打开本应用后再访问配置页',
      };
    }

    const cfg = await this.config.getForDashboard();
    const members = cfg.permissions?.members ?? [];

    // 1) 环境变量兜底
    if (BOOTSTRAP_ADMIN.includes(userId)) {
      return { userId, userName: null, level: 'manage', caps: adminCaps(), source: 'bootstrap' };
    }

    // 2) 名单为空：视为尚未初始化，第一个进来的人成为管理员
    if (!members.length) {
      try {
        await this.claimFirstAdmin(userId);
        this.logger.log(`配置页首次认领：${userId} 已成为管理员`);
        return {
          userId,
          userName: null,
          level: 'manage',
          caps: adminCaps(),
          source: 'bootstrap',
          message: '你是第一位打开配置页的人，已自动成为管理员，可在「权限管理」里添加其他维护人员',
        };
      } catch (e: any) {
        // 写库失败也不能把人挡在门外：本次先按管理员放行，并在页面提示持久化失败
        this.logger.error(`首次认领写库失败: ${e?.message ?? e}`);
        return {
          userId,
          userName: null,
          level: 'manage',
          caps: adminCaps(),
          source: 'bootstrap',
          message: `名单为空，但管理员初始化写入失败（${String(e?.message ?? e).slice(0, 80)}），本次先按管理员放行；请检查配置存储`,
        };
      }
    }

    // 3) 白名单匹配
    const me = members.find((m) => String(m.userId).trim() === userId);
    if (!me) {
      this.logger.warn(
        `配置页拒绝 ${userId}，当前名单：${members.map((m) => `${m.userId}/${m.level}`).join('、') || '(空)'}`,
      );
      return {
        userId,
        userName: null,
        level: null,
        caps: emptyCaps(),
        source: 'whitelist',
        message: '当前账号不在维护名单里',
      };
    }
    return {
      userId,
      userName: me.name ?? null,
      level: me.level,
      caps: capsForMember(me),
      source: 'whitelist',
    };
  }

  /** 把首位访问者写成管理员（只写一次，后续名单非空就不再触发） */
  private async claimFirstAdmin(userId: string) {
    const { config } = await this.config.getConfig();
    const members = config.permissions?.members ?? [];
    if (members.length) return; // 已被别人抢先认领
    await this.config.saveConfig({
      ...config,
      permissions: {
        members: [
          { userId, name: '首次认领的管理员', level: 'manage', tabs: [...CONFIG_TABS] },
          ...members,
        ],
      },
    });
  }

  async caps(req?: any): Promise<ConfigCaps> {
    return (await this.resolve(req)).caps;
  }

  /** 按标签页权限裁剪提交内容：没有写权限的标签页一律保留库里的旧值 */
  mergeByCaps<T extends Record<string, any>>(incoming: T, stored: T, caps: ConfigCaps): T {
    const out: Record<string, any> = { ...stored };
    CONFIG_TABS.forEach((tab: ConfigTab) => {
      const cap: Cap = caps.tabs[tab];
      if (cap !== 'write') return;
      const key = this.fieldOf(tab);
      if (incoming[key] !== undefined) out[key] = incoming[key];
    });
    // 看板副标题与授权名单属于全局配置，只有「可管理」级别能改
    if (caps.canManage) {
      out.boards = incoming.boards ?? stored.boards;
      if (incoming.permissions) out.permissions = incoming.permissions;
    }
    return out as T;
  }

  private fieldOf(tab: ConfigTab): string {
    if (tab === 'section') return 'sections';
    if (tab === 'craft') return 'crafts';
    if (tab === 'station') return 'stations';
    if (tab === 'rest') return 'restProfiles';
    if (tab === 'leader') return 'leaders';
    return 'owners';
  }
}
