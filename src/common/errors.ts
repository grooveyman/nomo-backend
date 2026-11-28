import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
  ValidationError,
} from '@nestjs/common';
import type { Response } from 'express';

/**
 * Spec Part A3 error shape:
 * { "error": { "code": "INVALID_NUMBER", "message": "Phone number could not be normalised" } }
 */
export class AppError extends HttpException {
  constructor(
    status: number,
    public readonly code: string,
    message: string,
  ) {
    super({ error: { code, message } }, status);
  }
}

export const Errors = {
  invalidNumber: () => new AppError(422, 'INVALID_NUMBER', 'Phone number could not be normalised'),
  validation: (message: string) => new AppError(422, 'VALIDATION_ERROR', message),
  unauthorized: (message = 'Authentication required') => new AppError(401, 'UNAUTHORIZED', message),
  forbidden: (message = 'Your role cannot do this') => new AppError(403, 'FORBIDDEN', message),
  notFound: (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`),
  conflict: (code: string, message: string) => new AppError(409, code, message),
  badRequest: (code: string, message: string) => new AppError(400, code, message),
};

function flatten(errors: ValidationError[], parent = ''): string[] {
  const out: string[] = [];
  for (const e of errors) {
    const path = parent ? `${parent}.${e.property}` : e.property;
    if (e.constraints) out.push(...Object.values(e.constraints).map((m) => m.replace(e.property, path)));
    if (e.children?.length) out.push(...flatten(e.children, path));
  }
  return out;
}

/** ValidationPipe errors -> 422 VALIDATION_ERROR with every problem listed. */
export function validationExceptionFactory(errors: ValidationError[]) {
  return Errors.validation(flatten(errors).join('; ') || 'Invalid request');
}

const CODE_BY_STATUS: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  422: 'VALIDATION_ERROR',
  429: 'TOO_MANY_REQUESTS',
};

/** Every error leaves the API in the spec shape. */
@Catch()
export class ErrorShapeFilter implements ExceptionFilter {
  private readonly log = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (exception instanceof AppError) {
      res.status(exception.getStatus()).json(exception.getResponse());
      return;
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse() as any;
      let message = typeof body === 'string' ? body : body?.message ?? exception.message;
      if (Array.isArray(message)) message = message.join('; ');
      // Malformed JSON bodies arrive as 400 BadRequest from the body parser.
      const code = exception instanceof BadRequestException && /JSON/i.test(String(message)) ? 'INVALID_JSON' : CODE_BY_STATUS[status] ?? 'ERROR';
      res.status(status).json({ error: { code, message: String(message) } });
      return;
    }
    this.log.error(exception instanceof Error ? exception.stack ?? exception.message : String(exception));
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ error: { code: 'INTERNAL', message: 'Something went wrong' } });
  }
}
