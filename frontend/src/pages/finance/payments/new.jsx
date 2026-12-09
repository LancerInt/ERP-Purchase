import CustomDatePicker from "@/components/ui/CustomDatePicker";
import CustomSelect from "@/components/ui/CustomSelect";
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import apiClient from '../../../utils/api.js';
import { cleanFormData, getApiErrorMessage } from '../../../utils/formHelpers.js';
import useLookup from '../../../hooks/useLookup.js';
import usePermissions from '../../../hooks/usePermissions.js';
import EditGate from '../../../components/common/EditGate.jsx';

export default function CreatePaymentAdvice() {
  const navigate = useNavigate();
  const { canCreate } = usePermissions();
  const editable = canCreate('Payment Advice');
  const { options: vendors } = useLookup('/api/vendors/');
  const [isLoading, setIsLoading] = useState(false);
  const [formData, setFormData] = useState({
    beneficiary_type: '',
    beneficiary: '',
    total_amount: '',
    due_date: '',
    payment_mode: '',
    bank_account: '',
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
      await apiClient.post('/api/finance/payments/', cleanFormData(formData));
      toast.success('Payment advice created!');
      navigate('/finance/payments');
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <MainLayout>
      <PageHeader
        title="Create Payment Advice"
        breadcrumbs={[
          { label: 'Finance', path: '/finance' },
          { label: 'Payments', path: '/finance/payments' },
          { label: 'Create Payment Advice' },
        ]}
      />
      <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
        <form onSubmit={handleSubmit}>
          <EditGate canEdit={editable} className="divide-y divide-slate-100 compact-sections">
          <div>
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-primary-600 mb-0.5 pb-0 border-b border-slate-100">Payment Details</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-2 gap-y-1">
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">
                  Beneficiary Type <span className="text-red-500">*</span>
                </label>
                <CustomSelect
                  name="beneficiary_type"
                  value={formData.beneficiary_type}
                  onChange={handleChange}
                  required
                  className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400"
                >
                  <option value="">Select Beneficiary Type</option>
                  <option value="Vendor">Vendor</option>
                  <option value="Transporter">Transporter</option>
                  <option value="Contractor">Contractor</option>
                </CustomSelect>
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">
                  Beneficiary <span className="text-red-500">*</span>
                </label>
                <CustomSelect
                  name="beneficiary"
                  value={formData.beneficiary}
                  onChange={handleChange}
                  required
                  className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400"
                >
                  <option value="">Select Beneficiary</option>
                  {vendors.map(v => <option key={v.value} value={v.value}>{v.label}</option>)}
                </CustomSelect>
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">
                  Total Amount <span className="text-red-500">*</span>
                </label>
                <input
                  type="number"
                  name="total_amount"
                  value={formData.total_amount}
                  onChange={handleChange}
                  required
                  className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400"
                  placeholder="Enter total amount"
                />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">
                  Due Date <span className="text-red-500">*</span>
                </label>
                <CustomDatePicker
                  name="due_date"
                  value={formData.due_date}
                  onChange={handleChange}
                  required
                  className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400"
                />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">
                  Payment Mode <span className="text-red-500">*</span>
                </label>
                <CustomSelect
                  name="payment_mode"
                  value={formData.payment_mode}
                  onChange={handleChange}
                  required
                  className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400"
                >
                  <option value="">Select Payment Mode</option>
                  <option value="NEFT">NEFT</option>
                  <option value="RTGS">RTGS</option>
                  <option value="Cheque">Cheque</option>
                  <option value="UPI">UPI</option>
                </CustomSelect>
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 mb-0">Bank Account</label>
                <input
                  type="text"
                  name="bank_account"
                  value={formData.bank_account}
                  onChange={handleChange}
                  className="w-full px-1.5 py-0.5 border border-slate-200 rounded text-[11px] h-[28px] focus:ring-1 focus:ring-primary-400 focus:border-primary-400"
                  placeholder="Enter bank account"
                />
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
