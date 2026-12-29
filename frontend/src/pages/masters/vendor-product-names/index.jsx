import { useState } from 'react';
import toast from 'react-hot-toast';
import { Trash2 } from 'lucide-react';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import DataTable from '../../../components/common/DataTable';
import useApiData from '../../../hooks/useApiData.js';
import apiClient from '../../../utils/api.js';
import usePermissions from '../../../hooks/usePermissions.js';
import { confirm } from '@/components/common/confirm';
import ListState from '@/components/common/ListState.jsx';
import { formatDate } from '@/utils/formatters';

// Each vendor's wording for a product, learned when a bill line is matched in
// Create Receipt / Upload Invoice & Auto-fill. The next bill from that vendor
// matches these exactly. Removing a wrong link makes the next bill ask again.
export default function VendorProductNames() {
  const { canDelete, canExport } = usePermissions();
  const [searchTerm, setSearchTerm] = useState('');
  const { data, isLoading, error, refetch } = useApiData('/api/purchase/vendor-product-mappings/?context=vendor');

  const handleDelete = async (row) => {
    const ok = await confirm({
      title: 'Remove this vendor product name?',
      message: `"${row.extracted_text_display || row.extracted_text}" from ${row.vendor_name} will no longer match ${row.product_name} automatically. The next bill will ask again.`,
      confirmLabel: 'Remove',
      isDangerous: true,
    });
    if (!ok) return;
    try {
      await apiClient.delete(`/api/purchase/vendor-product-mappings/${row.id}/?context=vendor`);
      toast.success('Removed');
      refetch();
    } catch {
      toast.error('Could not remove it');
    }
  };

  const columns = [
    { key: 'vendor_name', label: 'Vendor', sortable: true },
    {
      key: 'extracted_text_display', label: "Vendor's name on bill", sortable: true,
      render: (v, row) => <span className="font-medium text-slate-800">{v || row.extracted_text}</span>,
    },
    { key: 'product_name', label: 'Our product', sortable: true },
    { key: 'product_sku', label: 'SKU', sortable: true },
    { key: 'created_by_name', label: 'Learned from', sortable: true, render: (v) => v || '—' },
    { key: 'updated_at', label: 'Last used', sortable: true, render: (v) => (v ? formatDate(v) : '—') },
    {
      key: 'actions', label: '', sortable: false,
      render: (_, row) => (canDelete('Vendor') ? (
        <button type="button" onClick={(e) => { e.stopPropagation(); handleDelete(row); }}
          className="p-1 text-red-500 hover:bg-red-50 rounded" title="Remove this link">
          <Trash2 size={14} />
        </button>
      ) : null),
    },
  ];

  const s = searchTerm.trim().toLowerCase();
  const rows = (data || []).filter(r => !s
    || `${r.vendor_name} ${r.extracted_text_display || r.extracted_text} ${r.product_name} ${r.product_sku}`.toLowerCase().includes(s));

  return (
    <MainLayout>
      <PageHeader
        title="Vendor Product Names"
        subtitle="Each vendor's name for our products, learned from matched bills"
        breadcrumbs={[{ label: 'Masters', href: '/masters' }, { label: 'Vendor Product Names' }]}
      />
      <ListState error={error} onRetry={refetch}>
        <div className="mb-2">
          <input
            type="text" value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search vendor, bill name or product…"
            className="w-full sm:w-96 px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
          />
        </div>
        {!isLoading && rows.length === 0 ? (
          <div className="text-center py-12 text-slate-400 text-sm">
            No vendor product names yet. They are learned automatically when a bill line is matched to a product.
          </div>
        ) : (
          <DataTable dense heightCap
            persistKey="vendor-product-names"
            exportFileName="vendor-product-names"
            canExport={canExport('Vendor')}
            columns={columns}
            data={rows}
            isLoading={isLoading}
          />
        )}
      </ListState>
    </MainLayout>
  );
}
