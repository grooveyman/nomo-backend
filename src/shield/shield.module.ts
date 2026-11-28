import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { AppApiController } from './app-api.controller';
import { AppealsController } from './appeals.controller';
import { ContextService } from './context.service';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';
import { SHIELD_ENTITIES } from './entities';
import { IntelService } from './intel.service';
import { PluginController } from './plugin.controller';
import { PluginService } from './plugin.service';
import { RiskService } from './risk.service';
import { TacticsService } from './tactics.service';

@Module({
  imports: [TypeOrmModule.forFeature(SHIELD_ENTITIES), AuthModule],
  controllers: [PluginController, AppApiController, AppealsController, DashboardController],
  providers: [ContextService, IntelService, RiskService, PluginService, DashboardService, TacticsService],
})
export class ShieldModule {}
