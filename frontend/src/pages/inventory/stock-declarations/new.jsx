import { useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import CustomSelect from '@/components/ui/CustomSelect';
import CreatableSelect from '@/components/ui/CreatableSelect';
import apiClient from '../../../utils/api.js';
import { getApiErrorMessage } from '../../../utils/formHelpers.js';
import useLookup from '../../../hooks/useLookup.js';
import { UOM_OPTIONS } from '../../../constants/uom.js';

export default function NewStockDeclaration() {
  const navigate = useNavigate();
  const [saving, setSaving] = useState(false);
  const [selectedCompany, setSelectedCompany] = useState('');

  const { options: companyOptions } = useLookup('/api/companies/');
  const { options: warehouseOptions } = useLookup(
    selectedCompany ? `/api/warehouses/?company=${selectedCompany}&scope=true` : null
  );
  const { raw: productsRaw } = useLookup('/api/products/');

  const [formData, setFormData] = useState({
    product: '',
    product_name: '',
    specification: '',
    quantity: '',
    uom: 'KG',
    warehouse: '',
    godown: '',
  });

  const { options: godownOptions } = useLookup(
    formData.warehouse ? `/api/godowns/?warehouse=${formData.warehouse}` : null
  );

  const allProducts = useMemo(() => productsRaw || [], [productsRaw]);

  const productLabels = useMemo(() =>
    allProducts.map(p => `${p.sku_code ? p.sku_code + ' — ' : ''}${p.product_name}`),
    [allProducts]);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const handleCompanyChange = (e) => {
    setSelectedCompany(e.target.value);
    setFormData((prev) => ({ ...prev, warehouse: '', godown: '', product: '', product_name: '' }));
  };

  const handleWarehouseChange = (e) => {
    setFormData((prev) => ({ ...prev, warehouse: e.target.value, godown: '', product: '', product_name: '' }));
  };

  const handleProductChange = (e) => {
    const val = e.target.value;
    const matched = allProducts.find(p => {
      const label = `${p.sku_code ? p.sku_code + ' — ' : ''}${p.product_name}`;
      return label === val;
    });
    if (matched) {
      setFormData((prev) => ({
        ...prev,
        product: matched.id,
        product_name: matched.product_name,
        uom: matched.uom || prev.uom,
      }));
    } else {
      setFormData((prev) => ({ ...prev, product: '', product_name: val }));
    }
  };

  const isNewProduct = !formData.product && formData.product_name.trim() !== '';

  const handleSubmit = async (e) => {
    e.preventDefault();
    const name = formData.product_name.trim();
    if (!name) { toast.error('Product name is required'); return; }
    if (!formData.quantity || Number(formData.quantity) <= 0) { toast.error('Enter a valid quantity'); return; }
    if (!formData.warehouse) { toast.error('Select a warehouse'); return; }

    setSaving(true);
    try {
      const payload = {
        product_name: name,
        specification: formData.specification,
        quantity: formData.quantity,
        uom: formData.uom,
        warehouse: formData.warehouse,
        ...(formData.godown ? { godown: formData.godown } : {}),
      };
      if (formData.product) {
        payload.product = formData.product;
      }
      await apiClient.post('/api/inventory/stock-declarations/', payload);
      toast.success('Stock declaration submitted for approval');
      navigate('/inventory/stock-declarations');
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const matchedProd = formData.product ? allProducts.find(p => p.id === formData.product) : null;
  const displayValue = matchedProd
    ? `${matchedProd.sku_code ? matchedProd.sku_code + ' — ' : ''}${formData.product_name}`
    : formData.product_name;

  const inputClass = 'w-full h-[26px] px-1.5 py-0.5 border border-slate-200 rounded text-[11px] focus:outline-none focus:ring-1 focus:ring-primary-400 focus:border-primary-400';
  const labelClass = 'block text-[10px] font-medium text-slate-500 mb-0';

  return (
    <MainLayout>
      <PageHeader
        title="Opening Stock Declaration"
        hideCompanyFilter
        breadcrumbs={[
          { label: 'Inventory', href: '/inventory' },
          { label: 'Stock Declarations', href: '/inventory/stock-declarations' },
          { label: 'New' },
        ]}
      />

      <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
        <form onSubmit={handleSubmit}>
          <div className="divide-y divide-slate-100 compact-sections">
          <div>
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-primary-600 mb-0.5 pb-0 border-b border-slate-100">Location & Product</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-2 gap-y-1">
              <div>
                <label className={labelClass}>Company <span className="text-red-500">*</span></label>
                <CustomSelect name="company" value={selectedCompany} onChange={handleCompanyChange} className={inputClass}>
                  <option value="">Select company</option>
                  {companyOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </CustomSelect>
              </div>
              <div>
                <label className={labelClass}>Warehouse <span className="text-red-500">*</span></label>
                <CustomSelect name="warehouse" value={formData.warehouse} onChange={handleWarehouseChange} className={inputClass}>
                  <option value="">{selectedCompany ? 'Select warehouse' : 'Select company first'}</option>
                  {warehouseOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </CustomSelect>
              </div>
              <div>
                <label className={labelClass}>Godown</label>
                <CustomSelect name="godown" value={formData.godown} onChange={handleChange} className={inputClass}>
                  <option value="">{formData.warehouse ? 'Select godown' : 'Select warehouse first'}</option>
                  {godownOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </CustomSelect>
              </div>
              <div>
                <label className={labelClass}>
                  Product <span className="text-red-500">*</span>
                  {isNewProduct && <span className="ml-1 text-[9px] px-1 py-0 bg-amber-50 text-amber-700 border border-amber-200 rounded-full">New</span>}
                </label>
                <CreatableSelect name="product_name" value={displayValue} onChange={handleProductChange} options={productLabels} placeholder="Search product..." />
              </div>
            </div>
          </div>

          <div>
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-primary-600 mb-0.5 pb-0 border-b border-slate-100">Quantity & Details</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-2 gap-y-1">
              <div>
                <label className={labelClass}>Quantity <span className="text-red-500">*</span></label>
                <input name="quantity" type="number" step="0.001" min="0" value={formData.quantity} onChange={handleChange} placeholder="0.000" className={inputClass} />
              </div>
              <div>
                <label className={labelClass}>UOM</label>
                <CustomSelect name="uom" value={formData.uom} onChange={handleChange} className={inputClass}>
                  <option value="">Select UOM</option>
                  {UOM_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </CustomSelect>
              </div>
              <div className="sm:col-span-2">
                <label className={labelClass}>Specification</label>
                <input name="specification" value={formData.specification} onChange={handleChange} placeholder="Size, grade, material..." className={inputClass} />
              </div>
            </div>
          </div>

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 px-2 py-1 border-t border-slate-100 bg-slate-50/50">
            <button type="button" onClick={() => navigate('/inventory/stock-declarations')} className="px-3 py-1 text-[11px] font-semibold text-slate-600 bg-white border border-slate-200 rounded hover:bg-slate-50">Cancel</button>
            <button type="submit" disabled={saving} className="px-3 py-1 text-[11px] font-semibold text-white bg-primary-600 rounded hover:bg-primary-700 disabled:opacity-50">{saving ? 'Submitting...' : 'Submit Declaration'}</button>
          </div>
          </div>
        </form>
      </div>
    </MainLayout>
  );
}
