// Mirrors master.Product.GOODS_SUB_TYPE_CHOICES.
export const MATERIAL_TYPES = [
  { value: 'RAW_MATERIAL',     label: 'Raw Material' },
  { value: 'PACKING_MATERIAL', label: 'Packing Material' },
  { value: 'FINISHED_GOOD',    label: 'Finished Good' },
  { value: 'SEMI_FINISHED',    label: 'Semi Finished' },
  { value: 'TRADED_PRODUCTS',  label: 'Traded Products' },
  { value: 'CAPITAL_GOOD',     label: 'Capital Good' },
  { value: 'MACHINE_SPARES',   label: 'Machine Spares' },
  { value: 'CONSUMABLES',      label: 'Consumables' },
];

export const MATERIAL_TYPE_VALUES = new Set(MATERIAL_TYPES.map(t => t.value));

export const materialTypeLabel = (v) => MATERIAL_TYPES.find(t => t.value === v)?.label || '';

// A saved receipt has no stored material type — derive it from its lines.
// Packing rows only → PACKING_MATERIAL; otherwise the first goods product's
// master type (falling back to the line's own category).
export function deriveReceiptMaterialType(receiptLines, packingLines, productTypeById) {
  const goods = (receiptLines || []).filter(l => l.product);
  if ((packingLines || []).some(p => p.packaging_sku) && goods.length === 0) return 'PACKING_MATERIAL';
  const first = goods[0];
  if (!first) return '';
  const cat = (productTypeById[first.product] || first.category || '').toString().trim().toUpperCase();
  return MATERIAL_TYPE_VALUES.has(cat) ? cat : '';
}
