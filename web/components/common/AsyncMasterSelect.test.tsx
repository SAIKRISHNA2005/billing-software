import React from 'react';
import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AsyncMasterSelect, ENTITY_SINGULAR_LABELS } from './AsyncMasterSelect';

vi.mock('@/lib/api/client', () => ({
  apiClient: {
    get: vi.fn().mockResolvedValue({ data: { success: true, data: [] } }),
    post: vi.fn(),
  },
}));

describe('AsyncMasterSelect — Entity Singular Labels & Quick-Add Wording', () => {
  beforeAll(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('maps every master entity key to a grammatically correct singular label', () => {
    expect(ENTITY_SINGULAR_LABELS).toEqual({
      companies: 'Company',
      clients: 'Client',
      vendors: 'Vendor',
      vehicles: 'Vehicle',
      drivers: 'Driver',
      containers: 'Container',
    });
    for (const label of Object.values(ENTITY_SINGULAR_LABELS)) {
      expect(label).not.toMatch(/companie/i);
      expect(label[0]).toBe(label[0].toUpperCase());
    }
  });

  it('renders "Add New Company" and "Company name is required" in the Quick-Add modal', async () => {
    render(<AsyncMasterSelect entity="companies" placeholder="Search company..." />);

    const combobox = screen.getByRole('combobox');
    fireEvent.mouseDown(combobox);

    const addBtn = await screen.findByRole('button', { name: /\+ Add New Company/i });
    expect(addBtn).toBeTruthy();
    expect(screen.queryByText(/companie/i)).toBeNull();

    fireEvent.click(addBtn);

    expect(await screen.findByText('Add New Company')).toBeTruthy();
    expect(screen.getByText('Company Name')).toBeTruthy();
    expect(screen.getByPlaceholderText('Enter Company Name')).toBeTruthy();

    const createBtn = screen.getByRole('button', { name: 'Create' });
    fireEvent.click(createBtn);

    await waitFor(() => {
      expect(screen.getByText('Company name is required')).toBeTruthy();
    });
  });

  it('renders proper singular wording for clients, vendors, vehicles, and drivers', async () => {
    const cases: Array<['clients' | 'vendors' | 'vehicles' | 'drivers', string]> = [
      ['clients', 'Client'],
      ['vendors', 'Vendor'],
      ['vehicles', 'Vehicle'],
      ['drivers', 'Driver'],
    ];

    for (const [entity, expected] of cases) {
      const { unmount } = render(<AsyncMasterSelect entity={entity} />);
      fireEvent.mouseDown(screen.getByRole('combobox'));
      expect(await screen.findByRole('button', { name: new RegExp(`\\+ Add New ${expected}$`) })).toBeTruthy();
      unmount();
    }
  });

  it('respects an explicit entityLabel override', async () => {
    render(<AsyncMasterSelect entity="companies" entityLabel="Operating Firm" />);
    fireEvent.mouseDown(screen.getByRole('combobox'));
    expect(await screen.findByRole('button', { name: /\+ Add New Operating Firm$/ })).toBeTruthy();
  });
});
