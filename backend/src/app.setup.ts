import { type INestApplication, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import type { Request } from 'express';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { ENV } from './config/config.module.js';
import type { Env } from './config/env.js';
import { AppError, flattenValidationErrors } from './common/errors/app-error.js';
import { HttpExceptionFilter } from './common/errors/http-exception.filter.js';
import { requestContextMiddleware } from './common/context/request-context.middleware.js';
import { bodyParsers } from './common/http/body-parsers.js';
import { bigintJsonReplacer } from './common/http/json-replacer.js';
import { PUBLIC_API_SECURITY } from './modules/public-api/public-api.controller.js';
import { PublicErrorEnvelopeDto } from './modules/public-api/public-api.dto.js';
import { PublicApiModule } from './modules/public-api/public-api.module.js';

export const API_PREFIX = 'api/v1';
const BODY_LIMIT = '1mb';

/**
 * Everything that shapes HTTP behaviour lives here so `main.ts` and the e2e tests run the
 * exact same pipeline (prefix, validation, error format, security headers, JSON).
 */
export function configureApp(app: NestExpressApplication): void {
  const env = app.get<Env>(ENV);

  app.useLogger(app.get(Logger));
  // Only trust the proxies we actually sit behind; trusting all of X-Forwarded-For would let
  // a client forge its IP and dodge per-IP rate limits. Cloud Run's front end = 1 hop.
  app.set('trust proxy', env.TRUST_PROXY_HOPS);
  app.set('json replacer', bigintJsonReplacer);
  app.use(helmet());
  app.use(cookieParser());
  app.use(...bodyParsers(BODY_LIMIT));
  app.use(requestContextMiddleware);
  // Server-to-server public API routes (/api/public/*) never emit CORS headers.
  app.enableCors((req: Request, callback) => {
    const url = req.originalUrl || req.url || '';
    if (/^\/api\/public(\/|\?|$)/.test(url)) {
      callback(null, { origin: false });
      return;
    }
    callback(null, {
      origin: env.CORS_ORIGINS.length ? env.CORS_ORIGINS : false,
      credentials: true,
      exposedHeaders: ['x-request-id'],
    });
  });

  // Public server-to-server routes live at /api/public/v1 outside the internal /api/v1 prefix.
  app.setGlobalPrefix(API_PREFIX, {
    exclude: ['api/public/v1/{*path}'],
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: (errors) => AppError.validation(flattenValidationErrors(errors)),
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter());
  app.enableShutdownHooks();

  // Public API OpenAPI spec & Swagger UI: always on without ENABLE_DOCS or an API key.
  SwaggerModule.setup('api/public/v1/docs', app, () => buildPublicOpenApiDocument(app), {
    jsonDocumentUrl: 'api/public/v1/openapi.json',
    customSiteTitle: 'KodiHQ Public API',
  });
}

export function buildPublicOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('KodiHQ Public API')
    .setDescription(
      'KodiHQ server-to-server API (`/api/public/v1`).\n\n' +
        '- **Authentication:** Send an organisation API key in `Authorization: Bearer khq_...`.\n' +
        '- **Money & dates:** Money values are integer minor units (cents) paired with `currency: "KES"`. ' +
        'Calendar dates use `YYYY-MM-DD`; timestamps use ISO-8601.\n' +
        '- **Idempotency (`POST` routes):** Every `POST` request must carry an `Idempotency-Key` header of ' +
        '1–100 visible ASCII characters (`!`–`~`, no spaces). Keys are namespaced per API key and kept permanently ' +
        'with the created record: retrying the same request returns `201` with the original body and `Idempotent-Replayed: true`; ' +
        'reusing an `Idempotency-Key` with different parameters returns `409 IDEMPOTENCY_MISMATCH`.\n' +
        '- **Cursor pagination:** List endpoints order records by `id` ascending and accept `limit` (1–100, default 50) ' +
        'and `cursor` (opaque base64url-encoded UUID returned in `nextCursor`). `nextCursor` is `null` on the final page.\n' +
        '- **Error format:** Errors return `{ error: { code, message, details }, requestId }`.',
    )
    .setVersion('1.0.0')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        description: 'KodiHQ organisation API key (`khq_...`), created by an organisation owner.',
      },
      PUBLIC_API_SECURITY,
    )
    .build();
  return SwaggerModule.createDocument(app, config, {
    include: [PublicApiModule],
    extraModels: [PublicErrorEnvelopeDto],
    autoTagControllers: false,
  });
}

export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('KodiHQ API')
    .setDescription(
      'Rental-management platform API. Money values are integer minor units (cents); ' +
        'errors use `{ error: { code, message, details }, requestId }`.',
    )
    .setVersion('1.0.0')
    .addBearerAuth()
    .build();
  const doc = SwaggerModule.createDocument(app, config);
  for (const pathKey of Object.keys(doc.paths)) {
    if (pathKey.startsWith('/api/public/')) {
      delete doc.paths[pathKey];
    }
  }
  return doc;
}

export function setupDocs(app: NestExpressApplication): void {
  const env = app.get<Env>(ENV);
  if (!env.ENABLE_DOCS) return;
  SwaggerModule.setup('api/docs', app, () => buildOpenApiDocument(app), {
    jsonDocumentUrl: 'api/docs-json',
  });
}
