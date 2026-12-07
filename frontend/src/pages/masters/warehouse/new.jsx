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
        subtitle="Add a new warehouse record"
        breadcrumbs={[
          { label: 'Masters', href: '/masters' },
          { label: 'Warehouse', href: '/masters/warehouse' },
          { label: 'Create New' },
        ]}
      />
      <div className="bg-white rounded-lg border border-slate-200 p-3 sm:p-6">
        <form onSubmit={handleSubmit}>
          <EditGate canEdit={editable} className="space-y-4 sm:space-y-6">
          {/* Section: Basic Information */}
          <div>
            <h3 className="text-base sm:text-lg font-semibold text-slate-800 mb-3 sm:mb-4 pb-2 border-b">Basic Information</h3>
            <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Warehouse Code <span className="text-red-500">*</span></label>
                <input type="text" name="warehouse_code" value={formData.warehouse_code} onChange={handleChange} required className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500" placeholder="Enter warehouse code" />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Company <span className="text-red-500">*</span></label>
                <CustomSelect name="company" value={formData.company} onChange={handleChange} required className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500">
                  <option value="">Select...</option>
                  {companies.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                </CustomSelect>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Name <span className="text-red-500">*</span></label>
                <input type="text" name="name" value={formData.name} onChange={handleChange} required className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500" placeholder="Enter warehouse name" />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Warehouse Type <span className="text-red-500">*</span></label>
                <CustomSelect name="warehouse_type" value={formData.warehouse_type} onChange={handleChange} required className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500">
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
            <h3 className="text-base sm:text-lg font-semibold text-slate-800 mb-3 sm:mb-4 pb-2 border-b">Address</h3>
            <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
              <div className="col-span-2 md:col-span-2">
                <label className="block text-sm font-medium text-slate-700 mb-1">Address</label>
                <textarea name="address" value={formData.address} onChange={handleChange} rows={3} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500" placeholder="Enter address" />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">City</label>
                <input type="text" name="city" value={formData.city} onChange={handleChange} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500" placeholder="Enter city" />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">State</label>
                <CustomSelect name="state" value={formData.state} onChange={handleChange} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500">
                  <option value="">Select State...</option>
                  {INDIAN_STATES_CODED.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                </CustomSelect>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Country</label>
                <CustomSelect name="country" value={formData.country} onChange={handleChange} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500">
                  <option value="">Select Country...</option>
                  {COUNTRIES.map(c => <option key={c.value} value={c.label}>{c.label}</option>)}
                </CustomSelect>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Pincode</label>
                <input type="text" name="pincode" value={formData.pincode} onChange={handleChange} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500" placeholder="Enter pincode" />
              </div>
            </div>
          </div>

          {/* Section: Geo & Settings */}
          <div>
            <h3 className="text-base sm:text-lg font-semibold text-slate-800 mb-3 sm:mb-4 pb-2 border-b">Geo & Settings</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
              <div>
                <label className="block text-sm sm:text-sm font-medium text-slate-700 mb-1">Geo Latitude</label>
                <input type="number" step="any" name="geo_latitude" value={formData.geo_latitude} onChange={handleChange} className="w-full px-4 py-3 border border-slate-300 rounded-lg text-base focus:ring-2 focus:ring-primary-500 focus:border-primary-500" placeholder="Enter latitude" />
              </div>
              <div>
                <label className="block text-sm sm:text-sm font-medium text-slate-700 mb-1">Geo Longitude</label>
                <input type="number" step="any" name="geo_longitude" value={formData.geo_longitude} onChange={handleChange} className="w-full px-4 py-3 border border-slate-300 rounded-lg text-base focus:ring-2 focus:ring-primary-500 focus:border-primary-500" placeholder="Enter longitude" />
              </div>
              <div>
                <label className="block text-sm sm:text-sm font-medium text-slate-700 mb-1">Geo Fence Radius</label>
                <div className="flex gap-2">
                  <input type="number" step="any" min="0" name="geo_fence_radius_value" value={formData.geo_fence_radius_value} onChange={handleChange} className="w-2/3 px-4 py-3 border border-slate-300 rounded-lg text-base focus:ring-2 focus:ring-primary-500 focus:border-primary-500" placeholder={radiusUnit === 'km' ? 'e.g. 2' : 'e.g. 500'} />
                  <select value={radiusUnit} onChange={(e) => setRadiusUnit(e.target.value)} className="w-1/3 px-2 py-3 border border-slate-300 rounded-lg text-base focus:ring-2 focus:ring-primary-500 focus:border-primary-500">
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
                }} className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 whitespace-nowrap">
                  Capture My Location
                </button>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Time Zone <span className="text-red-500">*</span></label>
                <CustomSelect name="time_zone" value={formData.time_zone} onChange={handleChange} required className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500">
                  <option value="">Select Timezone...</option>
                  {TIMEZONES.map(tz => <option key={tz.value} value={tz.value}>{tz.label}</option>)}
                </CustomSelect>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Default Currency <span className="text-red-500">*</span></label>
                <CustomSelect name="default_currency" value={formData.default_currency} onChange={handleChange} required className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500">
                  <option value="">Select...</option>
                  <option value="INR">INR</option>
                  <option value="USD">USD</option>
                </CustomSelect>
              </div>
              <div className="flex items-center gap-2">
                <input type="checkbox" name="active_flag" checked={formData.active_flag} onChange={handleChange} className="rounded border-slate-300" />
                <label className="text-sm text-slate-700">Active</label>
              </div>
            </div>
          </div>

          {/* Section: Additional */}
          <div>
            <h3 className="text-base sm:text-lg font-semibold text-slate-800 mb-3 sm:mb-4 pb-2 border-b">Additional</h3>
            <div className="grid grid-cols-2 md:grid-cols-2 gap-3 sm:gap-4">
              <div className="col-span-2 md:col-span-2">
                <label className="block text-sm font-medium text-slate-700 mb-1">Notes</label>
                <textarea name="notes" value={formData.notes} onChange={handleChange} rows={3} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500" />
              </div>
            </div>
          </div>

          {/* Actions */}
          <div className="flex flex-row justify-end gap-2 pt-4 border-t">
            <button type="button" onClick={() => navigate(-1)} className="px-4 sm:px-6 py-2 border border-slate-300 rounded-lg text-sm font-medium text-slate-700 hover:bg-slate-50">Cancel</button>
            <button type="submit" disabled={isLoading} className="px-4 sm:px-6 py-2 bg-primary-600 text-white rounded-lg text-sm font-medium hover:bg-primary-700 disabled:opacity-50">{isLoading ? 'Saving...' : 'Save'}</button>
          </div>
          </EditGate>
        </form>
      </div>
    </MainLayout>
  );
}
