import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLog, DashboardUser } from '../shield/entities';
import { AuditService } from './audit.service';
import { AuthController, UsersController } from './auth.controller';
import { DashboardAuthGuard } from './auth.guard';
import { AuthService } from './auth.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([DashboardUser, AuditLog]),
    JwtModule.register({ secret: process.env.JWT_SECRET ?? 'momo-shield-dev-jwt-secret' }),
  ],
  controllers: [AuthController, UsersController],
  providers: [AuthService, AuditService, DashboardAuthGuard],
  exports: [AuditService, DashboardAuthGuard, JwtModule],
})
export class AuthModule {}
