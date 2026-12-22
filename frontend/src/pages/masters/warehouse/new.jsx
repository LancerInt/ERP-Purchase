import CustomSelect from "@/components/ui/CustomSelect";
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import apiClient from '../../../utils/api.js';
import { cleanFormData, getApiErrorMessage } from '../../../utils/formHelpers.js';
import EditGate from '../../../components/common/EditGate.jsx';
import useLookup from '../../../hooks/useLookup.js';
import usePermissions from '../../../hooks/usePermissions.js';
import { INDIAN_STATES_CODED, COUNTRIES, TIMEZONES } from '../../../utils/locationData.js';

export default function CreateWarehouse() {
  const navigate = useNavigate();
  const { canCreate } = usePermissions();
  const editable = canCreate('Warehouse');
  const { options: companies } = useLookup('/api/companies/');
  const [isLoading, setIsLoading] = useState(false);
  const [radiusUnit, setRadiusUnit] = useState('km');
  const [formData, setFormData] = useState({
    warehouse_code: '',
    name: '',
    company: '',
    warehouse_type: '',
    address: '',
    city: '',
    state: '',
    country: '',
    pincode: '',
    geo_latitude: '',
    geo_longitude: '',
    geo_fence_radius_value: '',
    geo_fence_enabled: false,
    time_zone: '',
    default_currency: '',
    active_flag: true,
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
      if (payload.geo_fence_radius_value) {
        payload.geo_fence_radius_km = radiusUnit === 'm'
          ? (parseFloat(payload.geo_fence_radius_value) / 1000).toFixed(3)
          : payload.geo_fence_radius_value;
      }
      delete payload.geo_fence_radius_value;
      // Convert address text to JSON for JSONField
      if (typeof payload.address === 'string' && payload.address) {
        payload.address = { full: payload.address };
      }
      if (import.meta.env.DEV) console.log('[CreateWarehouse] payload:', payload);
      await apiClient.post('/api/warehouses/', payload);
      toast.success('Warehouse created successfully!');
      navigate(-1);
    } catch (error) {
      if (import.meta.env.DEV) console.error('[CreateWarehouse] error:', error.response?.data);
      toast.error(getApiErrorMessage(error));
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <MainLayout>
      <PageHeader
        title="Create Warehouse"
        breadcrumbs={[
          { label: 'Masters', href: '/masters' },
          { label: 'Warehouse', href: '/masters/warehouse' },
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
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Warehouse Code <span className="text-red-500">*</span></label>
                <input type="text" name="warehouse_code" value={formData.warehouse_code} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="Enter warehouse code" />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Company <span className="text-red-500">*</span></label>
                <CustomSelect name="company" value={formData.company} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400">
                  <option value="">Select...</option>
                  {companies.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                </CustomSelect>
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Name <span className="text-red-500">*</span></label>
                <input type="text" name="name" value={formData.name} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="Enter warehouse name" />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Warehouse Type <span className="text-red-500">*</span></label>
                <CustomSelect name="warehouse_type" value={formData.warehouse_type} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400">
                  <option value="">Select...</option>
                  <option value="WAREHOUSE">Warehouse</option>
                  <option value="HEAD_OFFICE">Head Office</option>
                  <option value="FACTORY">Factory / Manufacturing</option>
                  <option value="JOB_WORK_PARTNER">Job Work Partner</option>
                </CustomSelect>
              </div>
            </div>
          </div>

          {/* Section: Address */}
          <div>
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-primary-600 mb-0.5 pb-0 border-b border-slate-100">Address</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-2 gap-y-1">
              <div className="col-span-1">
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Address</label>
                <textarea name="address" value={formData.address} onChange={handleChange} className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="Enter address" />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">City</label>
                <input type="text" name="city" value={formData.city} onChange={handleChange} className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="Enter city" />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">State</label>
                <CustomSelect name="state" value={formData.state} onChange={handleChange} className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400">
                  <option value="">Select State...</option>
                  {INDIAN_STATES_CODED.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                </CustomSelect>
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Country</label>
                <CustomSelect name="country" value={formData.country} onChange={handleChange} className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400">
                  <option value="">Select Country...</option>
                  {COUNTRIES.map(c => <option key={c.value} value={c.label}>{c.label}</option>)}
                </CustomSelect>
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Pincode</label>
                <input type="text" name="pincode" value={formData.pincode} onChange={handleChange} className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="Enter pincode" />
              </div>
            </div>
          </div>

          {/* Section: Geo & Settings */}
          <div>
            <div className="flex items-center justify-between mb-0.5 pb-0 border-b border-slate-100">
              <h3 className="text-[10px] font-bold uppercase tracking-wider text-primary-600">Geo & Settings</h3>
              <label className="inline-flex items-center cursor-pointer gap-1.5">
                <span className={`text-[10px] font-medium ${formData.geo_fence_enabled ? 'text-green-700' : 'text-slate-400'}`}>
                  Geo Fencing {formData.geo_fence_enabled ? 'ON' : 'OFF'}
                </span>
                <div className="relative">
                  <input type="checkbox" name="geo_fence_enabled" checked={formData.geo_fence_enabled} onChange={handleChange} className="sr-only peer" />
                  <div className="w-9 h-5 bg-slate-300 peer-checked:bg-green-500 rounded-full transition-colors"></div>
                  <div className="absolute left-0.5 top-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform peer-checked:translate-x-4"></div>
                </div>
              </label>
            </div>
            <div className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-2 gap-y-1 mb-2 transition-opacity ${!formData.geo_fence_enabled ? 'opacity-40 pointer-events-none' : ''}`}>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Geo Latitude</label>
                <input type="number" step="any" name="geo_latitude" value={formData.geo_latitude} onChange={handleChange} className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="Enter latitude" />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Geo Longitude</label>
                <input type="number" step="any" name="geo_longitude" value={formData.geo_longitude} onChange={handleChange} className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder="Enter longitude" />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Geo Fence Radius</label>
                <div className="flex gap-2">
                  <input type="number" step="any" min="0" name="geo_fence_radius_value" value={formData.geo_fence_radius_value} onChange={handleChange} className="w-2/3 px-1.5 py-0.5 border border-slate-200 rounded text-[11px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400" placeholder={radiusUnit === 'km' ? 'e.g. 2' : 'e.g. 500'} />
                  <select value={radiusUnit} onChange={(e) => setRadiusUnit(e.target.value)} className="w-1/3 px-2 py-3 border border-slate-200 rounded text-xs focus:ring-1 focus:ring-primary-400 focus:border-primary-400">
                    <option value="km">km</option>
                    <option value="m">m</option>
                  </select>
                </div>
              </div>
              <div className="flex items-end">
                <button type="button" onClick={() => {
                  if (!navigator.geolocation) { toast.error('Geolocation not supported by your browser'); return; }
                  navigator.geolocation.getCurrentPosition(
                    (pos) => {
                      setFormData(prev => ({ ...prev, geo_latitude: pos.coords.latitude.toFixed(7), geo_longitude: pos.coords.longitude.toFixed(7) }));
                      toast.success('Location captured!');
                    },
                    (err) => toast.error('Could not get location: ' + err.message),
                    { enableHighAccuracy: true, timeout: 10000 }
                  );
                }} className="px-4 py-2 bg-blue-600 text-white rounded text-xs font-medium hover:bg-blue-700 whitespace-nowrap">
                  Capture My Location
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-2 gap-y-1">
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Time Zone <span className="text-red-500">*</span></label>
                <CustomSelect name="time_zone" value={formData.time_zone} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400">
                  <option value="">Select Timezone...</option>
                  {TIMEZONES.map(tz => <option key={tz.value} value={tz.value}>{tz.label}</option>)}
                </CustomSelect>
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Default Currency <span className="text-red-500">*</span></label>
                <CustomSelect name="default_currency" value={formData.default_currency} onChange={handleChange} required className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400">
                  <option value="">Select...</option>
                  <option value="INR">INR</option>
                  <option value="USD">USD</option>
                </CustomSelect>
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
