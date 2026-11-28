import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { t } from './entities';

/** GET /v1/stats (Part A5/A6). "Today" is UTC, which is Ghana time. */
@Injectable()
export class StatsService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  async stats() {
    const [counts] = await this.ds.query(
      `SELECT
         (SELECT COUNT(*) FROM ${t('reports')} WHERE received_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::int AS reports_today,
         (SELECT COUNT(*) FROM ${t('numbers')} WHERE status = 'CONFIRMED')::int AS confirmed_numbers,
         (SELECT COUNT(*) FROM ${t('responses')} WHERE action IN ('CALL_ENDED','REJECTED_CONFIRMED')
            AND occurred_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::int AS calls_ended_today,
         (SELECT COUNT(*) FROM ${t('responses')} WHERE action IN ('VOICE_WARNING','FULLSCREEN_WARNING')
            AND occurred_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::int AS warnings_today,
         (SELECT COUNT(*) FROM ${t('alerts')} WHERE received_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::int AS alerts_today,
         (SELECT COUNT(*) FROM ${t('corrections')} WHERE status = 'PENDING')::int AS pending_corrections,
         (SELECT COUNT(*) FROM ${t('tactic_candidates')} WHERE status = 'OPEN')::int AS open_candidates,
         (SELECT COUNT(*) FROM ${t('appeals')} WHERE status = 'OPEN')::int AS open_appeals`,
    );

    const daily: { date: string; reports: number; calls_ended: number; warnings: number }[] = await this.ds.query(
      `WITH days AS (
         SELECT to_char(d, 'YYYY-MM-DD') AS date
         FROM generate_series((now() AT TIME ZONE 'UTC')::date - 13, (now() AT TIME ZONE 'UTC')::date, interval '1 day') d
       ),
       r AS (SELECT to_char((received_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS date, COUNT(*)::int AS c FROM ${t('reports')} GROUP BY 1),
       ce AS (SELECT to_char((occurred_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS date, COUNT(*)::int AS c FROM ${t('responses')}
              WHERE action IN ('CALL_ENDED','REJECTED_CONFIRMED') GROUP BY 1),
       w AS (SELECT to_char((occurred_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS date, COUNT(*)::int AS c FROM ${t('responses')}
             WHERE action IN ('VOICE_WARNING','FULLSCREEN_WARNING') GROUP BY 1)
       SELECT days.date, COALESCE(r.c, 0) AS reports, COALESCE(ce.c, 0) AS calls_ended, COALESCE(w.c, 0) AS warnings
       FROM days LEFT JOIN r ON r.date = days.date LEFT JOIN ce ON ce.date = days.date LEFT JOIN w ON w.date = days.date
       ORDER BY days.date ASC`,
    );

    const top_signatures: { signature: string; responses: number }[] = await this.ds.query(
      `SELECT signature, COUNT(*)::int AS responses FROM ${t('responses')} GROUP BY signature ORDER BY responses DESC, signature LIMIT 5`,
    );

    return { ...counts, daily, top_signatures };
  }
}
