import { Module } from '@nestjs/common';
import { DashboardController } from './dashboard.controller';
import { MesService } from './mes.service';

@Module({
  controllers: [DashboardController],
  providers: [MesService],
})
export class DashboardModule {}
