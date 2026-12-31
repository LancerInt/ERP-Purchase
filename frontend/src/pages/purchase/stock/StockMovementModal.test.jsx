import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../../utils/api.js', () => ({ default: { post: vi.fn() } }));
vi.mock('react-hot-toast', () => {
  const toast = vi.fn();
  toast.error = vi.fn();
  toast.success = vi.fn();
  return { default: toast };
});
// Voice: a stand-in mic that "hears" a fixed phrase when tapped.
vi.mock('../../../components/common/VoiceDictation.jsx', async (orig) => {
  const real = await orig();
  return {
    ...real,
    default: ({ onText, title }) => (
      <button type="button" aria-label={title} onClick={() => onText('cracked while unloading')}>mic</button>
    ),
  };
});
import apiClient from '../../../utils/api.js';
import StockMovementModal from './StockMovementModal.jsx';

const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const props = (over = {}) => ({
  productId: 'p1', productName: 'Container Naga 100 ml', uom: 'pcs',
  warehouses: [{ id: 'w1', name: 'TVP-SS', on_hand: 31485, opening_date: '2026-12-27' }],
  defaultWarehouseId: 'w1', defaultDate: today, onClose: vi.fn(), onSaved: vi.fn(), ...over,
});

describe('Record stock movement box', () => {
  beforeEach(() => { apiClient.post.mockReset(); localStorage.clear(); });

  it('shows the item unit as fixed text, not a box to type in', () => {
    render(<StockMovementModal {...props()} />);
    expect(screen.getByTitle("The item's unit")).toHaveTextContent('PCS');
    expect(screen.queryByPlaceholderText('PCS')).toBeNull();
  });

  it('voice language: only English and Tamil', () => {
    render(<StockMovementModal {...props()} />);
    const opts = [...screen.getByLabelText('Voice language').options].map((o) => o.textContent);
    expect(opts).toEqual(['English', 'தமிழ்']);
  });

  it('voice fills the note and the entry saves with unit, note and warehouse', async () => {
    apiClient.post.mockResolvedValue({ data: {} });
    const p = props();
    render(<StockMovementModal {...p} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Damage' }));
    fireEvent.change(screen.getByPlaceholderText('0'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Say the reason' }));
    expect(screen.getByLabelText(/Reason/)).toHaveValue('cracked while unloading');
    fireEvent.click(screen.getByRole('button', { name: 'Save damage' }));
    await waitFor(() => expect(p.onSaved).toHaveBeenCalled());
    expect(apiClient.post).toHaveBeenCalledWith('/api/purchase/stock/', expect.objectContaining({
      action: 'issue', movement_type: 'DAMAGE', product: 'p1', warehouse: 'w1', quantity: '10',
      uom: 'PCS', note: 'cracked while unloading',
    }));
  });

  it('blocks more than in stock before saving', () => {
    render(<StockMovementModal {...props()} />);
    fireEvent.change(screen.getByPlaceholderText('0'), { target: { value: '40000' } });
    expect(screen.getByText(/Only 31,485 in stock here/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save used' })).toBeDisabled();
  });

  it('damage needs a reason', async () => {
    render(<StockMovementModal {...props()} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Damage' }));
    fireEvent.change(screen.getByPlaceholderText('0'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save damage' }));
    expect(await screen.findByText('Give a reason for the damage or scrap.')).toBeInTheDocument();
    expect(apiClient.post).not.toHaveBeenCalled();
  });
});
