import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ContextService } from './context.service';
import { SHIELD_ENTITIES } from './entities';
import { IntelController } from './intel.controller';
import { IntelService } from './intel.service';
import { PluginController } from './plugin.controller';
import { PluginService } from './plugin.service';
import { RiskService } from './risk.service';

@Module({
  imports: [TypeOrmModule.forFeature(SHIELD_ENTITIES)],
  controllers: [PluginController, IntelController],
  providers: [ContextService, IntelService, RiskService, PluginService],
})
export class ShieldModule {}
