import { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import Pagination from '../../../components/common/Pagination';
import StatusBadge from '../../../components/common/StatusBadge';
import ProductsCell from '../../../components/common/ProductsCell';
import { Pencil, Trash2, Truck, FileText, Users, CheckCircle2, Eye, X, Loader2 } from 'lucide-react';
import MobileListCards from '../components/MobileListCards';
import toast from 'react-hot-toast';
import apiClient from '../../../utils/api.js';
import useApiData from '../../../hooks/useApiData.js';
import usePermissions from '../../../hooks/usePermissions.js';
import useFieldPermissions from '../../../hooks/useFieldPermissions.js';
import { confirm } from '@/components/common/confirm';
import { formatDate } from '@/utils/formatters';
import ListState from '@/components/common/ListState.jsx';
import exportToExcel from '../../../utils/exportExcel.js';

const RECEIPT_APPROVE_ROLES = new Set(['admin', 'administrator', 'purchase manager']);

export default function ReceiptAdviceList() {
  const navigate = useNavigate();
  const { data, isLoading, error, refetch } = useApiData('/api/purchase/receipts/?slim=1');
  const { data: billsData } = useApiData('/api/purchase/bills/?slim=1');
  const { data: freightData } = useApiData('/api/purchase/freight/?slim=1');
  const { data: wageData } = useApiData('/api/purchase/wage-entries/?slim=1');
  const [searchTerm, setSearchTerm] = useState('');
  const [datePeriod, setDatePeriod] = useState('All');
  const [customRange, setCustomRange] = useState({ from: '', to: '' });
  const [statusFilter, setStatusFilter] = useState('ALL');
  // Combined flag filter: quantity deviations and PO-rate changes live in ONE
  // dropdown (per operations: a single place to pull up flagged receipts).
  const [flagFilter, setFlagFilter] = useState('ALL'); // ALL | DEVIATION | RATE

  const [page, setPage] = useState(1);
  const PAGE_SIZE = 17;
  const [sort, setSort] = useState({ key: 'receipt_date', dir: 'desc' });
  const toggleSort = (key) => setSort(prev => prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' });

  const { isAdmin, isSuperuser, role, canCreate, canEdit, canDelete, canApprove, canExport, canCreateFreight, canCreateBill, canCreateWage } = usePermissions();
  const { isHidden } = useFieldPermissions('Receipt Advice');
  const _roleName = (role?.role_name || role?.name || '').trim().toLowerCase();
  const canApproveReceipt = isAdmin || isSuperuser || canApprove('Receipt Advice') || RECEIPT_APPROVE_ROLES.has(_roleName);
  const canConvertReceiptToBill = canCreateBill('Receipt Advice');
  const canCreateWages = canCreateWage('Receipt Advice');
  const canCreateReceiptFreight = canCreateFreight('Receipt Advice');
  const canEditReceipt = canEdit('Receipt Advice');
  const canDeleteReceipt = canDelete('Receipt Advice');
  const canCreateReceipt = canCreate('Receipt Advice');
  const canExportReceipt = canExport('Receipt Advice');

  const receiptFreightMap = useMemo(() => {
    const map = {};
    (freightData || []).forEach(f => {
      if (f.receipt_advice && f.status !== 'CANCELLED') {
        const existing = map[f.receipt_advice];
        const freightQty = (existing?.freightQty || 0) + (Number(f.quantity_basis) || 0);
        const totalPaid = (existing?.totalPaid || 0) + (Number(f.total_paid) || 0);
        const totalPayable = (existing?.totalPayable || 0) + (Number(f.payable_amount) || Number(f.total_freight_cost) || 0);
        const isPrepaid = (existing?.isPrepaid || false) || ((f.freight_terms || '').toUpperCase() === 'PAID');
        map[f.receipt_advice] = { status: f.status, freightQty, totalPaid, totalPayable, isPrepaid, freightId: existing?.freightId || f.id };
      }
    });
    return map;
  }, [freightData]);

  const receiptWageMap = useMemo(() => {
    const map = {};
    (wageData || []).forEach(w => {
      if (w.receipt && w.status !== 'CANCELLED') map[w.receipt] = w.status;
    });
    return map;
  }, [wageData]);

  const handleDelete = async (e, row) => {
    e.stopPropagation();
    if (!(await confirm({ message: `Are you sure you want to delete ${row.receipt_advice_no}? This action cannot be undone.`, isDangerous: true, confirmLabel: 'Delete' }))) return;
    try {
      await apiClient.delete(`/api/purchase/receipts/${row.id}/`);
      toast.success(`${row.receipt_advice_no} deleted successfully`);
      refetch();
    } catch (err) {
      const msg = err.response?.data?.detail || err.response?.data?.error || 'Failed to delete';
      if (/negative stock|would leave negative/i.test(msg)) {
        const forceMsg = `${msg}\n\nForce-delete anyway?\nThis will reverse the receipt even though ${row.receipt_advice_no}'s stock has already been consumed downstream. Your stock ledger will go negative until you also reverse the consuming documents.`;
        if (!(await confirm({ message: forceMsg, isDangerous: true, confirmLabel: 'Delete' }))) { toast.error(msg); return; }
        try {
          await apiClient.delete(`/api/purchase/receipts/${row.id}/?force=true`);
          toast.success(`${row.receipt_advice_no} force-deleted (ledger may have negative balances)`);
          refetch();
          return;
        } catch (err2) { toast.error(err2.response?.data?.detail || err2.response?.data?.error || 'Force delete failed'); return; }
      }
      toast.error(msg);
    }
  };

  const handleApprove = async (e, row) => {
    e.stopPropagation();
    if (!(await confirm({ message: `Approve ${row.receipt_advice_no}? Bill and Wages can only be created after approval.` }))) return;
    try {
      await apiClient.post(`/api/purchase/receipts/${row.id}/approve/`);
      toast.success(`${row.receipt_advice_no} approved`);
      refetch();
    } catch (err) {
      toast.error(err.response?.data?.detail || err.response?.data?.error || 'Failed to approve');
    }
  };

  const NEVER_HIDE_COLS = new Set(['receipt_advice_no', 'actions']);
  const RECEIPT_CATALOG_KEYS = new Set([
    'receipt_advice_no', 'receipt_date', 'vendor', 'warehouse', 'godown',
    'vehicle_number', 'driver_name', 'driver_phone', 'qc_routing', 'qc_status',
    'approval_status', 'advance_amount', 'freight_value', 'freight_terms',
    'invoice_no', 'invoice_date', 'invoice_amount', 'remarks',
  ]);
  const catalogKeyForColumn = (key) => {
    for (const suffix of ['_name', '_code', '_display']) {
      if (key.endsWith(suffix)) {
        const base = key.slice(0, -suffix.length);
        if (RECEIPT_CATALOG_KEYS.has(base)) return base;
      }
    }
    return key;
  };
  const colHidden = (colKey) => {
    if (NEVER_HIDE_COLS.has(colKey)) return false;
    return isHidden(catalogKeyForColumn(colKey));
  };

  const filteredData = useMemo(() => {
    let result = [...(data || [])];
    if (datePeriod !== 'All') {
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      let from = null, to = null;
      if (datePeriod === 'Today') { from = today; to = today; }
      else if (datePeriod === 'Week') { from = new Date(today); from.setDate(today.getDate() - today.getDay()); to = today; }
      else if (datePeriod === 'Month') { from = new Date(today.getFullYear(), today.getMonth(), 1); to = today; }
      else if (datePeriod === 'FY') {
        const fyStart = today.getMonth() >= 3 ? new Date(today.getFullYear(), 3, 1) : new Date(today.getFullYear() - 1, 3, 1);
        from = fyStart; to = today;
      } else if (datePeriod === 'Custom') {
        if (customRange.from) from = new Date(customRange.from);
        if (customRange.to) to = new Date(customRange.to);
      }
      if (from || to) {
        result = result.filter(row => {
          if (!row.receipt_date) return false;
          const d = new Date(row.receipt_date);
          if (from && d < from) return false;
          if (to) { const end = new Date(to); end.setDate(end.getDate() + 1); if (d >= end) return false; }
          return true;
        });
      }
    }
    if (statusFilter !== 'ALL') result = result.filter(row => row.receipt_status === statusFilter);
    if (flagFilter === 'DEVIATION') result = result.filter(row => row.has_deviation);
    else if (flagFilter === 'RATE') result = result.filter(row => row.has_rate_change);

    if (searchTerm) {
      const s = searchTerm.toLowerCase();
      result = result.filter(row => Object.values(row).some(v => v != null && typeof v !== 'object' && String(v).toLowerCase().includes(s)));
    }
    return result;
  }, [data, datePeriod, customRange, statusFilter, flagFilter, searchTerm]);

  const sortedData = useMemo(() => {
    if (!sort.key) return filteredData;
    const sign = sort.dir === 'desc' ? -1 : 1;
    const getters = {
      receipt_advice_no: r => r.receipt_advice_no,
      receipt_date: r => r.receipt_date || '',
      warehouse_name: r => r.warehouse_name || '',
      vendor_name: r => r.vendor_name || '',
      product_names: r => (r.product_names || []).join(', '),
      total_received: r => Number(r.total_received) || 0,
      uom_list: r => (r.uom_list || []).join(', '),
      linked_po_numbers: r => (r.linked_po_numbers || []).join(', '),
      linked_pr_numbers: r => (r.linked_pr_numbers || []).join(', '),
      receipt_status: r => r.receipt_status || '',
    };
    const get = getters[sort.key] || (r => r[sort.key]);
    return [...filteredData].sort((a, b) => {
      const va = get(a), vb = get(b);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * sign;
      return String(va).localeCompare(String(vb), undefined, { numeric: true }) * sign;
    });
  }, [filteredData, sort]);

  const pagedData = sortedData.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  useEffect(() => { setPage(1); }, [filteredData.length, sort]);

  const handleExport = useCallback(() => {
    const rows = sortedData.map(r => ({
      'Receipt No': r.receipt_advice_no,
      'Date': r.receipt_date ? formatDate(r.receipt_date) : '',
      'Warehouse': r.warehouse_name,
      'Vendor': r.vendor_name,
      'Products': (r.product_names || []).join(', '),
      'Qty': r.total_received,
      'UOM': (r.uom_list || []).join(', '),
      'PO No': (r.linked_po_numbers || []).join(', '),
      'PR No': (r.linked_pr_numbers || []).join(', '),
      'Status': r.receipt_status,
    }));
    exportToExcel(rows, null, 'receipt-advices');
  }, [sortedData]);

  const renderPoLinks = (row) => {
    const value = row.linked_po_numbers;
    if (!Array.isArray(value) || value.length === 0) return (value || '-');
    const poIds = Array.isArray(row.linked_pos) ? row.linked_pos : [];
    return value.map((poNo, i) => (
      <span key={i}>{i > 0 && ', '}{poIds[i] ? (
        <button onClick={(e) => { e.stopPropagation(); navigate(`/purchase/orders/${poIds[i]}`); }} className="text-primary-600 hover:text-primary-800 hover:underline font-medium">{poNo}</button>
      ) : poNo}</span>
    ));
  };

  const renderPrLinks = (row) => {
    const value = row.linked_pr_numbers;
    if (!Array.isArray(value) || value.length === 0) return '-';
    const prIds = Array.isArray(row.linked_pr_ids) ? row.linked_pr_ids : [];
    return value.map((prNo, i) => (
      <span key={i}>{i > 0 && ', '}{prIds[i] ? (
        <button onClick={(e) => { e.stopPropagation(); navigate(`/purchase/requests/${prIds[i]}`); }} className="text-primary-600 hover:text-primary-800 hover:underline font-medium">{prNo}</button>
      ) : prNo}</span>
    ));
  };

  const renderFreightBtn = (row) => {
    const isApproved = row.approval_status === 'APPROVED';
    const freightInfo = receiptFreightMap[row.id];
    const receiptQty = Number(row.total_received) || 0;
    const freightQty = freightInfo?.freightQty || 0;
    const fullyPaid = freightInfo && (freightInfo.isPrepaid || (freightQty >= receiptQty && freightInfo.totalPayable > 0 && freightInfo.totalPaid >= freightInfo.totalPayable));
    const hasFreight = !!freightInfo;
    if (fullyPaid) return <button onClick={(e) => { e.stopPropagation(); if (freightInfo?.freightId) navigate(`/freight/purchase/${freightInfo.freightId}`); }} className="p-1 bg-emerald-50 text-emerald-600 rounded hover:bg-emerald-100" title={freightInfo?.isPrepaid ? 'Freight Paid (Prepaid)' : 'Freight Paid'}><Truck size={14} /></button>;
    if (hasFreight) return <button onClick={(e) => { e.stopPropagation(); if (freightInfo?.freightId) navigate(`/freight/purchase/${freightInfo.freightId}`); }} className="p-1 bg-blue-50 text-blue-600 rounded hover:bg-blue-100" title="Freight Created"><Truck size={14} /></button>;
    if (!isApproved) return <span className="p-1 text-slate-300 rounded cursor-not-allowed" title="Approve to enable Freight"><Truck size={14} /></span>;
    if (canCreateReceiptFreight) return <button onClick={(e) => { e.stopPropagation(); navigate(`/freight/inward/new?receipt_id=${row.id}`); }} className="p-1 bg-orange-50 text-orange-600 rounded hover:bg-orange-100 transition" title="Create Freight"><Truck size={14} /></button>;
    return null;
  };

  const renderBillBtn = (row) => {
    if (!canConvertReceiptToBill) return null;
    const isApproved = row.approval_status === 'APPROVED';
    if (!isApproved) return <span className="p-1 text-slate-300 rounded cursor-not-allowed" title="Approve to enable Bill"><FileText size={14} /></span>;
    const bill = (billsData || []).find(b => b.receipt_advice === row.id);
    if (bill?.status === 'PAID') return <span className="p-1 text-slate-300 rounded cursor-not-allowed" title="Bill Paid"><FileText size={14} /></span>;
    if (bill && ['OPEN', 'PARTIALLY_PAID'].includes(bill.status)) return <button onClick={(e) => { e.stopPropagation(); navigate(`/purchase/bills/${bill.id}`); }} className="p-1 bg-amber-50 text-amber-600 rounded hover:bg-amber-100" title="Bill Awaiting Payment"><FileText size={14} /></button>;
    if (bill) return <button type="button" onClick={(e) => { e.stopPropagation(); navigate(`/purchase/bills/${bill.id}`); }} className="p-1 bg-slate-50 text-slate-500 rounded hover:bg-slate-100 transition" title="View Bill"><FileText size={14} /></button>;
    return <button onClick={(e) => { e.stopPropagation(); navigate(`/purchase/bills/new?receipt_id=${row.id}`); }} className="p-1 bg-emerald-50 text-emerald-600 rounded hover:bg-emerald-100 transition" title="Create Bill"><FileText size={14} /></button>;
  };

  const renderWagesBtn = (row) => {
    const isApproved = row.approval_status === 'APPROVED';
    if (!isApproved) return <span className="p-1 text-slate-300 rounded cursor-not-allowed" title="Approve to enable Wages"><Users size={14} /></span>;
    const wageStatus = receiptWageMap[row.id];
    if (wageStatus === 'CLOSED') return <span className="p-1 text-slate-300 rounded cursor-not-allowed" title="Wages Closed"><Users size={14} /></span>;
    if (wageStatus) return <span className="p-1 bg-green-50 text-green-600 rounded cursor-default" title="Wages Created"><Users size={14} /></span>;
    if (!canCreateWages) return null;
    return <button onClick={(e) => { e.stopPropagation(); navigate(`/freight/wages/new?receipt_id=${row.id}`); }} className="p-1 bg-purple-50 text-purple-600 rounded hover:bg-purple-100 transition" title="Create Wages"><Users size={14} /></button>;
  };

  const thCls = "text-left px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-primary-700 whitespace-nowrap";
  const SortTH = ({ children, sortKey, style }) => {
    const active = sort.key === sortKey;
    return (
      <th onClick={() => toggleSort(sortKey)} style={style}
        className={`${thCls} cursor-pointer select-none hover:bg-primary-100/70`}>
        <span className="inline-flex items-center gap-1">
          {children}
          <span className={`text-[8px] ${active ? 'text-primary-600' : 'text-slate-300'}`}>{active ? (sort.dir === 'asc' ? '▲' : '▼') : '▲'}</span>
        </span>
      </th>
    );
  };

  return (
    <MainLayout>
      <PageHeader compact title="Receipt Advice" breadcrumbs={[{ label: 'Sourcing' }, { label: 'Receipts' }]}
        hideCompanyFilter
        actions={{ ...(canCreateReceipt ? { createLink: '/purchase/receipts/new', createLabel: 'New Receipt' } : {}) }} />

      {/* Receipt Type Tabs */}
      {/* Toolbar */}
      <div className="hidden sm:flex items-center gap-2 px-1 py-1.5">
        {['All', 'Today', 'Week', 'Month', 'FY', 'Custom'].map((p) => (
          <button key={p} onClick={() => setDatePeriod(p)}
            className={`px-3 py-1 text-[12px] font-medium rounded-md border transition ${datePeriod === p ? 'bg-primary-600 text-white border-primary-600' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}>{p}</button>
        ))}
        {datePeriod === 'Custom' && (
          <>
            <input type="date" value={customRange.from} onChange={(e) => setCustomRange(r => ({ ...r, from: e.target.value }))} className="h-[30px] text-[11px] border border-slate-200 rounded-md px-2 bg-white" />
            <span className="text-[10px] text-slate-400">to</span>
            <input type="date" value={customRange.to} onChange={(e) => setCustomRange(r => ({ ...r, to: e.target.value }))} className="h-[30px] text-[11px] border border-slate-200 rounded-md px-2 bg-white" />
          </>
        )}
        <div className="flex-1" />
        <div className="relative">
          <input type="text" value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} placeholder="Search receipts…"
            className="h-[30px] w-[160px] text-[12px] border border-slate-200 rounded-md pl-3 pr-7 bg-white focus:ring-1 focus:ring-primary-400 focus:border-primary-400 placeholder-slate-400" />
          {searchTerm && <button onClick={() => setSearchTerm('')} className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-600"><X size={10} /></button>}
        </div>
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}
          className="h-[30px] text-[12px] font-medium text-slate-700 border border-slate-200 rounded-md bg-white cursor-pointer pl-3 pr-8 leading-none appearance-none bg-no-repeat focus:ring-1 focus:ring-primary-400 focus:border-primary-400"
          style={{ backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%2360594a' stroke-width='2.5'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E\")", backgroundPosition: 'right 8px center', backgroundSize: '12px' }}>
          <option value="ALL">Status</option>
          <option value="Full">Full</option>
          <option value="Partial">Partial</option>
          <option value="Completed">Completed</option>
        </select>
        <select
          value={flagFilter}
          onChange={(e) => setFlagFilter(e.target.value)}
          title="Pull up flagged receipts"
          className={`h-[30px] text-[12px] font-medium border rounded-md cursor-pointer pl-3 pr-8 leading-none appearance-none bg-no-repeat focus:ring-1 focus:ring-primary-400 focus:border-primary-400 ${flagFilter !== 'ALL' ? 'bg-red-50 text-red-700 border-red-200' : 'bg-white text-slate-700 border-slate-200'}`}
          style={{ backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%2360594a' stroke-width='2.5'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E\")", backgroundPosition: 'right 8px center', backgroundSize: '12px' }}
        >
          <option value="ALL">Flags</option>
          <option value="DEVIATION">Deviations</option>
          <option value="RATE">PO Rate Changed</option>
        </select>
        {canExportReceipt && <button onClick={handleExport} className="h-[30px] px-3 text-[11px] font-medium text-slate-600 border border-slate-200 rounded-md hover:bg-slate-50">Export</button>}
      </div>

      <ListState error={error} onRetry={refetch}>
      <MobileListCards rows={filteredData} isLoading={isLoading} searchTerm={searchTerm} onSearchChange={setSearchTerm}
        searchPlaceholder="Search receipt no, vendor, PO…" emptyMessage="No receipt advices found"
        config={{
          title: (row) => row.receipt_advice_no, subtitle: (row) => row.vendor_name,
          meta: (row) => formatDate(row.receipt_date),
          badge: (row) => ({ label: row.receipt_status || 'Pending', cls: row.receipt_status === 'Received' ? 'bg-emerald-100 text-emerald-700 border-emerald-300' : 'bg-amber-100 text-amber-700 border-amber-300' }),
          fields: (row) => [
            { label: 'Warehouse', value: row.warehouse_name },
            { label: 'Qty', value: row.total_received },
            { label: 'UOM', value: (row.uom_list || []).join(', ') || null },
            { label: 'POs', value: (row.linked_po_numbers || []).join(', ') || null },
            ...(row.has_deviation ? [{ label: 'Deviation', value: `Yes${row.deviation_count > 1 ? ` (${row.deviation_count})` : ''}` }] : []),
            ...(row.has_rate_change ? [{ label: 'PO Rate Changed', value: `Yes${row.rate_change_count > 1 ? ` (${row.rate_change_count})` : ''}` }] : []),
          ],
          actions: (row) => [{ icon: Eye, label: 'View', cls: 'text-blue-700 hover:bg-blue-50', onClick: () => navigate(`/purchase/receipts/${row.id}`) }],
        }}
        onRowClick={(row) => navigate(`/purchase/receipts/${row.id}`)} />

      {/* Desktop table */}
      <div className="hidden sm:block">
        <div className="border border-slate-200 rounded-md overflow-hidden bg-white">
          <div className="overflow-x-auto">
          <table className="w-full text-[12px]">
            <thead>
              <tr className="bg-primary-50 border-b-2 border-slate-300">
                <SortTH sortKey="receipt_advice_no">Receipt No</SortTH>
                {!colHidden('receipt_date') && <SortTH sortKey="receipt_date">Date</SortTH>}
                {!colHidden('warehouse_name') && <SortTH sortKey="warehouse_name">Warehouse</SortTH>}
                {!colHidden('vendor_name') && <SortTH sortKey="vendor_name">Vendor</SortTH>}
                {!colHidden('product_names') && <SortTH sortKey="product_names">Products</SortTH>}
                {!colHidden('total_received') && <SortTH sortKey="total_received">Qty</SortTH>}
                {!colHidden('uom_list') && <SortTH sortKey="uom_list">UOM</SortTH>}
                {!colHidden('linked_po_numbers') && <SortTH sortKey="linked_po_numbers">PO No</SortTH>}
                {!colHidden('linked_pr_numbers') && <SortTH sortKey="linked_pr_numbers">PR No</SortTH>}
                {!colHidden('receipt_status') && <SortTH sortKey="receipt_status">Status</SortTH>}
                <th className={thCls}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {isLoading ? (
                <tr><td colSpan={11} className="text-center py-8"><Loader2 size={20} className="animate-spin text-primary-500 inline" /></td></tr>
              ) : pagedData.length === 0 ? (
                <tr><td colSpan={11} className="text-center py-8 text-slate-400 text-[12px]">No receipt advices found</td></tr>
              ) : pagedData.map(row => {
                const isApproved = row.approval_status === 'APPROVED';
                return (
                  <tr key={row.id} onClick={() => navigate(`/purchase/receipts/${row.id}`)} className="odd:bg-white even:bg-primary-50/40 border-b border-slate-100 hover:bg-primary-50/70 cursor-pointer transition-colors">
                    <td className="px-2 py-1.5 whitespace-nowrap">
                      <span className="font-semibold text-slate-800">{row.receipt_advice_no}</span>
                      {row.has_deviation && (
                        <span className="ml-1.5 align-middle px-1.5 py-0.5 rounded bg-red-50 text-[10px] font-semibold text-red-700 border border-red-200" title="One or more lines received a quantity that deviates from the invoice">
                          Deviation{row.deviation_count > 1 ? ` (${row.deviation_count})` : ''}
                        </span>
                      )}
                      {row.has_rate_change && (
                        <span className="ml-1.5 align-middle px-1.5 py-0.5 rounded bg-amber-50 text-[10px] font-semibold text-amber-700 border border-amber-200" title="One or more lines were received at a rate different from the PO">
                          Rate Δ{row.rate_change_count > 1 ? ` (${row.rate_change_count})` : ''}
                        </span>
                      )}
                    </td>
                    {!colHidden('receipt_date') && <td className="px-2 py-1.5 text-slate-500 whitespace-nowrap">{row.receipt_date ? formatDate(row.receipt_date) : '—'}</td>}
                    {!colHidden('warehouse_name') && <td className="px-2 py-1.5 text-slate-600" style={{ maxWidth: 160 }}><div className="truncate">{row.warehouse_name || '—'}</div></td>}
                    {!colHidden('vendor_name') && <td className="px-2 py-1.5 text-slate-600" style={{ maxWidth: 160 }}><div className="truncate">{row.vendor_name || '—'}</div></td>}
                    {!colHidden('product_names') && <td className="px-2 py-1.5" style={{ maxWidth: 200 }}><div className="truncate"><ProductsCell names={row.product_names} /></div></td>}
                    {!colHidden('total_received') && <td className="px-2 py-1.5 text-slate-700 font-medium whitespace-nowrap">{row.total_received || 0}</td>}
                    {!colHidden('uom_list') && <td className="px-2 py-1.5 text-slate-600 whitespace-nowrap">{(row.uom_list || []).join(', ') || '—'}</td>}
                    {!colHidden('linked_po_numbers') && <td className="px-2 py-1.5 whitespace-nowrap">{renderPoLinks(row)}</td>}
                    {!colHidden('linked_pr_numbers') && <td className="px-2 py-1.5 whitespace-nowrap">{renderPrLinks(row)}</td>}
                    {!colHidden('receipt_status') && <td className="px-2 py-1.5 whitespace-nowrap"><StatusBadge status={row.receipt_status || 'Pending'} /></td>}
                    <td className="px-2 py-1.5" onClick={e => e.stopPropagation()}>
                      <div className="flex items-center gap-1 whitespace-nowrap">
                        {renderFreightBtn(row)}
                        {renderBillBtn(row)}
                        {renderWagesBtn(row)}
                        {isApproved ? (
                          <span className="p-1 text-emerald-500" title="Approved"><CheckCircle2 size={14} /></span>
                        ) : canApproveReceipt ? (
                          <button onClick={(e) => handleApprove(e, row)} className="p-1 bg-emerald-50 text-emerald-600 rounded hover:bg-emerald-100 transition" title="Approve"><CheckCircle2 size={14} /></button>
                        ) : null}
                        {canEditReceipt && <button onClick={(e) => { e.stopPropagation(); navigate(`/purchase/receipts/${row.id}`); }} className="p-1 text-blue-600 hover:bg-blue-50 rounded transition" title="Edit"><Pencil size={14} /></button>}
                        {canDeleteReceipt && <button onClick={(e) => handleDelete(e, row)} className="p-1 text-red-500 hover:bg-red-50 rounded transition" title="Delete"><Trash2 size={14} /></button>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        </div>

        {/* Pagination (shared component) */}
        <Pagination page={page} pageSize={PAGE_SIZE} total={filteredData.length} onChange={setPage} />
      </div>
      </ListState>
    </MainLayout>
  );
}
