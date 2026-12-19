const DEFAULT_API_PORT = 3000;
const DEFAULT_CORS_ORIGIN = 'http://localhost:3001';
const MIN_AUTH_TOKEN_SECRET_LENGTH = 32;
export const DEFAULT_AUTH_TOKEN_TTL_SECONDS = 28800;
export const MAX_AUTH_TOKEN_TTL_SECONDS = 28800;
const DEFAULT_AUTH_TOKEN_AUDIENCE = 'stockflow-api';
const DEFAULT_AUTH_TOKEN_ISSUER = 'stockflow-auth';
const DEFAULT_LOGIN_THROTTLE_WINDOW_SECONDS = 60;
const DEFAULT_LOGIN_THROTTLE_LIMIT = 10;
export const DEFAULT_AUTH_REVOCATION_CLEANUP_INTERVAL_SECONDS = 900;
const DEFAULT_BODY_LIMIT = '1mb';
const DEFAULT_DB_RUNTIME_ROLE = 'stockflow_runtime';

export interface AppConfig {
  databaseUrl: string;
  port: number;
  corsOrigin: string; // backward-compat single origin; first of corsOrigins
  corsOrigins: string[];
  authTokenSecret: string;
  authTokenTtlSeconds: number;
  authTokenAudience: string;
  authTokenIssuer: string;
  loginThrottleWindowSeconds: number;
  loginThrottleLimit: number;
  trustProxy: boolean;
  authRevocationCleanupIntervalSeconds: number;
  bodyLimit: string;
  dbRuntimeRole: string;
}

function parsePositiveInt(name: string, raw: string, min: number): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} must be an integer >= ${min}`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min) {
    throw new Error(`${name} must be an integer >= ${min}`);
  }
  return value;
}

function parseCorsOrigins(env: NodeJS.ProcessEnv): string[] {
  const raw = (env.CORS_ORIGINS ?? env.CORS_ORIGIN ?? '').trim() || DEFAULT_CORS_ORIGIN;
  const origins = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (origins.length === 0) throw new Error('CORS_ORIGIN(S) must contain at least one origin');
  for (const origin of origins) {
    // allow "*" only as explicit single value (not recommended) but keep deterministic
    if (origin === '*') continue;
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      throw new Error(`CORS origin is invalid: ${origin}`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error(`CORS origin must use http/https: ${origin}`);
    }
  }
  return Array.from(new Set(origins));
}

export function loadAppConfig(
  env: NodeJS.ProcessEnv = process.env,
): AppConfig {
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required');
  }

  let parsedDatabaseUrl: URL;
  try {
    parsedDatabaseUrl = new URL(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL');
  }

  if (
    parsedDatabaseUrl.protocol !== 'postgresql:' &&
    parsedDatabaseUrl.protocol !== 'postgres:'
  ) {
    throw new Error('DATABASE_URL must use the postgresql:// scheme');
  }

  const rawPort = env.API_PORT?.trim() || String(DEFAULT_API_PORT);
  if (!/^\d+$/.test(rawPort)) {
    throw new Error('API_PORT must be an integer between 1 and 65535');
  }

  const port = Number(rawPort);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('API_PORT must be an integer between 1 and 65535');
  }

  const authTokenSecret = env.AUTH_TOKEN_SECRET?.trim() || '';
  if (authTokenSecret.length < MIN_AUTH_TOKEN_SECRET_LENGTH) {
    throw new Error(
      `AUTH_TOKEN_SECRET is required (min ${MIN_AUTH_TOKEN_SECRET_LENGTH} chars)`,
    );
  }

  const rawTtl = env.AUTH_TOKEN_TTL_SECONDS?.trim() || String(DEFAULT_AUTH_TOKEN_TTL_SECONDS);
  if (!/^\d+$/.test(rawTtl)) {
    throw new Error('AUTH_TOKEN_TTL_SECONDS must be a positive integer');
  }
  const authTokenTtlSeconds = Number(rawTtl);
  if (!Number.isSafeInteger(authTokenTtlSeconds) || authTokenTtlSeconds < 60 || authTokenTtlSeconds > MAX_AUTH_TOKEN_TTL_SECONDS) {
    throw new Error(`AUTH_TOKEN_TTL_SECONDS must be between 60 and ${MAX_AUTH_TOKEN_TTL_SECONDS}`);
  }

  const authTokenAudience = env.AUTH_TOKEN_AUDIENCE?.trim() || DEFAULT_AUTH_TOKEN_AUDIENCE;
  const authTokenIssuer = env.AUTH_TOKEN_ISSUER?.trim() || DEFAULT_AUTH_TOKEN_ISSUER;
  if (!authTokenAudience) throw new Error('AUTH_TOKEN_AUDIENCE must not be empty');
  if (!authTokenIssuer) throw new Error('AUTH_TOKEN_ISSUER must not be empty');

  const loginThrottleWindowSeconds = parsePositiveInt(
    'AUTH_LOGIN_THROTTLE_WINDOW_SECONDS',
    env.AUTH_LOGIN_THROTTLE_WINDOW_SECONDS?.trim() || String(DEFAULT_LOGIN_THROTTLE_WINDOW_SECONDS),
    1,
  );
  const loginThrottleLimit = parsePositiveInt(
    'AUTH_LOGIN_THROTTLE_LIMIT',
    env.AUTH_LOGIN_THROTTLE_LIMIT?.trim() || String(DEFAULT_LOGIN_THROTTLE_LIMIT),
    1,
  );
  const trustProxyRaw = ((env.TRUST_PROXY ?? env.AUTH_TRUST_PROXY)?.trim() || 'false').toLowerCase();
  if (!['true', 'false', '1', '0'].includes(trustProxyRaw)) {
    throw new Error('AUTH_TRUST_PROXY must be true or false');
  }
  const trustProxy = trustProxyRaw === 'true' || trustProxyRaw === '1';

  const authRevocationCleanupIntervalSeconds = parsePositiveInt(
    'AUTH_REVOCATION_CLEANUP_INTERVAL_SECONDS',
    env.AUTH_REVOCATION_CLEANUP_INTERVAL_SECONDS?.trim() || String(DEFAULT_AUTH_REVOCATION_CLEANUP_INTERVAL_SECONDS),
    1,
  );

  const corsOrigins = parseCorsOrigins(env);
  const bodyLimit = env.BODY_LIMIT?.trim() || DEFAULT_BODY_LIMIT;
  if (!/^\d+(kb|mb|b)?$/i.test(bodyLimit)) throw new Error('BODY_LIMIT is invalid');
  const dbRuntimeRole = env.DB_RUNTIME_ROLE?.trim() || DEFAULT_DB_RUNTIME_ROLE;
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(dbRuntimeRole)) throw new Error('DB_RUNTIME_ROLE is invalid');

  return {
    databaseUrl,
    port,
    corsOrigin: corsOrigins[0]!,
    corsOrigins,
    authTokenSecret,
    authTokenTtlSeconds,
    authTokenAudience,
    authTokenIssuer,
    loginThrottleWindowSeconds,
    loginThrottleLimit,
    trustProxy,
    authRevocationCleanupIntervalSeconds,
    bodyLimit,
    dbRuntimeRole,
  };
}
