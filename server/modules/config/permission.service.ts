import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { RequestContextService } from '@lark-apaas/fullstack-nestjs-core';
import { PermissionService } from '@lark-apaas/nestjs-authzpaas';

import {
  CONFIG_TABS,
  capsFor,
  emptyCaps,
  type Cap,
  type ConfigCaps,
  type ConfigMe,
  type ConfigTab,
} from '../../../shared/config-permission';
import { ConfigService } from './config.service';

/** 兜底管理员：平台角色取不到时，用环境变量指定 1~N 个 userId（逗号分隔） */
const BOOTSTRAP_ADMIN = (process.env.CONFIG_BOOTSTRAP_ADMIN || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

@Injectable()
export class ConfigPermissionService {
  private readonly logger = new Logger(ConfigPermissionService.name);
  private warned = false;

  constructor(
    @Optional() private readonly ctx: RequestContextService,
    @Optional() private readonly permission: PermissionService,
    private readonly config: ConfigService,
  ) {}

  /** 当前登录用户 userId（平台在请求上下文里注入） */
  currentUserId(): string | null {
    try {
      return this.ctx?.get?.('userId') ?? null;
    } catch {
      return null;
    }
  }

  /**
   * 读取当前用户的角色与配置页权限。
   * 平台权限接口不可用时不放行，只对 CONFIG_BOOTSTRAP_ADMIN 名单内的 userId 兜底为管理员，
   * 避免「权限服务挂了 → 所有人都能改」这种反向失效。
   */
  async resolve(): Promise<ConfigMe> {
    const userId = this.currentUserId();
    if (!userId) {
      return {
        userId: null,
        userName: null,
        roles: [],
        caps: emptyCaps(),
        source: 'fallback',
        message: '未获取到登录身份，请从飞书工作台打开本应用后再访问配置页',
      };
    }

    let roles: string[] = [];
    let message: string | undefined;
    try {
      const data = await this.permission?.getUserPermissions({});
      roles = Array.isArray(data?.roles) ? data.roles : [];
    } catch (e: any) {
      message = `平台权限接口不可用：${String(e?.message ?? e).slice(0, 120)}`;
      if (!this.warned) {
        this.logger.warn(message);
        this.warned = true;
      }
    }

    if (!roles.length && BOOTSTRAP_ADMIN.includes(userId)) {
      roles = ['cfg_admin'];
      message = message ?? '当前账号命中了 CONFIG_BOOTSTRAP_ADMIN 兜底名单';
    }

    return {
      userId,
      userName: null,
      roles,
      caps: capsFor(roles, (await this.config.getForDashboard()).permissions?.roles ?? []),
      source: roles.length ? 'platform' : 'fallback',
      message,
    };
  }

  /** 只算能力，便于写接口复用 */
  async caps(): Promise<ConfigCaps> {
    return (await this.resolve()).caps;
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
    // 看板副标题与角色权限属于全局配置，只有「可管理」级别能改
    if (caps.canManage) {
      out.boards = incoming.boards ?? stored.boards;
      if (incoming.permissions) out.permissions = incoming.permissions;
    }
    return out as T;
  }

  /** 标签页 → DashboardConfig 字段名 */
  private fieldOf(tab: ConfigTab): string {
    if (tab === 'section') return 'sections';
    if (tab === 'craft') return 'crafts';
    if (tab === 'station') return 'stations';
    if (tab === 'rest') return 'restProfiles';
    return 'owners';
  }


}
