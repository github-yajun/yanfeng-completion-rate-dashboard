import { Controller, Get } from '@nestjs/common';
import { MesService } from './mes.service';

@Controller('api/dashboard')
export class DashboardController {
  constructor(private readonly mesService: MesService) {}

  /** 看板完整数据（前端每 60 秒轮询一次） */
  @Get('completion')
  async completion() {
    return this.mesService.getDashboard();
  }

  /** 轻量健康检查 */
  @Get('health')
  health() {
    return { ok: true, ts: Date.now() };
  }
}
