import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ModulePage } from './ModulePage';

describe('ModulePage', () => {
  it('renders planned AI center honestly', () => {
    render(<ModulePage title="AI Intelligence Center" subtitle="Planned capability — not operational." icon="sparkles" planned />);
    expect(screen.getByText('AI Intelligence Center')).toBeInTheDocument();
    expect(screen.getByText(/planned and not yet operational/i)).toBeInTheDocument();
    expect(screen.getByText(/No fake AI|not display fabricated/i)).toBeInTheDocument();
  });
  it('renders module overview without fake actions', () => {
    render(<ModulePage title="Procurement" subtitle="Suppliers" icon="shopping-cart" />);
    expect(screen.getByText('Procurement')).toBeInTheDocument();
    expect(screen.getByText(/endpoint-by-endpoint wiring/i)).toBeInTheDocument();
  });
});
