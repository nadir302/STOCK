import { resolve } from 'node:path';
import { config } from 'dotenv';

// Loads the repository-root .env for local development. Existing process
// environment variables take precedence, so production never depends on a file.
config({
  path: resolve(import.meta.dirname, '../../../.env'),
  quiet: true,
});
