import CustomSelect from "@/components/ui/CustomSelect";
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import apiClient from '../../../utils/api.js';
import EditGate from '../../../components/common/EditGate.jsx';
import { cleanFormData, getApiErrorMessage } from '../../../utils/formHelpers.js';
import usePermissions from '../../../hooks/usePermissions.js';

export default function CreateRole() {
  const navigate = useNavigate();
  const { canCreate } = usePermissions();
  const editable = canCreate('Role');
  const [isLoading, setIsLoading] = useState(false);
  const [formData, setFormData] = useState({
    role_code: '',
    role_name: '',
    data_scope: '',
    module_permissions: '',
    default_share_rules: '',
    active_flag: true,
  });

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target;
    setFormData(prev => ({ ...prev, [name]: type === 'checkbox' ? checked : value }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setIsLoading(true);
    try {
      const payload = cleanFormData(formData);
      if (import.meta.env.DEV) console.log('[CreateRole] payload:', payload);
      await apiClient.post('/api/roles/', payload);
      toast.success('Role created successfully!');
      navigate(-1);
    } catch (error) {
      if (import.meta.env.DEV) console.error('[CreateRole] error:', error.response?.data);
      toast.error(getApiErrorMessage(error));
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <MainLayout>
      <PageHeader
        title="Create Role"
        breadcrumbs={[
          { label: 'Masters', href: '/masters' },
          { label: 'Roles', href: '/masters/roles' },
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
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Role Code <span className="text-red-500">*</span></label>
                <input type="text" name="role_code" value={formData.role_code} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="Enter role code" />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Role Name <span className="text-red-500">*</span></label>
                <input type="text" name="role_name" value={formData.role_name} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="Enter role name" />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Data Scope <span className="text-red-500">*</span></label>
                <CustomSelect name="data_scope" value={formData.data_scope} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400">
                  <option value="">Select...</option>
                  <option value="Global">Global</option>
                  <option value="Company">Company</option>
                  <option value="Warehouse">Warehouse</option>
                </CustomSelect>
              </div>
              <div className="flex items-center gap-2">
                <input type="checkbox" name="active_flag" checked={formData.active_flag} onChange={handleChange} className="rounded border-slate-200" />
                <label className="text-xs text-slate-600">Active</label>
              </div>
            </div>
          </div>

          {/* Section: Permissions */}
          <div>
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-primary-600 mb-0.5 pb-0 border-b border-slate-100">Permissions</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-2 gap-y-1">
              <div className="col-span-1">
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Module Permissions (JSON) <span className="text-red-500">*</span></label>
                <textarea name="module_permissions" value={formData.module_permissions} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder='e.g., {"masters": ["read", "write"], "inventory": ["read"]}' />
              </div>
            </div>
          </div>

          {/* Section: Share Rules */}
          <div>
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-primary-600 mb-0.5 pb-0 border-b border-slate-100">Share Rules</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-2 gap-y-1">
              <div className="col-span-1">
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Default Share Rules</label>
                <textarea name="default_share_rules" value={formData.default_share_rules} onChange={handleChange} className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder='e.g., {"visibility": "own_company", "edit": "own_records"}' />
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
