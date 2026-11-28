import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuditLog } from './entities';

/** Audit log: every reviewer action, login, export and demo action. */
@Injectable()
export class AuditService {
  private readonly log = new Logger('Audit');

  constructor(@InjectRepository(AuditLog) private readonly repo: Repository<AuditLog>) {}

  async record(user_email: string | null, action: string, target: string | null, details: Record<string, unknown> = {}) {
    try {
      await this.repo.insert({ at: new Date(), user_email, action, target, details } as any);
    } catch (e) {
      this.log.error(`Audit write failed (${action}): ${(e as Error).message}`);
    }
  }

  async list(page: number, pageSize: number) {
    const [rows, total] = await this.repo.findAndCount({ order: { at: 'DESC' }, skip: (page - 1) * pageSize, take: pageSize });
    return { items: rows.map(({ at, user_email, action, target, details }) => ({ at, user_email, action, target, details })), total };
  }
}
