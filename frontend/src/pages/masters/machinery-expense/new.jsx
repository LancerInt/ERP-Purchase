import CustomSelect from "@/components/ui/CustomSelect";
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import apiClient from '../../../utils/api.js';
import EditGate from '../../../components/common/EditGate.jsx';
import { cleanFormData, getApiErrorMessage } from '../../../utils/formHelpers.js';
import useLookup from '../../../hooks/useLookup.js';
import usePermissions from '../../../hooks/usePermissions.js';

// Category is sourced from /api/expense-categories/ — a curated
// master that's read-only over the API. Only a superuser can add new
// categories from the Django admin panel.
export default function CreateMachineryExpense() {
  const navigate = useNavigate();
  const { canCreate } = usePermissions();
  const editable = canCreate('Machinery Expense');
  const [isSaving, setIsSaving] = useState(false);
  const [formData, setFormData] = useState({
    company: '', warehouse: '',
    category: '',
    name: '', notes: '',
  });

  const { options: companies } = useLookup('/api/companies/');
  const { options: warehouses } = useLookup(
    formData.company ? `/api/warehouses/?company=${formData.company}` : null,
  );
  const { options: categories } = useLookup('/api/expense-categories/');

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };
  const handleCompanyChange = (e) =>
    setFormData((prev) => ({
      ...prev, company: e.target.value, warehouse: '',
    }));

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!formData.company || !formData.warehouse || !formData.name) {
      toast.error('Company, Warehouse and Name are required.');
      return;
    }
    setIsSaving(true);
    try {
      const payload = cleanFormData({
        company:   formData.company,
        warehouse: formData.warehouse,
        category:  formData.category || null,
        name:      formData.name,
        notes:     formData.notes,
      });
      await apiClient.post('/api/machinery-expenses/', payload);
      toast.success('Expense created');
      navigate(-1);
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    } finally {
      setIsSaving(false);
    }
  };

  const inputClass =
    'w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400';

  return (
    <MainLayout>
      <PageHeader
        title="Create Machinery Expense"
        breadcrumbs={[
          { label: 'Masters', href: '/masters' },
          { label: 'Machinery Expense', href: '/masters/machinery-expense' },
          { label: 'Create New' },
        ]}
      />

      <form onSubmit={handleSubmit}>
        <EditGate canEdit={editable} className="divide-y divide-slate-100 compact-sections">
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <header className="px-4 sm:px-6 py-4 border-b border-slate-100">
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-primary-600">Expense details</h3>
          </header>

          <div className="px-4 sm:px-6 py-5 grid grid-cols-1 sm:grid-cols-2 gap-x-2 gap-y-1">
            <div>
              <label className="block text-[10px] font-medium text-slate-500 mb-0">Company <span className="text-red-500">*</span></label>
              <CustomSelect name="company" value={formData.company} onChange={handleCompanyChange} required className={inputClass}>
                <option value="">Select…</option>
                {companies.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </CustomSelect>
            </div>

            <div>
              <label className="block text-[10px] font-medium text-slate-500 mb-0">Warehouse <span className="text-red-500">*</span></label>
              <CustomSelect
                name="warehouse" value={formData.warehouse} onChange={handleChange}
                required disabled={!formData.company}
                className={`${inputClass} disabled:bg-slate-100 disabled:cursor-not-allowed`}
              >
                <option value="">{formData.company ? 'Select…' : 'Pick company first…'}</option>
                {warehouses.map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}
              </CustomSelect>
            </div>

            <div className="col-span-1">
              <label className="block text-[10px] font-medium text-slate-500 mb-0">Category</label>
              <CustomSelect name="category" value={formData.category} onChange={handleChange} className={inputClass}>
                <option value="">{categories.length === 0 ? 'No categories — add via Django admin' : 'Select…'}</option>
                {categories.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </CustomSelect>
              <p className="text-[11px] text-slate-500 mt-1">
                New categories are added by an admin from the Django admin panel.
              </p>
            </div>

            <div className="col-span-1">
              <label className="block text-[10px] font-medium text-slate-500 mb-0">Expense Name <span className="text-red-500">*</span></label>
              <input
                type="text" name="name" value={formData.name} onChange={handleChange}
                required className={inputClass} placeholder="Enter expense name"
              />
            </div>

            <div className="col-span-1">
              <label className="block text-[10px] font-medium text-slate-500 mb-0">Notes</label>
              <textarea name="notes" value={formData.notes} onChange={handleChange} className={inputClass} />
            </div>
          </div>
        </div>

        <div className="sm:hidden flex gap-2 pt-3 border-t border-slate-200">
          <button type="button" onClick={() => navigate(-1)}
            className="flex-1 px-4 py-2.5 border border-slate-200 rounded text-xs font-medium text-slate-700">Cancel</button>
          <button type="submit" disabled={isSaving}
            className="flex-1 px-4 py-2.5 bg-blue-600 text-white rounded text-xs font-medium disabled:opacity-50">
            {isSaving ? 'Saving…' : 'Save'}
          </button>
        </div>
        <div className="hidden sm:flex justify-end gap-x-2.5 gap-y-1 pt-2">
          <button type="button" onClick={() => navigate(-1)}
            className="px-4 sm:px-5 py-2 border border-slate-200 rounded text-xs font-medium text-slate-700 hover:bg-slate-50">Cancel</button>
          <button type="submit" disabled={isSaving}
            className="px-4 sm:px-5 py-2 bg-blue-600 text-white rounded text-xs font-medium hover:bg-blue-700 disabled:opacity-50">
            {isSaving ? 'Saving…' : 'Save'}
          </button>
        </div>
        </EditGate>
      </form>
    </MainLayout>
  );
}
