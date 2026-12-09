import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import apiClient from '../../../utils/api.js';
import { getApiErrorMessage } from '../../../utils/formHelpers.js';
import { clearLookupCache } from '../../../hooks/useLookup.js';

export default function CreateAdminRole() {
  const navigate = useNavigate();
  const [isLoading, setIsLoading] = useState(false);
  const [formData, setFormData] = useState({
    name: '',
    description: '',
    is_active: true,
    mfa_required: false,
  });

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target;
    setFormData(prev => ({ ...prev, [name]: type === 'checkbox' ? checked : value }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setIsLoading(true);
    try {
      const payload = {
        name: formData.name.trim(),
        description: formData.description.trim(),
        is_active: formData.is_active,
        mfa_required: formData.mfa_required,
      };
      if (import.meta.env.DEV) console.log('[CreateAdminRole] payload:', payload);
      await apiClient.post('/api/rbac/roles/', payload);
      clearLookupCache('/api/rbac/roles/');
      toast.success('Role created successfully!');
      navigate('/admin/roles');
    } catch (error) {
      if (import.meta.env.DEV) console.error('[CreateAdminRole] error:', error.response?.data);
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
          { label: 'Admin' },
          { label: 'Roles', href: '/admin/roles' },
          { label: 'Create New' },
        ]}
      />
      <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
        <form onSubmit={handleSubmit} className="divide-y divide-slate-100 compact-sections">
          {/* Section: Role Information */}
          <div>
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-primary-600 mb-0.5 pb-0 border-b border-slate-100">Role Information</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-2 gap-y-1">
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Role Name <span className="text-red-500">*</span></label>
                <input type="text" name="name" value={formData.name} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="e.g., Purchase Manager" />
              </div>
              <div className="flex items-center gap-2 pt-6">
                <input id="is_active" type="checkbox" name="is_active" checked={formData.is_active} onChange={handleChange} className="rounded border-slate-200" />
                <label htmlFor="is_active" className="text-xs text-slate-600">Active</label>
              </div>
              <div className="flex items-center gap-2 pt-6">
                <input id="mfa_required" type="checkbox" name="mfa_required" checked={formData.mfa_required} onChange={handleChange} className="rounded border-slate-200" />
                <label htmlFor="mfa_required" className="text-xs text-slate-600">Require two-factor login</label>
              </div>
            </div>
          </div>

          {/* Section: Description */}
          <div>
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-primary-600 mb-0.5 pb-0 border-b border-slate-100">Description</h3>
            <div className="grid grid-cols-1 gap-x-2 gap-y-1">
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Description</label>
                <textarea name="description" value={formData.description} onChange={handleChange} className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="Briefly describe this role's responsibilities" />
              </div>
            </div>
          </div>

          {/* Actions */}
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2 border-t">
            <button type="button" onClick={() => navigate(-1)} className="px-4 sm:px-5 py-2 border border-slate-200 rounded text-xs font-medium text-slate-700 hover:bg-slate-50">Cancel</button>
            <button type="submit" disabled={isLoading} className="px-4 sm:px-5 py-2 bg-primary-600 text-white rounded text-xs font-medium hover:bg-primary-700 disabled:opacity-50">{isLoading ? 'Saving...' : 'Save'}</button>
          </div>
        </form>
      </div>
    </MainLayout>
  );
}
