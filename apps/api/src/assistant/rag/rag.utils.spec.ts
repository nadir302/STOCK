import { describe, expect, it } from '@jest/globals';
import { chunkText, clip, cosineSimilarity, normalizeText, safeSnippet, sha256 } from './rag.utils.js';

describe('rag.utils', () => {
  it('normalizes whitespace and line endings', () => {
    expect(normalizeText('  hello\r\n\n\nworld   \t ok  ')).toBe('hello\n\nworld ok');
  });

  it('creates stable sha256 hashes', () => {
    expect(sha256('abc')).toBe(sha256('abc'));
    expect(sha256('abc')).not.toBe(sha256('abcd'));
  });

  it('chunks long text with overlap and preserves content', () => {
    const text = 'A'.repeat(50) + '. ' + 'B'.repeat(50) + '. ' + 'C'.repeat(50);
    const chunks = chunkText(text, { maxChars: 60, overlap: 10 });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= 60)).toBe(true);
    expect(chunks.join(' ')).toContain('AAAA');
    expect(chunks.join(' ')).toContain('CCCC');
  });

  it('returns empty chunks for empty content', () => {
    expect(chunkText('   \n  ', { maxChars: 100, overlap: 10 })).toEqual([]);
  });

  it('clips long text', () => {
    expect(clip('hello world', 8)).toBe('hello w…');
  });

  it('computes cosine similarity', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosineSimilarity([1, 1], [1, 1])).toBeCloseTo(1);
  });

  it('rejects invalid similarity inputs', () => {
    expect(cosineSimilarity([], [])).toBe(-1);
    expect(cosineSimilarity([1, 2], [1])).toBe(-1);
    expect(cosineSimilarity([1, NaN], [1, 1])).toBe(-1);
    expect(cosineSimilarity([1, Infinity], [1, 1])).toBe(-1);
    expect(cosineSimilarity([0, 0], [0, 0])).toBe(-1);
  });

  it('builds safe snippets', () => {
    expect(safeSnippet('  hello\nworld  ', 100)).toBe('hello world');
  });
});
