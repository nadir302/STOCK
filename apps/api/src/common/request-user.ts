import { AppError } from './errors.js';
import type { RequestUser } from '../auth/auth.types.js';

export function requireUser(user: RequestUser | undefined): RequestUser {
  if (!user) {
    throw new AppError('UNAUTHORIZED');
  }
  return user;
}
