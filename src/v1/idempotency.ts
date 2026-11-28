import type { Response } from 'express';
import { QueryFailedError } from 'typeorm';

/** True when an insert failed on a unique client_*_id (a concurrent retry). */
export function isUniqueViolation(e: unknown): boolean {
  return e instanceof QueryFailedError && (e as any).driverError?.code === '23505';
}

/** Repeated client id: the original result with HTTP 200 (Part A6). */
export function replay(res: Response, body: unknown) {
  res.status(200);
  return body;
}
