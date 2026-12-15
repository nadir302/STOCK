import { hash, verify } from '@node-rs/argon2';
import type { Options } from '@node-rs/argon2';

// Algorithm.Argon2id is numeric value 2 in @node-rs/argon2. Using the numeric
// value avoids accessing an ambient const enum under isolatedModules.
export const PASSWORD_HASH_OPTIONS: Options = {
  algorithm: 2,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
};

export async function hashPassword(password: string): Promise<string> {
  return hash(password, PASSWORD_HASH_OPTIONS);
}

export async function verifyPassword(
  passwordHash: string,
  password: string,
): Promise<boolean> {
  if (!passwordHash.startsWith('$argon2id$')) {
    return false;
  }
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}
