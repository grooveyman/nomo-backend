import { Body, Controller, Delete, Get, HttpCode, Ip, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { CreateUserDto, LoginDto, LoginResponseDto, UpdateUserDto, UserDto } from './auth.dto';
import type { AuthUser } from './auth.guard';
import { CurrentUser, DashboardAuthGuard, Roles } from './auth.guard';
import { AuditService } from './audit.service';
import { AuthService } from './auth.service';

@ApiTags('Dashboard · Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly audit: AuditService,
  ) {}

  @Post('login')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Sign in to the oversight dashboard',
    description: 'Returns a JWT valid for 12 hours. Send it as `Authorization: Bearer <token>`. Every sign-in is written to the audit log.',
  })
  @ApiOkResponse({ type: LoginResponseDto })
  @ApiUnauthorizedResponse({ description: 'Wrong e-mail or password, or the account is deactivated.' })
  async login(@Body() dto: LoginDto, @Ip() ip: string) {
    const res = await this.auth.login(dto.email, dto.password);
    await this.audit.record(
      { id: res.user.id, email: res.user.email, name: res.user.name, role: res.user.role },
      'login',
      { type: 'user', id: res.user.id },
      {},
      ip,
    );
    return res;
  }

  @Get('me')
  @UseGuards(DashboardAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'The signed-in user', description: 'Use the role to decide which screens to show.' })
  @ApiOkResponse({ type: UserDto })
  @ApiUnauthorizedResponse({ description: 'Missing or expired token.' })
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user);
  }
}

@ApiTags('Dashboard · Users (admin)')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Missing or expired token.' })
@ApiForbiddenResponse({ description: 'Only admins can manage users.' })
@Controller('dashboard/users')
@UseGuards(DashboardAuthGuard)
@Roles('admin')
export class UsersController {
  constructor(
    private readonly auth: AuthService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'List dashboard users' })
  @ApiOkResponse({ type: UserDto, isArray: true })
  list() {
    return this.auth.list();
  }

  @Post()
  @ApiOperation({ summary: 'Add a dashboard user (admin, reviewer or partner)' })
  @ApiCreatedResponse({ type: UserDto })
  async create(@Body() dto: CreateUserDto, @CurrentUser() actor: AuthUser, @Ip() ip: string) {
    const user = await this.auth.create(dto);
    await this.audit.record(actor, 'user_create', { type: 'user', id: user.id }, { email: user.email, role: user.role }, ip);
    return user;
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change a user: name, role, organisation, active, or password' })
  @ApiOkResponse({ type: UserDto })
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateUserDto, @CurrentUser() actor: AuthUser, @Ip() ip: string) {
    const user = await this.auth.update(id, dto, actor);
    const { password: _p, ...changes } = dto;
    await this.audit.record(actor, 'user_update', { type: 'user', id }, { ...changes, passwordChanged: !!dto.password }, ip);
    return user;
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove a dashboard user' })
  @ApiNoContentResponse()
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser, @Ip() ip: string) {
    await this.auth.remove(id, actor);
    await this.audit.record(actor, 'user_delete', { type: 'user', id }, {}, ip);
  }
}
