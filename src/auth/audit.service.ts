import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuditLog } from '../shield/entities';
import { AuthUser } from './auth.guard';

/** Records who did what on the dashboard, so every list decision can be checked later. */
@Injectable()
export class AuditService {
  private readonly log = new Logger('Audit');

  constructor(@InjectRepository(AuditLog) private readonly repo: Repository<AuditLog>) {}

  async record(
    actor: AuthUser | null,
    action: string,
    target?: { type: string; id: string | null },
    details: Record<string, unknown> = {},
    ip?: string | null,
  ) {
    try {
      await this.repo.save(
        this.repo.create({
          actorId: actor?.id ?? null,
          actorEmail: actor?.email ?? null,
          action,
          targetType: target?.type ?? null,
          targetId: target?.id ?? null,
          details,
          ip: ip ?? null,
        }),
      );
    } catch (e) {
      this.log.error(`Could not write audit entry ${action}: ${(e as Error).message}`);
    }
  }

  async list(q: { action?: string; actorId?: string; page: number; limit: number }) {
    const qb = this.repo.createQueryBuilder('a').orderBy('a.createdAt', 'DESC');
    if (q.action) qb.andWhere('a.action = :action', { action: q.action });
    if (q.actorId) qb.andWhere('a.actorId = :actorId', { actorId: q.actorId });
    const [items, total] = await qb
      .skip((q.page - 1) * q.limit)
      .take(q.limit)
      .getManyAndCount();
    return { items, total, page: q.page, limit: q.limit };
  }
}
