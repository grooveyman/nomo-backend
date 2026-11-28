import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';

function headerValue(req: any, name: string): string | undefined {
  const v = req.headers?.[name];
  return Array.isArray(v) ? v[0] : v;
}

function bearer(req: any): string | undefined {
  const auth = headerValue(req, 'authorization');
  return auth?.startsWith('Bearer ') ? auth.slice(7) : undefined;
}

/** Protects analyst/admin endpoints when ADMIN_API_KEY is set. */
@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const key = process.env.ADMIN_API_KEY;
    if (!key) return true;
    const req = ctx.switchToHttp().getRequest();
    if (headerValue(req, 'x-api-key') === key || bearer(req) === key) return true;
    throw new UnauthorizedException('Admin API key required');
  }
}

/** Protects the network plug-in endpoint when PLUGIN_SECRET is set. */
@Injectable()
export class PluginGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const secret = process.env.PLUGIN_SECRET;
    if (!secret) return true;
    const req = ctx.switchToHttp().getRequest();
    if (headerValue(req, 'x-plugin-secret') === secret || bearer(req) === secret) return true;
    throw new UnauthorizedException('Plug-in secret required');
  }
}
