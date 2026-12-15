import { hashPassword, verifyPassword } from './password.js';

describe('password hashing', () => {
  it('produces an Argon2id PHC hash that verifies the original password only', async () => {
    const passwordHash = await hashPassword('correct horse battery staple');

    expect(passwordHash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(passwordHash, 'correct horse battery staple')).toBe(
      true,
    );
    expect(await verifyPassword(passwordHash, 'wrong password')).toBe(false);
  });

  it('rejects hashes that are not Argon2id or are malformed', async () => {
    expect(await verifyPassword('not-a-hash', 'anything')).toBe(false);
    expect(await verifyPassword('$argon2id$malformed', 'anything')).toBe(false);
  });
});
