import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { V1Module } from '../v1/v1.module';
import { ContextService } from './context.service';
import { SHIELD_ENTITIES } from './entities';
import { NetworkController } from './network.controller';
import { PluginController } from './plugin.controller';
import { PluginService } from './plugin.service';
import { RiskService } from './risk.service';

/** Network plug-in for the hackathon sandbox (POST /plugin). Uses the v1 number registry. */
@Module({
  imports: [TypeOrmModule.forFeature(SHIELD_ENTITIES), V1Module],
  controllers: [PluginController, NetworkController],
  providers: [ContextService, RiskService, PluginService],
})
export class ShieldModule {}
