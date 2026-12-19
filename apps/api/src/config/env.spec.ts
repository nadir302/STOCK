import { loadAppConfig } from './env.js';

describe('loadAppConfig', () => {
  const validDatabaseUrl =
    'postgresql://stockflow:local-test-password@localhost:5433/stockflow?schema=public';
  const validAuthTokenSecret = 'test-auth-token-secret-0123456789abcd';

  it('loads a valid environment with defaults', () => {
    expect(
      loadAppConfig({
        DATABASE_URL: validDatabaseUrl,
        AUTH_TOKEN_SECRET: validAuthTokenSecret,
      }),
    ).toEqual({
      databaseUrl: validDatabaseUrl,
      port: 3000,
      corsOrigin: 'http://localhost:3001',
      corsOrigins: ['http://localhost:3001'],
      authTokenSecret: validAuthTokenSecret,
      authTokenTtlSeconds: 28800,
      authTokenAudience: 'stockflow-api',
      authTokenIssuer: 'stockflow-auth',
      loginThrottleWindowSeconds: 60,
      loginThrottleLimit: 10,
      trustProxy: false,
      authRevocationCleanupIntervalSeconds: 900,
      bodyLimit: '1mb',
      dbRuntimeRole: 'stockflow_runtime',
    });
  });

  it('rejects a missing DATABASE_URL without exposing any secret', () => {
    expect(() => loadAppConfig({ AUTH_TOKEN_SECRET: validAuthTokenSecret })).toThrow(
      'DATABASE_URL is required',
    );
  });

  it('rejects a missing AUTH_TOKEN_SECRET', () => {
    expect(() => loadAppConfig({ DATABASE_URL: validDatabaseUrl })).toThrow(
      'AUTH_TOKEN_SECRET is required (min 32 chars)',
    );
  });

  it('rejects an invalid DATABASE_URL', () => {
    expect(() =>
      loadAppConfig({ DATABASE_URL: 'mysql://localhost:3306/stockflow', AUTH_TOKEN_SECRET: validAuthTokenSecret }),
    ).toThrow('DATABASE_URL must use the postgresql:// scheme');
  });

  it('rejects an invalid API_PORT', () => {
    expect(() =>
      loadAppConfig({ DATABASE_URL: validDatabaseUrl, AUTH_TOKEN_SECRET: validAuthTokenSecret, API_PORT: '70000' }),
    ).toThrow('API_PORT must be an integer between 1 and 65535');
  });

  it('parses CORS allowlist and trust proxy', () => {
    const cfg = loadAppConfig({
      DATABASE_URL: validDatabaseUrl,
      AUTH_TOKEN_SECRET: validAuthTokenSecret,
      CORS_ORIGINS: 'https://a.example.com, https://b.example.com',
      TRUST_PROXY: 'true',
      BODY_LIMIT: '2mb',
      DB_RUNTIME_ROLE: 'stockflow_runtime',
    });
    expect(cfg.corsOrigins).toEqual(['https://a.example.com', 'https://b.example.com']);
    expect(cfg.corsOrigin).toBe('https://a.example.com');
    expect(cfg.trustProxy).toBe(true);
    expect(cfg.bodyLimit).toBe('2mb');
  });

  it('rejects invalid CORS origin', () => {
    expect(() =>
      loadAppConfig({ DATABASE_URL: validDatabaseUrl, AUTH_TOKEN_SECRET: validAuthTokenSecret, CORS_ORIGINS: 'not-a-url' }),
    ).toThrow('CORS origin is invalid: not-a-url');
  });
});
