import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import apiClient from '../../../utils/api.js';
import EditGate from '../../../components/common/EditGate.jsx';
import { getApiErrorMessage } from '../../../utils/formHelpers.js';
import { clearLookupCache } from '../../../hooks/useLookup.js';
import usePermissions from '../../../hooks/usePermissions.js';
import StateGroupForm, { validateStateGroup } from './StateGroupForm.jsx';

const empty = { name: '', member_states: [], region: '', notes: '' };

export default function CreateStateGroup() {
  const navigate = useNavigate();
  const { canCreate } = usePermissions();
  const editable = canCreate('State Group');
  const [formData, setFormData] = useState(empty);
  const [isSaving, setIsSaving] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!validateStateGroup(formData)) return;
    setIsSaving(true);
    try {
      await apiClient.post('/api/state-groups/', formData);
      // Bust the lookup cache so the price-list dropdown picks the new
      // group up without a hard refresh.
      clearLookupCache('/api/state-groups/');
      toast.success('State group created');
      navigate(-1);
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <MainLayout>
      <PageHeader
        title="Create State Group"
        breadcrumbs={[
          { label: 'Masters', href: '/masters' },
          { label: 'State Groups', href: '/masters/state-group' },
          { label: 'Create New' },
        ]}
      />
      <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
        <form onSubmit={handleSubmit} noValidate>
          <EditGate canEdit={editable} className="divide-y divide-slate-100 compact-sections">
          <StateGroupForm value={formData} onChange={setFormData} />
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 px-2 py-1 border-t border-slate-100 bg-slate-50/50">
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="px-3 py-1 border border-slate-200 rounded text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="px-3 py-1 bg-primary-600 text-white rounded text-xs font-semibold hover:bg-primary-700 disabled:opacity-50"
            >
              {isSaving ? 'Saving...' : 'Save'}
            </button>
          </div>
          </EditGate>
        </form>
      </div>
    </MainLayout>
  );
}
