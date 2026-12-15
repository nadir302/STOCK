import '../src/load-env.js';

// Integration tests always run against the isolated test database as the
// non-owner runtime role. The API's DATABASE_URL is redirected here; Prisma CLI
// migrations use TEST_MIGRATION_DATABASE_URL (owner role).
const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim();
if (!testDatabaseUrl) {
  throw new Error('TEST_DATABASE_URL is required for integration tests');
}
process.env.DATABASE_URL = testDatabaseUrl;
