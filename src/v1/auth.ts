import { CanActivate, createParamDecorator, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { Repository } from 'typeorm';
import { Errors } from '../common/errors';
import { Device, User } from './entities';
import type { Role } from './enums';

export const TOKEN_TTL_SECONDS = 12 * 60 * 60;

export interface JwtUser {
  user_id: string;
  email: string;
  name: string;
  role: Role;
  provider: string | null;
}

const ROLES_KEY = 'v1_roles';
/** Restrict a dashboard endpoint to these roles. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): JwtUser => ctx.switchToHttp().getRequest().user);
export const CurrentDevice = createParamDecorator((_: unknown, ctx: ExecutionContext): Device => ctx.switchToHttp().getRequest().device);

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

function bearer(req: any): string | null {
  const h: string | undefined = req.headers?.authorization;
  return h?.startsWith('Bearer ') ? h.slice(7).trim() : null;
}

/* ---------------- devices ---------------- */

@Injectable()
export class DeviceService {
  /** token_hash -> device, so device calls skip a DB round-trip */
  private readonly cache = new Map<string, Device>();

  constructor(@InjectRepository(Device) private readonly devices: Repository<Device>) {}

  /** Device tokens: 32 random bytes, hex; only SHA-256 of the token is stored. */
  async register(app_version: string | null, language: string | null, provider: string | null, is_fake = false) {
    const device_token = randomBytes(32).toString('hex');
    const device = this.devices.create({
      device_id: randomUUID(),
      token_hash: sha256(device_token),
      app_version,
      language,
      provider,
      is_fake,
      created_at: new Date(),
    });
    await this.devices.insert(device);
    return { device_id: device.device_id, device_token };
  }

  async byToken(token: string): Promise<Device | null> {
    const h = sha256(token);
    const hit = this.cache.get(h);
    if (hit) return hit;
    const d = await this.devices.findOne({ where: { token_hash: h } });
    if (d) this.cache.set(h, d);
    return d;
  }

  clearCache() {
    this.cache.clear();
  }
}

@Injectable()
export class DeviceAuthGuard implements CanActivate {
  constructor(private readonly devices: DeviceService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const token = bearer(req);
    if (!token) throw Errors.unauthorized('Device token required (Authorization: Bearer <device_token>)');
    const device = await this.devices.byToken(token);
    if (!device) throw Errors.unauthorized('Unknown device token; register again with POST /v1/devices');
    req.device = device;
    return true;
  }
}

/* ---------------- dashboard users ---------------- */

@Injectable()
export class UserAuthService {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly jwt: JwtService,
  ) {}

  async login(email: string, password: string) {
    const user = await this.users.createQueryBuilder('u').where('LOWER(u.email) = LOWER(:email)', { email }).getOne();
    if (!user || !(await bcrypt.compare(password, user.password_hash))) throw Errors.unauthorized('Wrong e-mail or password');
    const token = await this.jwt.signAsync(
      { user_id: user.user_id, email: user.email, name: user.name, role: user.role, provider: user.provider },
      { expiresIn: TOKEN_TTL_SECONDS },
    );
    return { token, user: { user_id: user.user_id, name: user.name, email: user.email, role: user.role, provider: user.provider } };
  }

  static hash(password: string) {
    return bcrypt.hashSync(password, 10);
  }
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const token = bearer(req);
    if (!token) throw Errors.unauthorized('Sign in required (Authorization: Bearer <jwt>)');
    let user: JwtUser;
    try {
      const p = await this.jwt.verifyAsync(token);
      user = { user_id: p.user_id, email: p.email, name: p.name, role: p.role, provider: p.provider ?? null };
    } catch {
      throw Errors.unauthorized('Session expired or invalid; sign in again');
    }
    req.user = user;
    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (roles?.length && !roles.includes(user.role)) throw Errors.forbidden(`This needs one of: ${roles.join(', ')}`);
    return true;
  }
}
