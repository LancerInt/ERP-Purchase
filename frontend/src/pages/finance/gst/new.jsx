import CustomDatePicker from "@/components/ui/CustomDatePicker";
import CustomSelect from "@/components/ui/CustomSelect";
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import apiClient from '../../../utils/api.js';
import { cleanFormData, getApiErrorMessage } from '../../../utils/formHelpers.js';
import usePermissions from '../../../hooks/usePermissions.js';
import EditGate from '../../../components/common/EditGate.jsx';

export default function CreateGSTReconciliation() {
  const navigate = useNavigate();
  const { canCreate } = usePermissions();
  const editable = canCreate('GST Reconciliation');
  const [isLoading, setIsLoading] = useState(false);
  const [formData, setFormData] = useState({
    reporting_period_start: '',
    reporting_period_end: '',
    data_source: '',
    remarks: '',
  });

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target;
    setFormData(prev => ({ ...prev, [name]: type === 'checkbox' ? checked : value }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setIsLoading(true);
    try {
      await apiClient.post('/api/finance/gst-reconciliation/', cleanFormData(formData));
      toast.success('GST reconciliation created!');
      navigate('/finance/gst');
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <MainLayout>
      <PageHeader
        title="Create GST Reconciliation"
        breadcrumbs={[
          { label: 'Finance', path: '/finance' },
          { label: 'GST', path: '/finance/gst' },
          { label: 'Create GST Reconciliation' },
        ]}
      />
      <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
        <form onSubmit={handleSubmit}>
          <EditGate canEdit={editable} className="divide-y divide-slate-100 compact-sections">
          <div>
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-primary-600 mb-0.5 pb-0 border-b border-slate-100">Reconciliation Details</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-2 gap-y-1">
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">
                  Reporting Period Start <span className="text-red-500">*</span>
                </label>
                <CustomDatePicker
                  name="reporting_period_start"
                  value={formData.reporting_period_start}
                  onChange={handleChange}
                  required
                  className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400"
                />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">
                  Reporting Period End <span className="text-red-500">*</span>
                </label>
                <CustomDatePicker
                  name="reporting_period_end"
                  value={formData.reporting_period_end}
                  onChange={handleChange}
                  required
                  className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400"
                />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">
                  Data Source <span className="text-red-500">*</span>
                </label>
                <CustomSelect
                  name="data_source"
                  value={formData.data_source}
                  onChange={handleChange}
                  required
                  className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400"
                >
                  <option value="">Select Data Source</option>
                  <option value="Books">Books</option>
                  <option value="GSTR-2A">GSTR-2A</option>
                  <option value="GSTR-1">GSTR-1</option>
                </CustomSelect>
              </div>
              <div className="col-span-1 lg:col-span-3">
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Remarks</label>
                <textarea
                  name="remarks"
                  value={formData.remarks}
                  onChange={handleChange}
                 
                  className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400"
                  placeholder="Enter remarks"
                />
              </div>
            </div>
          </div>
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2 border-t">
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="px-4 sm:px-5 py-2 border border-slate-200 rounded text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isLoading}
              className="px-4 sm:px-5 py-2 bg-primary-600 text-white rounded text-xs font-medium hover:bg-primary-700 disabled:opacity-50"
            >
              {isLoading ? 'Saving...' : 'Save'}
            </button>
          </div>
          </EditGate>
        </form>
      </div>
    </MainLayout>
  );
}
