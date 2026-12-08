import { Controller, Get, Query } from '@nestjs/common';
import { MesService, normalizeBoard } from './mes.service';

@Controller('api/dashboard')
export class DashboardController {
  constructor(private readonly mesService: MesService) {}

  /**
   * 看板完整数据（前端每 60 秒轮询一次）
   * board=assembly（默认，自动装配线 & 焊接）| board=burncal（烧录 & 标定）
   */
  @Get('completion')
  async completion(@Query('board') board?: string) {
    return this.mesService.getDashboard(normalizeBoard(board));
  }

  /** 产线代码 → 产线名称（配置页「工位维护」展示用，10 分钟缓存） */
  @Get('line-names')
  async lineNames() {
    return { names: await this.mesService.getLineNames() };
  }

  /** 轻量健康检查 */
  @Get('health')
  health() {
    return { ok: true, ts: Date.now() };
  }
}
