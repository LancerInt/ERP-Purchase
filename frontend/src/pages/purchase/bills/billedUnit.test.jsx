import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../utils/api.js', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
import { billedQtyUom, packingLineToBillLine } from './new.jsx';

// PUR-2026-00017 (Rammia): counted 9,232 NOS of "5 kg liner cover", billed
// "HM natural plain bags 12x16" 204.6 KG @ Rs.210 + 18% GST = 50,700.
const liner = {
  packaging_sku: 'p1', packaging_sku_name: '5 kg liner cover',
  quantity: '9232.0000', net_quantity: '9232.0000', uom: 'NOS',
  invoice_quantity: '204.6000', invoice_uom: 'KG',
  rate: '210.00', gst_percentage: '18.00', cgst_percentage: '9.00', sgst_percentage: '9.00', hsn_code: '39232990',
};

describe('Bill line from a receipt line billed in another unit', () => {
  it('uses the billed qty and unit, not the counted pieces', () => {
    const bl = packingLineToBillLine(liner);
    expect(bl.quantity).toBe('204.6');
    expect(bl.uom).toBe('KG');
    expect(bl.rate).toBe('210.00');
    expect(bl.amount).toBe('50699.88');          // not 9,232 x 210 x 1.18 = 22,87,689.60
    expect(bl.net_quantity).toBeNull();          // pieces vs kg are not compared
    expect(bl.diff_quantity).toBeNull();
  });

  it('a normal line (same unit) keeps its own qty, unit and the received check', () => {
    const bl = packingLineToBillLine({ ...liner, invoice_quantity: null, invoice_uom: '', quantity: '8250', net_quantity: '8200', rate: '2.93' });
    expect(bl.quantity).toBe('8250');
    expect(bl.uom).toBe('NOS');
    expect(bl.net_quantity).toBe(8200);
    expect(bl.diff_quantity).toBe(50);
  });

  it('billedQtyUom falls back to the counted qty when nothing was billed differently', () => {
    expect(billedQtyUom({}, 12, 'PCS')).toEqual({ qty: 12, uom: 'PCS', otherUnit: false });
    expect(billedQtyUom({ invoice_quantity: '204.6', invoice_uom: 'KG' }, 9232, 'NOS'))
      .toEqual({ qty: 204.6, uom: 'KG', otherUnit: true });
  });
});
