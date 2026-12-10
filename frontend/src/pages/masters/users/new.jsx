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

export default function CreateUser() {
  const navigate = useNavigate();
  const { canCreate } = usePermissions();
  const editable = canCreate('User');
  const [selectedCompany, setSelectedCompany] = useState('');
  const { options: companyOptions } = useLookup('/api/companies/');
  const { options: staffMembers } = useLookup('/api/hr/staff/');
  const [isLoading, setIsLoading] = useState(false);
  const [formData, setFormData] = useState({
    portal_user_id: '',
    primary_email: '',
    mobile: '',
    employee_record: '',
    default_warehouse: '',
    status: '',
    notes: '',
  });

  const { options: warehouses } = useLookup(
    selectedCompany ? `/api/warehouses/?company=${selectedCompany}` : null
  );

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target;
    setFormData(prev => ({ ...prev, [name]: type === 'checkbox' ? checked : value }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setIsLoading(true);
    try {
      const payload = cleanFormData(formData);
      if (import.meta.env.DEV) console.log('[CreateUser] payload:', payload);
      await apiClient.post('/api/users/', payload);
      toast.success('User created successfully!');
      navigate(-1);
    } catch (error) {
      if (import.meta.env.DEV) console.error('[CreateUser] error:', error.response?.data);
      toast.error(getApiErrorMessage(error));
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <MainLayout>
      <PageHeader
        title="Create User"
        breadcrumbs={[
          { label: 'Masters', href: '/masters' },
          { label: 'Users', href: '/masters/users' },
          { label: 'Create New' },
        ]}
      />
      <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
        <form onSubmit={handleSubmit}>
          <EditGate canEdit={editable} className="divide-y divide-slate-100 compact-sections">
          {/* Section: Basic Information */}
          <div>
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-primary-600 mb-0.5 pb-0 border-b border-slate-100">Basic Information</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-2 gap-y-1">
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Portal User ID <span className="text-red-500">*</span></label>
                <input type="text" name="portal_user_id" value={formData.portal_user_id} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="Enter portal user ID" />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Primary Email <span className="text-red-500">*</span></label>
                <input type="email" name="primary_email" value={formData.primary_email} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="Enter primary email" />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Mobile</label>
                <input type="text" name="mobile" value={formData.mobile} onChange={handleChange} className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="Enter mobile number" />
              </div>
            </div>
          </div>

          {/* Section: Settings */}
          <div>
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-primary-600 mb-0.5 pb-0 border-b border-slate-100">Settings</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-2 gap-y-1">
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Employee Record</label>
                <CustomSelect name="employee_record" value={formData.employee_record} onChange={handleChange} className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400">
                  <option value="">Select...</option>
                  {staffMembers.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                </CustomSelect>
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Company</label>
                <CustomSelect value={selectedCompany} onChange={(e) => { setSelectedCompany(e.target.value); setFormData(prev => ({ ...prev, default_warehouse: '' })); }} className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400">
                  <option value="">Select...</option>
                  {companyOptions.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                </CustomSelect>
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Default Warehouse</label>
                <CustomSelect name="default_warehouse" value={formData.default_warehouse} onChange={handleChange} disabled={!selectedCompany} className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400 disabled:bg-slate-100 disabled:cursor-not-allowed">
                  <option value="">{selectedCompany ? 'Select...' : 'Select company first...'}</option>
                  {warehouses.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                </CustomSelect>
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Status <span className="text-red-500">*</span></label>
                <CustomSelect name="status" value={formData.status} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400">
                  <option value="">Select...</option>
                  <option value="Active">Active</option>
                  <option value="Suspended">Suspended</option>
                </CustomSelect>
              </div>
            </div>
          </div>

          {/* Section: Additional */}
          <div>
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-primary-600 mb-0.5 pb-0 border-b border-slate-100">Additional</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-2 gap-y-1">
              <div className="col-span-1">
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Notes</label>
                <textarea name="notes" value={formData.notes} onChange={handleChange} className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" />
              </div>
            </div>
          </div>

          {/* Actions */}
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 px-2 py-1 border-t border-slate-100 bg-slate-50/50">
            <button type="button" onClick={() => navigate(-1)} className="px-3 py-1 border border-slate-200 rounded text-[11px] font-semibold text-slate-600 hover:bg-slate-50">Cancel</button>
            <button type="submit" disabled={isLoading} className="px-3 py-1 bg-primary-600 text-white rounded text-xs font-semibold hover:bg-primary-700 disabled:opacity-50">{isLoading ? 'Saving...' : 'Save'}</button>
          </div>
          </EditGate>
        </form>
      </div>
    </MainLayout>
  );
}
