import { Module } from '@nestjs/common';

import { ConfigController } from './config.controller';
import { ConfigService } from './config.service';
import { ConfigPermissionService } from './permission.service';

@Module({
  controllers: [ConfigController],
  providers: [ConfigService, ConfigPermissionService],
  exports: [ConfigService, ConfigPermissionService],
})
export class ConfigModule {}
