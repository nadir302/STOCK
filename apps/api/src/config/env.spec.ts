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
      authTokenSecret: validAuthTokenSecret,
      authTokenTtlSeconds: 28800,
      authTokenAudience: 'stockflow-api',
      authTokenIssuer: 'stockflow-auth',
      loginThrottleWindowSeconds: 60,
      loginThrottleLimit: 10,
      trustProxy: false,
      authRevocationCleanupIntervalSeconds: 900,
    });
  });

  it('rejects a missing DATABASE_URL without exposing any secret', () => {
    expect(() => loadAppConfig({ AUTH_TOKEN_SECRET: validAuthTokenSecret })).toThrow(
      'DATABASE_URL is required',
    );
  });

  it('rejects a missing AUTH_TOKEN_SECRET', () => {
    expect(() => loadAppConfig({ DATABASE_URL: validDatabaseUrl })).toThrow(
      'AUTH_TOKEN_SECRET is required',
    );
  });

  it('rejects a non-PostgreSQL DATABASE_URL', () => {
    expect(() =>
      loadAppConfig({
        DATABASE_URL: 'mysql://user:password@localhost:3306/db',
        AUTH_TOKEN_SECRET: validAuthTokenSecret,
      }),
    ).toThrow('DATABASE_URL must use the postgresql:// scheme');
  });

  it.each(['0', '65536', 'abc', '3000.5'])(
    'rejects invalid API_PORT value %s',
    (apiPort) => {
      expect(() =>
        loadAppConfig({
          DATABASE_URL: validDatabaseUrl,
          AUTH_TOKEN_SECRET: validAuthTokenSecret,
          API_PORT: apiPort,
        }),
      ).toThrow('API_PORT must be an integer between 1 and 65535');
    },
  );

  it('accepts explicit port and CORS origin values', () => {
    expect(
      loadAppConfig({
        DATABASE_URL: validDatabaseUrl,
        AUTH_TOKEN_SECRET: validAuthTokenSecret,
        API_PORT: '4100',
        CORS_ORIGIN: 'https://stockflow.example.test',
      }),
    ).toEqual({
      databaseUrl: validDatabaseUrl,
      port: 4100,
      corsOrigin: 'https://stockflow.example.test',
      authTokenSecret: validAuthTokenSecret,
      authTokenTtlSeconds: 28800,
      authTokenAudience: 'stockflow-api',
      authTokenIssuer: 'stockflow-auth',
      loginThrottleWindowSeconds: 60,
      loginThrottleLimit: 10,
      trustProxy: false,
      authRevocationCleanupIntervalSeconds: 900,
    });
  });
});
