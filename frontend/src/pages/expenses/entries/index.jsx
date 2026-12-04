/**
 * Expense Entries — the separate bill-style list for ERP expense entries
 * (ExpenseEntry), modelled on Purchase Bills: PageHeader + PeriodNavigator +
 * company filter + DataTable, Direct/Indirect + status filters, a New Expense
 * modal, a slide-in quick-view, and inline settlement (paid / outstanding).
 */
import { useState, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useGlobalCompany } from '@/hooks/useGlobalCompany.js';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import DataTable from '../../../components/common/DataTable';
import { Plus, Eye } from 'lucide-react';
import toast from 'react-hot-toast';
import apiClient from '../../../utils/api.js';
import useApiData from '../../../hooks/useApiData.js';
import { formatCurrency, formatDate } from '@/utils/formatters';
import { PeriodNavigator, usePeriodFilter } from '@/components/common/PeriodNavigator';
import ExpenseEntryQuickView from './ExpenseEntryQuickView.jsx';
import NewExpenseModal from './NewExpenseModal.jsx';

const GROUP_PILL = {
  DIRECT: 'bg-amber-50 text-amber-700 border-amber-200',
  INDIRECT: 'bg-violet-50 text-violet-700 border-violet-200',
};
const STATUS_PILL = {
  DRAFT: 'bg-slate-100 text-slate-600 border-slate-200',
  SUBMITTED: 'bg-sky-50 text-sky-700 border-sky-200',
  APPROVED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  REJECTED: 'bg-rose-50 text-rose-700 border-rose-200',
};

export default function ExpenseEntriesList() {
  const navigate = useNavigate();
  const { company } = useGlobalCompany();
  const period = usePeriodFilter();
  const [group, setGroup] = useState('');     // '' | DIRECT | INDIRECT
  const [status, setStatus] = useState('');
  const [quickId, setQuickId] = useState(null);
  const [showNew, setShowNew] = useState(false);
  const [sp] = useSearchParams();
  const ledgerFilter = sp.get('ledger') || '';

  const params = useMemo(() => {
    const p = new URLSearchParams({ page_size: '200' });
    if (company) p.set('company', company);
    if (group) p.set('group_type', group);
    if (status) p.set('status', status);
    return p.toString();
  }, [company, group, status]);

  const { data, isLoading: loading, refetch } = useApiData(`/api/purchase/expense-entries/?${params}`);
  const allRows = Array.isArray(data) ? data : (data?.results || []);
  const rows = useMemo(
    () => allRows.filter((r) => period.match(r.expense_date))
      .filter((r) => !ledgerFilter || r.ledger_name === ledgerFilter),
    [allRows, period, ledgerFilter],
  );

  const totals = useMemo(() => {
    let amt = 0, paid = 0;
    rows.forEach((r) => { amt += Number(r.amount) || 0; paid += Number(r.amount_paid) || 0; });
    return { amt, paid, out: amt - paid, count: rows.length };
  }, [rows]);

  const columns = [
    { key: 'entry_no', label: 'Entry', sortable: true,
      render: (_, r) => <span className="font-semibold text-slate-800">{r.entry_no}</span> },
    { key: 'expense_date', label: 'Date', sortable: true, render: (v) => formatDate(v) },
    { key: 'ledger_name', label: 'Ledger', render: (v, r) => (
      <span className="font-medium text-slate-800">{v}
        {r.sub_category && r.sub_category !== v && <span className="text-[11px] text-slate-400 font-normal"> · {r.sub_category}</span>}
      </span>
    ) },
    { key: 'group_type', label: 'Group', render: (v, r) => (
      <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10.5px] font-semibold ${GROUP_PILL[v] || ''}`}>{r.group_display}</span>
    ) },
    { key: 'amount', label: 'Amount', align: 'right', sortable: true, render: (v) => <span className="tabular-nums font-semibold">{formatCurrency(v)}</span> },
    { key: 'amount_paid', label: 'Paid', align: 'right', render: (v) => <span className="tabular-nums text-emerald-600">{formatCurrency(v)}</span> },
    { key: 'outstanding', label: 'Outstanding', align: 'right', render: (v) => (
      <span className={`tabular-nums font-semibold ${Number(v) > 0 ? 'text-rose-600' : 'text-slate-400'}`}>{Number(v) > 0 ? formatCurrency(v) : '—'}</span>
    ) },
    { key: 'status', label: 'Status', render: (v, r) => (
      <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10.5px] font-semibold ${STATUS_PILL[v] || ''}`}>{r.status_display}</span>
    ) },
    { key: '_act', label: '', sortable: false, render: (_, r) => (
      <button onClick={(e) => { e.stopPropagation(); setQuickId(r.id); }}
        className="inline-flex items-center gap-1 text-[11px] text-primary-600 font-semibold hover:underline"><Eye size={13} /> View</button>
    ) },
  ];

  const tile = (k, v, cls = '') => (
    <div className={`bg-white border border-slate-200 rounded-xl px-4 py-3 ${cls}`}>
      <div className="text-[10.5px] uppercase tracking-wide text-slate-500 font-semibold">{k}</div>
      <div className="font-bold text-[19px] mt-1 tabular-nums">{v}</div>
    </div>
  );

  return (
    <MainLayout>
      <PageHeader
        title="Expense Entries"
        subtitle={ledgerFilter ? `Filtered to ledger: ${ledgerFilter}` : 'Direct & Indirect expenses recorded in the ERP.'}
        breadcrumbs={[{ label: 'Expenses' }, { label: 'Expense Entries' }]}
        actions={{ right: (
          <button onClick={() => setShowNew(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-primary-600 text-white text-[13px] font-semibold hover:bg-primary-700">
            <Plus size={15} /> New Expense
          </button>
        ) }}
      />

      <div className="flex flex-wrap items-center gap-2.5 mb-3">
        <PeriodNavigator allowAll {...period.navProps} />
        <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden bg-white">
          {[['', 'All'], ['DIRECT', 'Direct'], ['INDIRECT', 'Indirect']].map(([v, t]) => (
            <button key={v || 'all'} onClick={() => setGroup(v)}
              className={`px-3 py-1.5 text-[12.5px] font-semibold ${group === v ? 'bg-primary-600 text-white' : 'text-slate-500 hover:bg-slate-50'}`}>{t}</button>
          ))}
        </div>
        <select value={status} onChange={(e) => setStatus(e.target.value)}
          className="px-3 py-1.5 rounded-lg border border-slate-200 text-[13px] bg-white">
          <option value="">All statuses</option>
          <option value="SUBMITTED">Submitted</option>
          <option value="APPROVED">Approved</option>
          <option value="REJECTED">Rejected</option>
        </select>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
        {tile('Entries', String(totals.count))}
        {tile('Total', formatCurrency(totals.amt), 'border-l-[3px] border-l-primary-500')}
        {tile('Paid', formatCurrency(totals.paid), 'border-l-[3px] border-l-emerald-500')}
        {tile('Outstanding', formatCurrency(totals.out), 'border-l-[3px] border-l-rose-500')}
      </div>

      <DataTable
        dense
        persistKey="expense-entries"
        exportFileName="expense-entries"
        columns={columns}
        data={rows}
        isLoading={loading}
        onRowClick={(r) => setQuickId(r.id)}
        emptyMessage="No expense entries for this period. Click New Expense to add one."
      />

      {quickId && (
        <ExpenseEntryQuickView
          id={quickId}
          onClose={() => setQuickId(null)}
          onChanged={refetch}
          onOpenFull={(id) => { setQuickId(null); navigate(`/expenses/entries/${id}`); }}
        />
      )}
      {showNew && (
        <NewExpenseModal onClose={() => setShowNew(false)} onSaved={() => { setShowNew(false); refetch(); toast.success('Expense saved'); }} />
      )}
    </MainLayout>
  );
}
