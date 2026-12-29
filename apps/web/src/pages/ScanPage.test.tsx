import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ScanPage } from './ScanPage';

const mockPost = vi.fn();
const mockHasAnyPermission = vi.fn();
vi.mock('../lib/api', () => ({ api: { post: (...args: unknown[]) => mockPost(...args) }, ApiError: class ApiError extends Error { code=''; details:any; constructor(s:number,c:string,m:string,d?:any){ super(m); this.code=c; this.details=d; } } }));
vi.mock('../lib/auth', () => ({ useAuth: () => ({ hasAnyPermission: (...p: string[]) => mockHasAnyPermission(...p) }) }));
vi.mock('react-router-dom', async () => { const actual = await vi.importActual<any>('react-router-dom'); return { ...actual, Link: ({children,to}:any)=><a href={to}>{children}</a> }; });

function wrap(ui: React.ReactElement) { const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } }); return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>); }

describe('ScanPage', () => {
  beforeEach(() => { mockPost.mockReset(); mockHasAnyPermission.mockReset(); });

  it('shows permission notice when user lacks read permissions', () => {
    mockHasAnyPermission.mockReturnValue(false);
    wrap(<ScanPage />);
    expect(screen.getByText(/relevant read permission/i)).toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('resolves a manual product code and shows read-only result', async () => {
    mockHasAnyPermission.mockReturnValue(true);
    mockPost.mockResolvedValue({ entityType: 'product', entityId: 'p1', resolvedBy: 'manual', entity: { id: 'p1', sku: 'SKU-1', name: 'Prod' }, actions: [{ label: 'Open product', route: '/products/p1', permission: 'products.read' }] });
    wrap(<ScanPage />);
    fireEvent.change(screen.getByPlaceholderText('SKU'), { target: { value: 'SKU-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));
    await waitFor(() => expect(mockPost).toHaveBeenCalled());
    expect(mockPost).toHaveBeenCalledWith('/api/v1/scan/resolve', { manual: { entityType: 'product', code: 'SKU-1' } });
    expect(await screen.findByText(/Resolved product/i)).toBeInTheDocument();
    expect(screen.getByText(/never executes stock movements/i)).toBeInTheDocument();
    expect(screen.getByText('Open product')).toBeInTheDocument();
  });
});
