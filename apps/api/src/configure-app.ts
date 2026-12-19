import { INestApplication, ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
import { loadAppConfig } from './config/env.js';
import { GlobalExceptionFilter } from './common/http-exception.filter.js';
import { RequestIdMiddleware } from './common/request-id.middleware.js';
import { RejectClientIdempotencyBodyMiddleware } from './common/reject-idempotency-body.middleware.js';
import { PrismaService } from './database/prisma.service.js';

export async function configureApp(app: INestApplication, opts?: { assertRuntimeRole?: boolean }) {
  const config = loadAppConfig();
  const expressApp = app as any;

  expressApp.set('trust proxy', config.trustProxy);
  expressApp.use(helmet());
  if (typeof expressApp.useBodyParser === 'function') {
    expressApp.useBodyParser('json', { limit: config.bodyLimit });
    expressApp.useBodyParser('urlencoded', { limit: config.bodyLimit, extended: true });
  }

  const requestId = new RequestIdMiddleware();
  const rejectBodyKeys = new RejectClientIdempotencyBodyMiddleware();
  expressApp.use((req: any, res: any, next: any) => requestId.use(req, res, next));
  expressApp.use((req: any, res: any, next: any) => rejectBodyKeys.use(req, res, next));

  app.setGlobalPrefix('api/v1');
  app.enableCors({
    origin: (origin: string | undefined, cb: (err: Error | null, allow?: boolean) => void) => {
      if (!origin) return cb(null, true);
      if (config.corsOrigins.includes('*') || config.corsOrigins.includes(origin)) return cb(null, true);
      return cb(null, false);
    },
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key', 'X-Request-Id'],
    exposedHeaders: ['X-Request-Id', 'Retry-After'],
  });
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: false, forbidUnknownValues: false }));
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.enableShutdownHooks();

  if (opts?.assertRuntimeRole !== false) {
    await assertRuntimeDbRole(app, config.dbRuntimeRole);
  }

  return config;
}

export async function assertRuntimeDbRole(app: INestApplication, expectedRole: string) {
  const prisma = app.get(PrismaService);
  // Ensure connection is available before Nest lifecycle init.
  try {
    await prisma.$connect();
  } catch {
    // Let the actual init surface connection errors with full context.
  }
  const rows = await prisma.$queryRaw<Array<{ current_user: string; rolsuper: boolean }>>`
    SELECT current_user, r.rolsuper
    FROM pg_roles r
    WHERE r.rolname = current_user
  `;
  const row = rows[0];
  if (!row) {
    throw new Error('Unable to verify database runtime role');
  }
  if (row.current_user !== expectedRole) {
    throw new Error(`Database runtime role must be ${expectedRole}`);
  }
  if (row.rolsuper) {
    throw new Error('Database runtime role must not be a superuser');
  }
}
