import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';

const API_DESCRIPTION = `
**MoMo Fraud Shield**: spot the scam, warn the user, signal the provider, learn the trick.

Four groups of endpoints, one per client:

| Client | Auth | Endpoints |
| --- | --- | --- |
| **Android app** | none; anonymous \`deviceId\` in the body | \`/app/*\` |
| **Public appeal page** | none | \`/appeals\` |
| **Oversight dashboard** | \`Authorization: Bearer <token>\` from \`POST /auth/login\` | \`/auth/*\`, \`/dashboard/*\` |
| **Networks (sandbox plug-in)** | optional \`x-plugin-secret\` | \`/plugin\` |

**Dashboard roles.** \`admin\`: everything, plus users. \`reviewer\`: view, decide, export, audit log. \`partner\` (telco/CSA): confirmed numbers, overview and export only.

**Number statuses.** \`reported\` (1–2 phones) → \`confirmed\` (3+ different phones within 30 days, not disputed) → \`under_review\` (2+ "I know this person" unblocks, an open appeal, or a reviewer) → \`cleared\` (reviewer, appeal upheld, or reports expired after 90 days).

**Privacy.** Phones never send message text, codes, PINs or their own number. Device IDs and customer numbers are stored only as one-way hashes. Phones receive the fraud list hashed.

Errors use Nest's standard shape: \`{ "statusCode": 400, "message": ["..."], "error": "Bad Request" }\`.
`;

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableCors();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));

  const config = new DocumentBuilder()
    .setTitle('MoMo Fraud Shield API')
    .setDescription(API_DESCRIPTION)
    .setVersion('1.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Token from POST /auth/login' })
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('docs', app, document, {
    jsonDocumentUrl: 'docs/openapi.json',
    customSiteTitle: 'MoMo Fraud Shield API',
    swaggerOptions: { persistAuthorization: true, docExpansion: 'none', tagsSorter: 'alpha' },
  });

  await app.listen(process.env.PORT ?? 3000);
}
bootstrap();
