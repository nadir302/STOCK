import '../src/load-env.js';

// Integration tests always run against the isolated test database as the
// non-owner runtime role. The API's DATABASE_URL is redirected here; Prisma CLI
// migrations use TEST_MIGRATION_DATABASE_URL (owner role).
const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim();
if (!testDatabaseUrl) {
  throw new Error('TEST_DATABASE_URL is required for integration tests');
}
process.env.DATABASE_URL = testDatabaseUrl;
process.env.AUTH_TOKEN_SECRET =
  process.env.AUTH_TOKEN_SECRET?.trim() || 'integration-test-auth-token-secret-0123456789';
process.env.AUTH_TOKEN_AUDIENCE = process.env.AUTH_TOKEN_AUDIENCE?.trim() || 'stockflow-api';
process.env.AUTH_TOKEN_ISSUER = process.env.AUTH_TOKEN_ISSUER?.trim() || 'stockflow-auth';
process.env.AUTH_LOGIN_THROTTLE_WINDOW_SECONDS = process.env.AUTH_LOGIN_THROTTLE_WINDOW_SECONDS?.trim() || '60';
process.env.AUTH_LOGIN_THROTTLE_LIMIT = process.env.AUTH_LOGIN_THROTTLE_LIMIT?.trim() || '5';
process.env.AUTH_TRUST_PROXY = process.env.AUTH_TRUST_PROXY?.trim() || 'false';
process.env.AUTH_REVOCATION_CLEANUP_INTERVAL_SECONDS = process.env.AUTH_REVOCATION_CLEANUP_INTERVAL_SECONDS?.trim() || '900';
