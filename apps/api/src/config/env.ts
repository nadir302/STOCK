const DEFAULT_API_PORT = 3000;
const DEFAULT_CORS_ORIGIN = 'http://localhost:3001';

export interface AppConfig {
  databaseUrl: string;
  port: number;
  corsOrigin: string;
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

  return {
    databaseUrl,
    port,
    corsOrigin: env.CORS_ORIGIN?.trim() || DEFAULT_CORS_ORIGIN,
  };
}
