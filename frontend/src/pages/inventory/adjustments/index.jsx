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
import apiClient from '../../../utils/api.js';
import { getApiErrorMessage } from '../../../utils/formHelpers.js';
import { formatDate } from '@/utils/formatters';
import { confirm } from '@/components/common/confirm';

export default function StockAdjustmentList() {
  const { canCreate, can, canExport } = usePermissions();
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
  const { data, isLoading, error, refetch } = useApiData(`/api/inventory/adjustments/${qs ? `?${qs}` : ''}`);
  const [deletingId, setDeletingId] = useState(null);
  const canDelete = can('Stock Adjustment', 'delete');

  const handleDelete = async (e, row) => {
    e.stopPropagation();
    if (!(await confirm({ message: `Delete adjustment ${row.adjustment_no || ''}?\n\n` +
      'Warning: this will reverse the stock change posted to the ledger.', isDangerous: true }))) return;
    setDeletingId(row.id);
    try {
      await apiClient.delete(`/api/inventory/adjustments/${row.id}/`);
      toast.success('Stock adjustment deleted');
      refetch();
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    } finally {
      setDeletingId(null);
    }
  };

  const columns = [
    { key: 'adjustment_no', label: 'Adjustment No', sortable: true },
    {
      key: 'warehouse_name',
      label: 'Warehouse',
      sortable: true,
      render: (_, row) => row.warehouse_name || '-',
    },
    {
      key: 'product_name',
      label: 'Product',
      sortable: true,
      render: (_, row) => row.product_name || '-',
    },
    { key: 'adjustment_type', label: 'Adjustment Type', sortable: true },
    { key: 'quantity', label: 'Quantity', sortable: true },
    {
      key: 'adjustment_date',
      label: 'Adjustment Date',
      sortable: true,
      render: (value) => value ? formatDate(value) : '-',
    },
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
            onClick={(e) => { e.stopPropagation(); navigate(`/inventory/adjustments/${row.id}`); }}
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

  return (
    <MainLayout>
      <PageHeader
        title="Stock Adjustments"
        hideCompanyFilter
        breadcrumbs={[
          { label: 'Inventory', href: '/inventory' },
          { label: 'Stock Adjustments' },
        ]}
        actions={{
          right: <PeriodNavigator allowAll {...period.navProps} />,
          ...(canCreate('Stock Adjustment') ? { createLink: '/inventory/adjustments/new', createLabel: 'New Adjustment' } : {}),
        }}
      />

      <ListState error={error} onRetry={refetch}>
        <DataTable dense persistKey="inventory-adjustments"
          exportFileName="stock-adjustments"
          canExport={canExport('Stock Adjustment')}
          columns={columns}
          data={data || []}
          isLoading={isLoading}
          onRowClick={(row) => navigate(`/inventory/adjustments/${row.id}`)}
        />
      </ListState>
    </MainLayout>
  );
}
