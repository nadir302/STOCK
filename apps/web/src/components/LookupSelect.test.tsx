import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LookupSelect } from './LookupSelect';

vi.mock('../lib/api', () => ({ api: { get: vi.fn().mockResolvedValue([{ id: 'p1', sku: 'SKU1', name: 'Prod 1' }]) } }));

function wrap(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe('LookupSelect', () => {
  it('renders label and loads options', async () => {
    wrap(<LookupSelect label="Product" required value="" onChange={() => {}} path="/api/v1/products" getOption={(p: any) => ({ value: p.id, label: p.sku, hint: p.name })} />);
    expect(screen.getByText('Product *')).toBeInTheDocument();
    expect(await screen.findByRole('option', { name: /SKU1/ })).toBeInTheDocument();
  });
});
