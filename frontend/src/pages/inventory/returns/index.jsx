import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import DataTable from '../../../components/common/DataTable';
import StatusBadge from '../../../components/common/StatusBadge';
import ListState from '@/components/common/ListState.jsx';
import { PeriodNavigator, usePeriodFilter } from '@/components/common/PeriodNavigator';
import { useGlobalCompany } from '../../../hooks/useGlobalCompany.js';
import { Pencil, Trash2 } from 'lucide-react';
import useApiData from '../../../hooks/useApiData.js';
import usePermissions from '../../../hooks/usePermissions.js';
import useFieldPermissions from '../../../hooks/useFieldPermissions.js';
import apiClient from '../../../utils/api.js';
import { getApiErrorMessage } from '../../../utils/formHelpers.js';
import { formatDate } from '@/utils/formatters';
import { confirm } from '@/components/common/confirm';

export default function SalesReturnAdviceList() {
  const { canCreate, can, canExport } = usePermissions();
  const { isHidden } = useFieldPermissions('Sales Return');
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
  const { data, isLoading, error, refetch } = useApiData(`/api/inventory/returns/${qs ? `?${qs}` : ''}`);
  const [deletingId, setDeletingId] = useState(null);
  const canDelete = can('Sales Return', 'delete');

  const handleDelete = async (e, row) => {
    e.stopPropagation();
    if (!(await confirm({ message: `Delete return ${row.return_no || ''}? Any ledger entries it posted will be reversed.`, isDangerous: true }))) return;
    setDeletingId(row.id);
    try {
      await apiClient.delete(`/api/inventory/returns/${row.id}/`);
      toast.success('Sales return deleted');
      refetch();
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    } finally {
      setDeletingId(null);
    }
  };

  const columns = [
    { key: 'return_no', label: 'Return No', sortable: true },
    {
      key: 'party',
      label: 'Customer / Vendor',
      sortable: true,
      render: (_, row) => row.customer_name || row.vendor_name || '-',
    },
    {
      key: 'warehouse_name',
      label: 'Warehouse',
      sortable: true,
      render: (_, row) => row.warehouse_name || '-',
    },
    {
      key: 'return_date',
      label: 'Return Date',
      sortable: true,
      render: (value) => value ? formatDate(value) : '-',
    },
    { key: 'reason', label: 'Reason', sortable: true },
    { key: 'total_qty', label: 'Total Qty', sortable: true },
    {
      key: 'approval_status',
      label: 'Approval Status',
      render: (value) => <StatusBadge status={value} />,
    },
    {
      key: 'actions',
      label: '',
      sortable: false,
      render: (_, row) => (
        <div className="flex items-center gap-1">
          <button
            onClick={(e) => { e.stopPropagation(); navigate(`/inventory/returns/${row.id}`); }}
            className="p-1.5 text-blue-600 hover:bg-blue-50 rounded transition"
            aria-label="Edit"
            title="Edit"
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
      ),
    },
  ];

  const keyFor = (c) => {
    if (c.key === 'warehouse_name') return 'received_warehouse';
    return c.key.replace(/_(name|code|display)$/, '');
  };
  const visibleColumns = columns.filter(
    (c) => c.key === 'return_no' || c.key === 'actions' || !isHidden(keyFor(c))
  );

  return (
    <MainLayout>
      <PageHeader
        title="Sales Return Advice"
        hideCompanyFilter
        breadcrumbs={[
          { label: 'Inventory', href: '/inventory' },
          { label: 'Sales Return Advice' },
        ]}
        actions={{
          right: <PeriodNavigator allowAll {...period.navProps} />,
          ...(canCreate('Sales Return') ? { createLink: '/inventory/returns/new', createLabel: 'New Return Advice' } : {}),
        }}
      />

      <ListState error={error} onRetry={refetch}>
        <DataTable dense persistKey="inventory-returns"
          exportFileName="sales-returns"
          canExport={canExport('Sales Return')}
          columns={visibleColumns}
          data={data || []}
          isLoading={isLoading}
          onRowClick={(row) => navigate(`/inventory/returns/${row.id}`)}
        />
      </ListState>
    </MainLayout>
  );
}
