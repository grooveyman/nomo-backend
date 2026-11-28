import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';

/** Protects the network plug-in endpoint when PLUGIN_SECRET is set. */
@Injectable()
export class PluginGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const secret = process.env.PLUGIN_SECRET;
    if (!secret) return true;
    const req = ctx.switchToHttp().getRequest();
    const header = req.headers?.['x-plugin-secret'];
    const auth: string | undefined = req.headers?.authorization;
    if (header === secret || auth === `Bearer ${secret}`) return true;
    throw new UnauthorizedException('Plug-in secret required');
  }
}
