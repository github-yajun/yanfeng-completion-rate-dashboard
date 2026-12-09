import { Body, Controller, ForbiddenException, Get, Put, Query, Req } from '@nestjs/common';

import { hasAnyRead, hasAnyWrite } from '../../../shared/config-permission';
import type { DashboardConfig } from '../../../shared/dashboard-config';
import { ConfigService } from './config.service';
import { ConfigPermissionService } from './permission.service';

@Controller('api/config')
export class ConfigController {
  constructor(
    private readonly config: ConfigService,
    private readonly perm: ConfigPermissionService,
  ) {}

  /** 当前登录人在配置页上的能力（标签页可见性 + 读写） */
  @Get('me')
  async me(@Req() req: any) {
    return this.perm.resolve(req);
  }

  /** 按邮箱 / 姓名查人（仅「可管理」级别可用），返回可直接加入白名单的 userId */
  @Get('lookup')
  async lookup(@Query('q') q: string, @Req() req: any) {
    const me = await this.perm.resolve(req);
    if (!me.caps.canManage) throw new ForbiddenException('只有可管理级别可以查询人员');
    try {
      return { list: await this.perm.lookup(q) };
    } catch (e: any) {
      throw new ForbiddenException(`查询失败：${String(e?.message ?? e).slice(0, 120)}`);
    }
  }

  /** 读取整份配置；没有任何标签页权限时整页拦截 */
  @Get()
  async read(@Req() req: any) {
    const me = await this.perm.resolve(req);
    if (!hasAnyRead(me.caps)) {
      throw new ForbiddenException('当前账号没有看板配置的维护权限，请联系管理员授权');
    }
    const res = await this.config.getConfig();
    return { ...res, me };
  }

  /**
   * 整份保存。按标签页权限裁剪：没有写权限的标签页一律保留库里的原值，
   * 防止绕过前端直接 PUT 提权。
   */
  @Put()
  async save(@Body() body: DashboardConfig, @Req() req: any) {
    const me = await this.perm.resolve(req);
    if (!hasAnyWrite(me.caps)) {
      throw new ForbiddenException('当前账号只有查看权限，不能保存');
    }
    const stored = (await this.config.getConfig()).config;
    const merged = this.perm.mergeByCaps(body as any, stored as any, me.caps);
    return this.config.saveConfig(merged as DashboardConfig);
  }
}
