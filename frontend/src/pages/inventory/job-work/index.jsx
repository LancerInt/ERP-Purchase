import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import DataTable from '../../../components/common/DataTable';
import StatusBadge from '../../../components/common/StatusBadge';
import { PeriodNavigator, usePeriodFilter } from '@/components/common/PeriodNavigator';
import { useGlobalCompany } from '../../../hooks/useGlobalCompany.js';
import { Pencil, Trash2 } from 'lucide-react';
import useApiData from '../../../hooks/useApiData.js';
import usePermissions from '../../../hooks/usePermissions.js';
import useFieldPermissions from '../../../hooks/useFieldPermissions.js';
import apiClient from '../../../utils/api.js';
import { getApiErrorMessage } from '../../../utils/formHelpers.js';
import { confirm } from '@/components/common/confirm';
import { formatDate } from '@/utils/formatters';
import ListState from '@/components/common/ListState.jsx';

export default function JobWorkOrderList() {
  const { canCreate, can, canExport } = usePermissions();
  const { isHidden } = useFieldPermissions('Job Work Order');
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
  const { data, isLoading, error, refetch } = useApiData(`/api/inventory/job-work/${qs ? `?${qs}` : ''}`);
  const [deletingId, setDeletingId] = useState(null);
  const canDelete = can('Job Work Order', 'delete');

  const handleDelete = async (e, row) => {
    e.stopPropagation();
    if (!(await confirm({ message: `Delete job work order ${row.order_no || ''}? Any ledger entries it posted will be reversed.`, isDangerous: true }))) return;
    setDeletingId(row.id);
    try {
      await apiClient.delete(`/api/inventory/job-work/${row.id}/`);
      toast.success('Job work order deleted');
      refetch();
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    } finally {
      setDeletingId(null);
    }
  };

  const columns = [
    { key: 'order_no', label: 'JW Order No', sortable: true, render: (v) => v || '-' },
    { key: 'vendor_name', label: 'Vendor', sortable: true, render: (v) => v || '-' },
    { key: 'warehouse_name', label: 'Warehouse', sortable: true, render: (v) => v || '-' },
    { key: 'template_name', label: 'Template', sortable: true, render: (v) => v || '-' },
    {
      key: 'start_date',
      label: 'Issue Date',
      sortable: true,
      render: (value) => value ? formatDate(value) : '-',
    },
    {
      key: 'expected_completion_date',
      label: 'Expected Return',
      sortable: true,
      render: (value) => value ? formatDate(value) : '-',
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
        const isDraft = row.status === 'DRAFT';
        return (
          <div className="flex items-center gap-1">
            <button
              onClick={(e) => { e.stopPropagation(); navigate(`/inventory/job-work/${row.id}`); }}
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

  const keyFor = (c) => c.key.replace(/_(name|code|display)$/, '');
  const visibleColumns = columns.filter(
    (c) => c.key === 'order_no' || c.key === 'actions' || !isHidden(keyFor(c))
  );

  return (
    <MainLayout>
      <PageHeader
        title="Job Work Orders"
        hideCompanyFilter
        breadcrumbs={[
          { label: 'Inventory', href: '/inventory' },
          { label: 'Job Work Orders' },
        ]}
        actions={{
          right: <PeriodNavigator allowAll {...period.navProps} />,
          ...(canCreate('Job Work Order') ? { createLink: '/inventory/job-work/new', createLabel: 'New Job Work Order' } : {}),
        }}
      />

      <ListState error={error} onRetry={refetch}>
        <DataTable dense persistKey="inventory-job-work"
          exportFileName="job-work-orders"
          canExport={canExport('Job Work Order')}
          columns={visibleColumns}
          data={data || []}
          isLoading={isLoading}
          onRowClick={(row) => navigate(`/inventory/job-work/${row.id}`)}
        />
      </ListState>
    </MainLayout>
  );
}
