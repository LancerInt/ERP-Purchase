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
import useUnsavedChanges from '../../../hooks/useUnsavedChanges.js';

const INITIAL_FORM = {
  godown_code: '', warehouse: '', godown_name: '', storage_condition: '',
  capacity_uom: '', capacity_value: '', batch_tracking_enabled: false,
  default_qc_hold_area: false, active_flag: true, notes: '',
};

export default function CreateGodown() {
  const navigate = useNavigate();
  const { canCreate } = usePermissions();
  const editable = canCreate('Godown');
  const [selectedCompany, setSelectedCompany] = useState('');
  const { options: companies } = useLookup('/api/companies/');
  // Load every warehouse — Company is now an informational filter only,
  // not a constraint. The list is then de-duplicated by name so two
  // warehouses that share a name (e.g. TVP under UAI + TVP under SSB,
  // same physical site / different owning company) collapse into ONE
  // dropdown entry. First occurrence wins, so the godown ends up
  // attached to a single warehouse record regardless of which company
  // is selected above.
  const { options: warehousesAll } = useLookup('/api/warehouses/');
  const warehouses = (() => {
    const seen = new Set();
    return warehousesAll.filter(w => {
      const key = (w.label || '').trim().toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  })();
  const [isLoading, setIsLoading] = useState(false);
  const [formData, setFormData] = useState(INITIAL_FORM);
  // Warn on browser refresh/close once the user has entered anything unsaved.
  useUnsavedChanges(JSON.stringify(formData) !== JSON.stringify(INITIAL_FORM));

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target;
    setFormData(prev => ({ ...prev, [name]: type === 'checkbox' ? checked : value }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setIsLoading(true);
    try {
      const payload = cleanFormData(formData);
      if (import.meta.env.DEV) console.log('[CreateGodown] payload:', payload);
      await apiClient.post('/api/godowns/', payload);
      toast.success('Godown created successfully!');
      navigate(-1);
    } catch (error) {
      if (import.meta.env.DEV) console.error('[CreateGodown] error:', error.response?.data);
      toast.error(getApiErrorMessage(error));
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <MainLayout>
      <PageHeader
        title="Create Godown"
        breadcrumbs={[
          { label: 'Masters', href: '/masters' },
          { label: 'Godown', href: '/masters/godown' },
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
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Godown Code <span className="text-red-500">*</span></label>
                <input type="text" name="godown_code" value={formData.godown_code} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="Enter godown code" />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Company</label>
                <CustomSelect value={selectedCompany} onChange={(e) => setSelectedCompany(e.target.value)} className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400">
                  <option value="">Select...</option>
                  {companies.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                </CustomSelect>
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Warehouse <span className="text-red-500">*</span></label>
                <CustomSelect name="warehouse" value={formData.warehouse} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400">
                  <option value="">Select...</option>
                  {warehouses.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                </CustomSelect>
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Godown Name <span className="text-red-500">*</span></label>
                <input type="text" name="godown_name" value={formData.godown_name} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="Enter godown name" />
              </div>
            </div>
          </div>

          {/* Section: Storage Details */}
          <div>
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-primary-600 mb-0.5 pb-0 border-b border-slate-100">Storage Details</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-2 gap-y-1">
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Storage Condition</label>
                <CustomSelect name="storage_condition" value={formData.storage_condition} onChange={handleChange} className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400">
                  <option value="">Select...</option>
                  <option value="AMBIENT">Ambient Temperature</option>
                  <option value="COLD">Cold Storage</option>
                  <option value="HAZARDOUS">Hazardous Materials</option>
                </CustomSelect>
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Capacity UOM</label>
                <CustomSelect name="capacity_uom" value={formData.capacity_uom} onChange={handleChange} className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400">
                  <option value="">Select...</option>
                  <option value="CBM">Cubic Meter</option>
                  <option value="SQM">Square Meter</option>
                  <option value="UNIT">Units</option>
                  <option value="KG">Kilograms</option>
                </CustomSelect>
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Capacity Value</label>
                <input type="number" step="any" name="capacity_value" value={formData.capacity_value} onChange={handleChange} className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="Enter capacity value" />
              </div>
            </div>
          </div>

          {/* Section: Settings */}
          <div>
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-primary-600 mb-0.5 pb-0 border-b border-slate-100">Settings</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-2 gap-y-1">
              <div className="flex items-center gap-2">
                <input type="checkbox" name="batch_tracking_enabled" checked={formData.batch_tracking_enabled} onChange={handleChange} className="rounded border-slate-200" />
                <label className="text-xs text-slate-600">Batch Tracking Enabled</label>
              </div>
              <div className="flex items-center gap-2">
                <input type="checkbox" name="default_qc_hold_area" checked={formData.default_qc_hold_area} onChange={handleChange} className="rounded border-slate-200" />
                <label className="text-xs text-slate-600">Default QC Hold Area</label>
              </div>
              <div className="flex items-center gap-2">
                <input type="checkbox" name="active_flag" checked={formData.active_flag} onChange={handleChange} className="rounded border-slate-200" />
                <label className="text-xs text-slate-600">Active</label>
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
