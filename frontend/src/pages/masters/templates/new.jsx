import CustomDatePicker from "@/components/ui/CustomDatePicker";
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

export default function CreateTemplate() {
  const navigate = useNavigate();
  const { canCreate } = usePermissions();
  const editable = canCreate('Template');
  const [isLoading, setIsLoading] = useState(false);
  const [formData, setFormData] = useState({
    template_id: '',
    template_type: '',
    name: '',
    revision_no: '',
    effective_from: '',
    effective_to: '',
    requires_digital_signature: false,
    status: '',
    layout_json_xml: '',
    notes: '',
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
      if (import.meta.env.DEV) console.log('[CreateTemplate] payload:', payload);
      await apiClient.post('/api/templates/', payload);
      toast.success('Template created successfully!');
      navigate(-1);
    } catch (error) {
      if (import.meta.env.DEV) console.error('[CreateTemplate] error:', error.response?.data);
      toast.error(getApiErrorMessage(error));
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <MainLayout>
      <PageHeader
        title="Create Template"
        breadcrumbs={[
          { label: 'Masters', href: '/masters' },
          { label: 'Templates', href: '/masters/templates' },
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
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Template ID <span className="text-red-500">*</span></label>
                <input type="text" name="template_id" value={formData.template_id} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="Enter template ID" />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Template Type <span className="text-red-500">*</span></label>
                <CustomSelect name="template_type" value={formData.template_type} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400">
                  <option value="">Select...</option>
                  <option value="Production">Production</option>
                  <option value="QC Report">QC Report</option>
                  <option value="Job Work">Job Work</option>
                  <option value="Packing">Packing</option>
                  <option value="Invoice">Invoice</option>
                </CustomSelect>
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Name <span className="text-red-500">*</span></label>
                <input type="text" name="name" value={formData.name} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="Enter template name" />
              </div>
            </div>
          </div>

          {/* Section: Version & Validity */}
          <div>
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-primary-600 mb-0.5 pb-0 border-b border-slate-100">Version & Validity</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-2 gap-y-1">
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Revision No <span className="text-red-500">*</span></label>
                <input type="number" name="revision_no" value={formData.revision_no} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="Enter revision number" />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Effective From <span className="text-red-500">*</span></label>
                <CustomDatePicker name="effective_from" value={formData.effective_from} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Effective To</label>
                <CustomDatePicker name="effective_to" value={formData.effective_to} onChange={handleChange} className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Status <span className="text-red-500">*</span></label>
                <CustomSelect name="status" value={formData.status} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400">
                  <option value="">Select...</option>
                  <option value="Draft">Draft</option>
                  <option value="Active">Active</option>
                  <option value="Retired">Retired</option>
                </CustomSelect>
              </div>
              <div className="flex items-center gap-2">
                <input type="checkbox" name="requires_digital_signature" checked={formData.requires_digital_signature} onChange={handleChange} className="rounded border-slate-200" />
                <label className="text-xs text-slate-600">Requires Digital Signature</label>
              </div>
            </div>
          </div>

          {/* Section: Layout */}
          <div>
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-primary-600 mb-0.5 pb-0 border-b border-slate-100">Layout</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-2 gap-y-1">
              <div className="col-span-1">
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Layout JSON/XML</label>
                <textarea name="layout_json_xml" value={formData.layout_json_xml} onChange={handleChange} className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="Enter layout in JSON or XML format" />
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
