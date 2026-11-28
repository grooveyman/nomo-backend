import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { UserRole } from '../shield/entities';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

const ROLES_KEY = 'roles';

/** Restricts an endpoint to these dashboard roles (admin always passes). */
export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES_KEY, roles);

/** The signed-in dashboard user. */
export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest().user;
});

/** Verifies the Bearer JWT and the @Roles() on the handler or controller. */
@Injectable()
export class DashboardAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const header: string | undefined = req.headers?.authorization;
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException('Sign in required');
    let user: AuthUser;
    try {
      const payload = await this.jwt.verifyAsync(header.slice(7));
      user = { id: payload.sub, email: payload.email, name: payload.name, role: payload.role };
    } catch {
      throw new UnauthorizedException('Session expired or invalid; sign in again');
    }
    req.user = user;

    const roles = this.reflector.getAllAndOverride<UserRole[] | undefined>(ROLES_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (roles?.length && user.role !== 'admin' && !roles.includes(user.role)) {
      throw new ForbiddenException(`This needs one of: ${['admin', ...roles].join(', ')}`);
    }
    return true;
  }
}
