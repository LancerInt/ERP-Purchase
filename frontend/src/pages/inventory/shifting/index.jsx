import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import DataTable from '../../../components/common/DataTable';
import StatusBadge from '../../../components/common/StatusBadge';
import { PeriodNavigator, usePeriodFilter } from '@/components/common/PeriodNavigator';
import { useGlobalCompany } from '../../../hooks/useGlobalCompany.js';
import { Pencil, CheckCircle2, Trash2 } from 'lucide-react';
import useApiData from '../../../hooks/useApiData.js';
import usePermissions from '../../../hooks/usePermissions.js';
import useFieldPermissions from '../../../hooks/useFieldPermissions.js';
import apiClient from '../../../utils/api.js';
import { getApiErrorMessage } from '../../../utils/formHelpers.js';
import { confirm } from '@/components/common/confirm';
import { formatDate } from '@/utils/formatters';
import ListState from '@/components/common/ListState.jsx';

export default function WarehouseShiftingList() {
  const { canCreate, can, canExport } = usePermissions();
  const { isHidden } = useFieldPermissions('Shifting');
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { company } = useGlobalCompany();
  const period = usePeriodFilter(searchParams.get('period') || 'all', {
    anchor: searchParams.get('anchor'),
    customFrom: searchParams.get('cfrom'),
    customTo: searchParams.get('cto'),
  });

  const params = new URLSearchParams();
  if (company) params.set('company', company);
  if (period.range?.from) params.set('date_from', period.range.from);
  if (period.range?.to) params.set('date_to', period.range.to);
  const qs = params.toString();
  const { data, isLoading, error, refetch } = useApiData(`/api/inventory/shifting/${qs ? `?${qs}` : ''}`);
  const canApprove = can('Shifting', 'approve') || can('Shifting', 'edit');
  const canDelete = can('Shifting', 'delete');
  const [deletingId, setDeletingId] = useState(null);

  const handleApprove = async (e, row) => {
    e.stopPropagation();
    if (!(await confirm({ message: `Approve ${row.shifting_no}? This will move stock between godowns.`, isDangerous: true }))) return;
    try {
      await apiClient.post(`/api/inventory/shifting/${row.id}/approve/`);
      toast.success(`${row.shifting_no} approved`);
      refetch();
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    }
  };

  const handleDelete = async (e, row) => {
    e.stopPropagation();
    const isPosted = row.status === 'APPROVED' || row.status === 'COMPLETED';
    const warning = isPosted
      ? `\n\nWarning: ${row.shifting_no} has already moved stock between godowns. Deleting will also reverse those ledger entries.`
      : '';
    if (!(await confirm({ message: `Delete shifting ${row.shifting_no}?${warning}`, isDangerous: true }))) return;
    setDeletingId(row.id);
    try {
      await apiClient.delete(`/api/inventory/shifting/${row.id}/`);
      toast.success(`${row.shifting_no} deleted`);
      refetch();
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    } finally {
      setDeletingId(null);
    }
  };

  const columns = [
    { key: 'shifting_no', label: 'Shifting No', sortable: true },
    { key: 'warehouse_name', label: 'Warehouse', sortable: true, render: (v) => v || '-' },
    { key: 'from_godown_name', label: 'From Godown', sortable: true, render: (v) => v || '-' },
    { key: 'to_godown_name', label: 'To Godown', sortable: true, render: (v) => v || '-' },
    {
      key: 'request_date',
      label: 'Request Date',
      sortable: true,
      render: (value) => value ? formatDate(value) : '-',
    },
    {
      key: 'total_qty', label: 'Total Qty', sortable: true,
      render: (v) => Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 4 }),
    },
    {
      key: 'status',
      label: 'Status',
      render: (value) => <StatusBadge status={value} />,
    },
    {
      key: 'actions',
      label: '',
      sortable: false,
      render: (_, row) => {
        const isDraft = row.status === 'DRAFT' || row.status === 'PENDING_APPROVAL';
        return (
          <div className="flex items-center gap-1">
            {isDraft && canApprove && (
              <button
                onClick={(e) => handleApprove(e, row)}
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-600 text-white text-xs font-medium rounded hover:bg-emerald-700 transition"
                title="Approve shifting"
              >
                <CheckCircle2 size={13} /> Approve
              </button>
            )}
            <button
              onClick={(e) => { e.stopPropagation(); navigate(`/inventory/shifting/${row.id}`); }}
              className="p-1.5 text-blue-600 hover:bg-blue-50 rounded transition"
              aria-label={isDraft ? 'Edit' : 'View'}
              title={isDraft ? 'Edit' : 'View'}
            >
              <Pencil size={15} />
            </button>
            {canDelete && (
              <button
                onClick={(e) => handleDelete(e, row)}
                disabled={deletingId === row.id}
                className="p-1.5 text-red-500 hover:bg-red-50 rounded transition disabled:opacity-40 disabled:cursor-not-allowed"
                aria-label="Delete"
                title="Delete"
              >
                <Trash2 size={15} />
              </button>
            )}
          </div>
        );
      },
    },
  ];

  // Drop columns the user is not allowed to see. Never strip the
  // actions column or the primary Shifting No link column.
  const keyFor = (c) => c.key.replace(/_(name|code|display)$/, '');
  const visibleColumns = columns.filter(
    (c) => c.key === 'shifting_no' || c.key === 'actions' || !isHidden(keyFor(c))
  );

  return (
    <MainLayout>
      <PageHeader
        title="Warehouse Shifting"
        hideCompanyFilter
        breadcrumbs={[
          { label: 'Inventory', href: '/inventory' },
          { label: 'Warehouse Shifting' },
        ]}
        actions={{
          right: <PeriodNavigator allowAll {...period.navProps} />,
          ...(canCreate('Shifting') ? { createLink: '/inventory/shifting/new', createLabel: 'New Shifting' } : {}),
        }}
      />

      <ListState error={error} onRetry={refetch}>
        <DataTable dense persistKey="inventory-shifting"
          exportFileName="warehouse-shifting"
          canExport={canExport('Shifting')}
          columns={visibleColumns}
          data={data || []}
          isLoading={isLoading}
          onRowClick={(row) => navigate(`/inventory/shifting/${row.id}`)}
        />
      </ListState>
    </MainLayout>
  );
}
