import { describe, it, expect } from 'vitest';
import { ApiError } from './api';

describe('ApiError', () => {
  it('carries status/code/message', () => {
    const e = new ApiError(409, 'CONFLICT', 'blocked');
    expect(e.status).toBe(409);
    expect(e.code).toBe('CONFLICT');
    expect(e.message).toBe('blocked');
    expect(e.name).toBe('ApiError');
  });
  it('maps network-style error shape', () => {
    const e = new ApiError(0, 'NETWORK_ERROR', 'Unable to reach the server. Check your connection and try again.');
    expect(e.status).toBe(0);
    expect(e.code).toBe('NETWORK_ERROR');
  });
});
