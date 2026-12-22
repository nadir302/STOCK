import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useAuth } from './auth';

describe('useAuth', () => {
  it('throws outside provider', () => {
    expect(() => renderHook(() => useAuth())).toThrow();
  });
});
