import { Module } from '@nestjs/common';
import { DashboardController } from './dashboard.controller';
import { MesService } from './mes.service';
import { ConfigModule } from '../config/config.module';

@Module({
  imports: [ConfigModule],
  controllers: [DashboardController],
  providers: [MesService],
})
export class DashboardModule {}
