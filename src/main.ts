import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { ErrorShapeFilter, validationExceptionFactory } from './common/errors';

const API_DESCRIPTION = `
**MoMo Fraud Shield (Nomo)**: backend for the Demo Build Specification (Part A5 API contract, Part A6 server rules).

| Client | Auth | Endpoints |
| --- | --- | --- |
| Mobile app | \`Authorization: Bearer <device_token>\` from \`POST /v1/devices\` | \`/v1/sync\`, \`/v1/responses\`, \`/v1/reports\`, \`/v1/unblocks\`, \`/v1/outcomes\`, \`/v1/alerts\` (POST), \`/v1/tactic-reports\` |
| Web dashboard | \`Authorization: Bearer <jwt>\` from \`POST /v1/auth/login\` | everything else under \`/v1\` |
| Public | none | \`GET /v1/health\`, \`POST /v1/devices\`, \`POST /v1/appeals\`, \`POST /v1/auth/login\` |
| Networks (sandbox) | optional \`x-plugin-secret\` | \`POST /plugin\` |

**Conventions (Part A3):** JSON, UTF-8, snake_case keys; timestamps ISO 8601 UTC with Z; ids are UUID v4; numbers are Ghana E.164 (\`+233241234567\`);
every client-created record carries a \`client_*_id\` and re-sending it returns the original result with HTTP 200.
List endpoints take \`page\` (from 1) and \`page_size\` (default 50, max 200) and return \`{ items, total }\`.

**Errors:** always \`{ "error": { "code": "INVALID_NUMBER", "message": "…" } }\` with HTTP 400, 401, 403, 404, 409 or 422.

**Roles:** ADMIN (everything, audit, demo), REVIEWER (reads + decisions), PARTNER (reads only; alerts for own provider; 403 on writes).

The contract file is also served as YAML at **/v1/openapi.yaml**.
`;

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableCors({ origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',').map((s) => s.trim()) : true, credentials: false });
  app.useGlobalFilters(new ErrorShapeFilter());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, exceptionFactory: validationExceptionFactory }));

  const config = new DocumentBuilder()
    .setTitle('MoMo Fraud Shield API')
    .setDescription(API_DESCRIPTION)
    .setVersion('1.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', description: 'device_token from POST /v1/devices' }, 'device')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'token from POST /v1/auth/login' }, 'jwt')
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('docs', app, document, {
    jsonDocumentUrl: 'v1/openapi.json',
    yamlDocumentUrl: 'v1/openapi.yaml',
    customSiteTitle: 'MoMo Fraud Shield API',
    swaggerOptions: { persistAuthorization: true, docExpansion: 'none', tagsSorter: 'alpha' },
  });

  await app.listen(process.env.PORT ?? 8080);
}
bootstrap();
