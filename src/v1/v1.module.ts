import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditService } from './audit.service';
import { DeviceAuthGuard, DeviceService, JwtAuthGuard, UserAuthService } from './auth';
import { DashboardController } from './dashboard.controller';
import { DeviceEventsController, HealthDevicesController } from './device.controller';
import { V1_ENTITIES } from './entities';
import { LearningService } from './learning.service';
import { NumbersService } from './numbers.service';
import { AuthController, DemoController, PublicAppealsController } from './public.controller';
import { SeedService } from './seed.service';
import { SettingsService } from './settings.service';
import { StatsService } from './stats.service';

/** The Demo Build Specification API (/v1), Parts A5, A6 and C. */
@Module({
  imports: [
    TypeOrmModule.forFeature(V1_ENTITIES),
    JwtModule.register({ secret: process.env.JWT_SECRET ?? 'momo-shield-dev-jwt-secret', signOptions: { algorithm: 'HS256' } }),
  ],
  controllers: [HealthDevicesController, DeviceEventsController, AuthController, PublicAppealsController, DashboardController, DemoController],
  providers: [
    SettingsService,
    AuditService,
    NumbersService,
    LearningService,
    DeviceService,
    DeviceAuthGuard,
    UserAuthService,
    JwtAuthGuard,
    StatsService,
    SeedService,
  ],
  exports: [NumbersService, JwtAuthGuard, JwtModule],
})
export class V1Module {}
