"""Expense Entry — the ERP's own staff-entered expenses (Direct / Indirect).

Serializer + viewset for ExpenseEntry: create / list / update, plus the
acknowledge -> entered-in-Tally lifecycle actions (same shape as PaymentMade),
and a `summary` action that returns the Direct/Indirect tree built from
ExpenseEntry rows (so the Expense Workspace can show the ERP side without
depending on the Tally snapshot).
"""
from decimal import Decimal

from django.db.models import Sum, Count, Avg, Max, F, DecimalField
from django.db.models.functions import TruncMonth, Coalesce
from django.utils import timezone
from rest_framework import viewsets, serializers, status, filters
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated
from rest_framework.parsers import MultiPartParser, FormParser, JSONParser
from django_filters.rest_framework import DjangoFilterBackend

from rbac.permissions import HasModulePermission
from .models import ExpenseEntry, ExpensePayment, ExpenseBudget


def _fy_start_year(d):
    """Financial year (Apr–Mar) start year for a date: Jan–Mar -> prev year."""
    return d.year - 1 if d.month < 4 else d.year


def _stakeholder(user):
    return getattr(user, 'stakeholder_profile', None) or getattr(user, 'stakeholderuser', None)


class ExpensePaymentSerializer(serializers.ModelSerializer):
    mode_display = serializers.CharField(source='get_mode_display', read_only=True)

    class Meta:
        model = ExpensePayment
        fields = ['id', 'expense', 'payment_date', 'amount', 'mode', 'mode_display', 'utr', 'notes', 'created_at']
        read_only_fields = ['id', 'created_at']
        extra_kwargs = {'expense': {'required': False}}


class ExpenseEntrySerializer(serializers.ModelSerializer):
    company_name = serializers.CharField(source='company.legal_name', read_only=True, default='')
    group_display = serializers.CharField(source='get_group_type_display', read_only=True)
    mode_display = serializers.CharField(source='get_payment_mode_display', read_only=True)
    status_display = serializers.CharField(source='get_status_display', read_only=True)
    raised_by_name = serializers.CharField(source='raised_by.user.get_full_name', read_only=True, default='')
    outstanding = serializers.SerializerMethodField()
    payments = ExpensePaymentSerializer(many=True, read_only=True)

    def get_outstanding(self, obj):
        return float(obj.outstanding)

    class Meta:
        model = ExpenseEntry
        fields = [
            'id', 'entry_no', 'company', 'company_name',
            'group_type', 'group_display', 'sub_category', 'ledger_name',
            'expense_date', 'amount', 'amount_paid', 'outstanding',
            'payment_mode', 'mode_display',
            'ref_no', 'narration', 'attachment', 'status', 'status_display',
            'ack_status', 'acknowledged_by', 'acknowledged_at',
            'tally_entered_at', 'tally_voucher_no',
            'raised_by', 'raised_by_name', 'payments', 'created_at', 'updated_at',
        ]
        read_only_fields = [
            'id', 'entry_no', 'amount_paid', 'ack_status', 'acknowledged_by', 'acknowledged_at',
            'tally_entered_at', 'tally_voucher_no', 'raised_by', 'created_at', 'updated_at',
        ]
        extra_kwargs = {
            'sub_category': {'required': False, 'allow_blank': True},
            'ref_no': {'required': False, 'allow_blank': True},
            'narration': {'required': False, 'allow_blank': True},
            'attachment': {'required': False, 'allow_null': True},
            'status': {'required': False},
        }

    def validate_amount(self, v):
        if v is None or Decimal(v) <= 0:
            raise serializers.ValidationError('Amount must be greater than zero.')
        return v

    def create(self, validated_data):
        request = self.context.get('request')
        if request is not None and not validated_data.get('raised_by'):
            validated_data['raised_by'] = _stakeholder(request.user)
        return super().create(validated_data)


class ExpenseEntryViewSet(viewsets.ModelViewSet):
    """Staff-entered Direct/Indirect expenses."""

    queryset = (ExpenseEntry.objects
                .select_related('company', 'raised_by__user', 'acknowledged_by__user')
                .prefetch_related('payments')
                .filter(is_active=True))
    serializer_class = ExpenseEntrySerializer
    permission_classes = [IsAuthenticated, HasModulePermission]
    module_name = 'Expense Register'
    module_category = 'EXPENSES'
    parser_classes = [JSONParser, MultiPartParser, FormParser]
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_fields = ['company', 'group_type', 'sub_category', 'status', 'payment_mode']
    search_fields = ['entry_no', 'ledger_name', 'ref_no', 'narration']
    ordering_fields = ['expense_date', 'amount', 'created_at', 'entry_no']
    ordering = ['-expense_date', '-created_at']

    @action(detail=True, methods=['post'])
    def acknowledge(self, request, pk=None):
        """Finance acknowledges the expense (PENDING_ACK -> ACKNOWLEDGED)."""
        e = self.get_object()
        e.ack_status = 'ACKNOWLEDGED'
        e.acknowledged_by = _stakeholder(request.user)
        e.acknowledged_at = timezone.now()
        e.save(update_fields=['ack_status', 'acknowledged_by', 'acknowledged_at', 'updated_at'])
        return Response(self.get_serializer(e).data)

    @action(detail=True, methods=['post'], url_path='mark-entered')
    def mark_entered(self, request, pk=None):
        """Mark that it has been entered in Tally (ACKNOWLEDGED -> ENTERED_IN_TALLY)."""
        e = self.get_object()
        e.ack_status = 'ENTERED_IN_TALLY'
        e.tally_entered_at = timezone.now()
        vno = (request.data.get('tally_voucher_no') or '').strip()
        fields = ['ack_status', 'tally_entered_at', 'updated_at']
        if vno:
            e.tally_voucher_no = vno
            fields.append('tally_voucher_no')
        e.save(update_fields=fields)
        return Response(self.get_serializer(e).data)

    @action(detail=True, methods=['post'])
    def approve(self, request, pk=None):
        """SUBMITTED -> APPROVED."""
        e = self.get_object()
        e.status = 'APPROVED'
        e.save(update_fields=['status', 'updated_at'])
        return Response(self.get_serializer(e).data)

    @action(detail=True, methods=['post'])
    def reject(self, request, pk=None):
        e = self.get_object()
        e.status = 'REJECTED'
        e.save(update_fields=['status', 'updated_at'])
        return Response(self.get_serializer(e).data)

    @action(detail=True, methods=['get', 'post'])
    def pay(self, request, pk=None):
        """GET: list settlements. POST: record one (payment_date, amount, mode,
        utr, notes) and resum amount_paid. Over-payment is refused."""
        e = self.get_object()
        if request.method.lower() == 'get':
            return Response(ExpensePaymentSerializer(e.payments.filter(is_active=True), many=True).data)
        data = dict(request.data)
        amt = Decimal(str(data.get('amount') or '0'))
        if amt <= 0:
            return Response({'error': 'Payment amount must be greater than zero.'}, status=status.HTTP_400_BAD_REQUEST)
        if amt > e.outstanding + Decimal('0.01'):
            return Response({'error': f'Payment {amt} exceeds outstanding {e.outstanding}.'},
                            status=status.HTTP_400_BAD_REQUEST)
        ser = ExpensePaymentSerializer(data={
            'payment_date': data.get('payment_date'),
            'amount': str(amt),
            'mode': data.get('mode') or e.payment_mode or 'BANK',
            'utr': data.get('utr') or '',
            'notes': data.get('notes') or '',
        })
        ser.is_valid(raise_exception=True)
        ser.save(expense=e)
        e.recompute_paid()
        return Response(self.get_serializer(e).data, status=status.HTTP_201_CREATED)

    def _scoped(self, request, include_rejected=False):
        """Base queryset for insight actions: company + date-range + group_type
        scoped, rejected excluded by default."""
        qs = self.get_queryset()
        if not include_rejected:
            qs = qs.exclude(status='REJECTED')
        company = request.query_params.get('company')
        if company:
            qs = qs.filter(company_id=company)
        df = request.query_params.get('from')
        dt = request.query_params.get('to')
        if df:
            qs = qs.filter(expense_date__gte=df)
        if dt:
            qs = qs.filter(expense_date__lte=dt)
        gt = request.query_params.get('group_type')
        if gt:
            qs = qs.filter(group_type=gt)
        return qs

    @action(detail=False, methods=['get'])
    def summary(self, request):
        """Direct/Indirect tree of ERP expense entries for the period, in the same
        shape the By-Category expense tree uses: {groups:[{key,label,value,
        subcategories:[{sub,value,count}]}]}. Filtered by company + date range."""
        qs = self._scoped(request)

        agg = (qs.values('group_type', 'sub_category')
                 .annotate(value=Sum('amount'), count=Count('id')))
        bucket = {}
        for r in agg:
            g = r['group_type']
            bucket.setdefault(g, {}).setdefault(r['sub_category'] or '(Other)', {'value': Decimal('0'), 'count': 0})
            cell = bucket[g][r['sub_category'] or '(Other)']
            cell['value'] += r['value'] or Decimal('0')
            cell['count'] += r['count'] or 0

        labels = {'DIRECT': 'Direct Expenses', 'INDIRECT': 'Indirect Expenses'}
        groups = []
        for g in ('DIRECT', 'INDIRECT'):
            subs = bucket.get(g, {})
            rows = [{'sub': s, 'value': float(v['value']), 'count': v['count']}
                    for s, v in sorted(subs.items())]
            groups.append({
                'key': g,
                'label': labels[g],
                'value': float(sum(v['value'] for v in subs.values())),
                'subcategories': rows,
            })
        return Response({'groups': groups})

    @action(detail=False, methods=['get'])
    def payables(self, request):
        """Unpaid / part-paid expenses with outstanding + ageing bucket."""
        from datetime import date
        qs = self._scoped(request).filter(amount__gt=F('amount_paid'))
        today = date.today()
        rows, total_out = [], Decimal('0')
        buckets = {'0-30': Decimal('0'), '31-60': Decimal('0'), '61-90': Decimal('0'), '90+': Decimal('0')}
        for e in qs.order_by('expense_date'):
            out = e.outstanding
            if out <= 0:
                continue
            total_out += out
            age = (today - e.expense_date).days if e.expense_date else 0
            b = '0-30' if age <= 30 else '31-60' if age <= 60 else '61-90' if age <= 90 else '90+'
            buckets[b] += out
            rows.append({
                'id': str(e.id), 'entry_no': e.entry_no, 'ledger_name': e.ledger_name,
                'sub_category': e.sub_category or '',
                'group_type': e.group_type, 'group_display': e.get_group_type_display(),
                'expense_date': e.expense_date,
                'amount': float(e.amount), 'paid': float(e.amount_paid), 'outstanding': float(out),
                'age_days': age, 'bucket': b,
                'attachment': (e.attachment.url if e.attachment else None),
            })
        return Response({
            'rows': rows, 'total_outstanding': float(total_out),
            'ageing': {k: float(v) for k, v in buckets.items()},
        })

    @action(detail=False, methods=['get'], url_path='by-ledger')
    def by_ledger(self, request):
        """Per-ledger roll-up: total, count, avg, last entry date, paid/outstanding."""
        qs = self._scoped(request)
        agg = (qs.values('ledger_name', 'group_type')
                 .annotate(total=Sum('amount'), count=Count('id'), avg=Avg('amount'),
                           paid=Sum('amount_paid'), last=Max('expense_date'))
                 .order_by('-total'))
        rows = [{
            'ledger_name': r['ledger_name'], 'group_type': r['group_type'],
            'total': float(r['total'] or 0), 'count': r['count'],
            'avg': float(r['avg'] or 0), 'paid': float(r['paid'] or 0),
            'outstanding': float((r['total'] or 0) - (r['paid'] or 0)), 'last': r['last'],
        } for r in agg]
        return Response({'rows': rows, 'total': float(sum(r['total'] for r in rows))})

    @action(detail=False, methods=['get'])
    def monthly(self, request):
        """Direct vs Indirect spend per month (for the trend table + bars)."""
        qs = self._scoped(request)
        agg = (qs.annotate(m=TruncMonth('expense_date'))
                 .values('m', 'group_type')
                 .annotate(total=Sum('amount')).order_by('m'))
        months = {}
        for r in agg:
            key = r['m'].strftime('%Y-%m') if r['m'] else '—'
            months.setdefault(key, {'month': key, 'DIRECT': 0.0, 'INDIRECT': 0.0})
            months[key][r['group_type']] = float(r['total'] or 0)
        rows = [dict(v, total=v['DIRECT'] + v['INDIRECT']) for v in sorted(months.values(), key=lambda x: x['month'])]
        return Response({'rows': rows})

    @action(detail=False, methods=['get'], url_path='top-spend')
    def top_spend(self, request):
        """Cost drivers: biggest ledgers ranked, with % share of total spend and
        Direct/Indirect tag — "where we spend the most"."""
        qs = self._scoped(request)
        grand = float(qs.aggregate(s=Sum('amount'))['s'] or 0) or 1.0
        agg = (qs.values('ledger_name', 'group_type', 'sub_category')
                 .annotate(total=Sum('amount'), count=Count('id'))
                 .order_by('-total')[:15])
        rows = [{
            'ledger_name': r['ledger_name'], 'group_type': r['group_type'],
            'sub_category': r['sub_category'], 'total': float(r['total'] or 0),
            'count': r['count'], 'share': round(float(r['total'] or 0) / grand * 100, 1),
        } for r in agg]
        return Response({'rows': rows, 'grand_total': grand})

    @action(detail=False, methods=['get'], url_path='payments-list')
    def payments_list(self, request):
        """All settlements across expenses in the period (company/date scoped)."""
        from .models import ExpensePayment
        qs = ExpensePayment.objects.filter(is_active=True).select_related('expense', 'expense__company')
        company = request.query_params.get('company')
        if company:
            qs = qs.filter(expense__company_id=company)
        df = request.query_params.get('from')
        dt = request.query_params.get('to')
        if df:
            qs = qs.filter(payment_date__gte=df)
        if dt:
            qs = qs.filter(payment_date__lte=dt)
        rows = [{
            'id': str(p.id), 'payment_date': p.payment_date, 'amount': float(p.amount),
            'mode': p.get_mode_display(), 'utr': p.utr,
            'entry_no': p.expense.entry_no, 'ledger_name': p.expense.ledger_name,
            'expense_id': str(p.expense_id),
        } for p in qs.order_by('-payment_date')[:300]]
        return Response({'rows': rows, 'total': float(sum(r['amount'] for r in rows))})

    # ───────────────────────── Due / Overdue reminders ─────────────────────────
    @action(detail=False, methods=['get'])
    def due(self, request):
        """Unpaid / part-paid expenses bucketed by a derived due date.

        Due date = expense_date + `term` days (default 30, from ?term=). An
        entry is overdue when today > due and still has outstanding > 0. The
        response mirrors the Purchase payables 'This Week' view: KPI totals +
        a row list with days-late / due-in and a bucket tag.
        """
        from datetime import date, timedelta
        try:
            term = int(request.query_params.get('term') or 30)
        except (TypeError, ValueError):
            term = 30
        today = date.today()
        week_end = today + timedelta(days=7)
        qs = self._scoped(request).filter(amount__gt=F('amount_paid'))
        rows = []
        overdue_total = Decimal('0'); week_total = Decimal('0'); upcoming_total = Decimal('0')
        overdue_n = 0; week_n = 0
        vendors = set()
        for e in qs.order_by('expense_date'):
            out = e.outstanding
            if out <= 0 or not e.expense_date:
                continue
            due = e.expense_date + timedelta(days=term)
            days = (due - today).days  # <0 overdue, >=0 upcoming
            if days < 0:
                bucket = 'OVERDUE'; overdue_total += out; overdue_n += 1
            elif due <= week_end:
                bucket = 'DUE'; week_total += out; week_n += 1
            else:
                bucket = 'UPCOMING'; upcoming_total += out
            if bucket in ('OVERDUE', 'DUE'):
                vendors.add(e.ledger_name)
            rows.append({
                'id': str(e.id), 'entry_no': e.entry_no, 'ledger_name': e.ledger_name,
                'sub_category': e.sub_category or '',
                'group_type': e.group_type, 'group_display': e.get_group_type_display(),
                'expense_date': e.expense_date, 'due_date': due,
                'outstanding': float(out), 'days': days, 'bucket': bucket,
                'attachment': (e.attachment.url if e.attachment else None),
            })
        # Due-or-overdue first (most urgent), then upcoming; each by due date.
        order = {'OVERDUE': 0, 'DUE': 1, 'UPCOMING': 2}
        rows.sort(key=lambda r: (order[r['bucket']], r['due_date']))
        return Response({
            'term': term,
            'rows': rows,
            'total_due_week': float(week_total + overdue_total),
            'overdue_total': float(overdue_total), 'overdue_count': overdue_n,
            'week_total': float(week_total), 'week_count': week_n,
            'upcoming_total': float(upcoming_total),
            'vendors_affected': len(vendors),
        })

    # ───────────────────────── Budget vs Actual ─────────────────────────
    def _budget_qs(self, request):
        qs = ExpenseBudget.objects.filter(is_active=True)
        company = request.query_params.get('company')
        if company:
            qs = qs.filter(company_id=company)
        return qs

    @action(detail=False, methods=['get', 'post'])
    def budgets(self, request):
        """GET: list budgets for a company+FY. POST: upsert one budget
        {company, ledger_name, group_type?, fy_start_year, fy_amount,
        month_overrides?}."""
        if request.method.lower() == 'post':
            d = request.data
            company = d.get('company')
            ledger = (d.get('ledger_name') or '').strip()
            fy = d.get('fy_start_year')
            if not (company and ledger and fy):
                return Response({'detail': 'company, ledger_name, fy_start_year are required'},
                                status=status.HTTP_400_BAD_REQUEST)
            try:
                amt = Decimal(str(d.get('fy_amount') or '0'))
            except (TypeError, ValueError):
                amt = Decimal('0')
            obj, _created = ExpenseBudget.objects.update_or_create(
                company_id=company, ledger_name=ledger, fy_start_year=int(fy),
                defaults={
                    'group_type': d.get('group_type') or '',
                    'fy_amount': amt,
                    'month_overrides': d.get('month_overrides') or {},
                },
            )
            return Response({'id': str(obj.id), 'ledger_name': obj.ledger_name,
                             'fy_start_year': obj.fy_start_year, 'fy_amount': float(obj.fy_amount)})
        fy = request.query_params.get('fy_start_year')
        qs = self._budget_qs(request)
        if fy:
            qs = qs.filter(fy_start_year=int(fy))
        rows = [{'id': str(b.id), 'ledger_name': b.ledger_name, 'group_type': b.group_type,
                 'fy_start_year': b.fy_start_year, 'fy_amount': float(b.fy_amount),
                 'month_overrides': b.month_overrides or {}} for b in qs]
        return Response({'rows': rows})

    @action(detail=False, methods=['get'], url_path='budget-vs-actual')
    def budget_vs_actual(self, request):
        """Compare budget to actual spend per ledger for a financial year.

        ?fy_start_year (default: current FY). Optional ?month=YYYY-MM to compare
        that month's budget (override or fy/12) to the month's actual spend;
        otherwise compares the full-FY budget to FY-to-date actual.
        """
        from datetime import date
        fy = request.query_params.get('fy_start_year')
        fy = int(fy) if fy else _fy_start_year(date.today())
        month = request.query_params.get('month')  # 'YYYY-MM' or None
        fy_from = date(fy, 4, 1)
        fy_to = date(fy + 1, 3, 31)

        actual_qs = self.get_queryset().exclude(status='REJECTED').filter(
            expense_date__gte=fy_from, expense_date__lte=fy_to)
        company = request.query_params.get('company')
        if company:
            actual_qs = actual_qs.filter(company_id=company)
        if month:
            actual_qs = actual_qs.filter(expense_date__year=int(month[:4]),
                                         expense_date__month=int(month[5:7]))
        actuals = {r['ledger_name']: (r['spent'] or Decimal('0'), r['group_type'])
                   for r in actual_qs.values('ledger_name', 'group_type').annotate(spent=Sum('amount'))}

        budgets = {b.ledger_name: b for b in self._budget_qs(request).filter(fy_start_year=fy)}

        names = set(actuals) | set(budgets)
        rows = []
        tot_budget = Decimal('0'); tot_actual = Decimal('0')
        for name in names:
            b = budgets.get(name)
            budget = (b.month_budget(month) if (b and month) else (b.fy_amount if b else Decimal('0')))
            spent = actuals.get(name, (Decimal('0'), ''))[0]
            grp = (b.group_type if b and b.group_type else actuals.get(name, (0, ''))[1])
            tot_budget += budget; tot_actual += spent
            pct = float(spent / budget * 100) if budget else None
            rows.append({
                'ledger_name': name, 'group_type': grp,
                'budget': float(budget), 'actual': float(spent),
                'variance': float(budget - spent),
                'pct_used': round(pct, 1) if pct is not None else None,
                'over': bool(budget and spent > budget),
                'has_budget': b is not None,
            })
        rows.sort(key=lambda r: r['actual'], reverse=True)
        return Response({
            'fy_start_year': fy, 'month': month,
            'rows': rows,
            'total_budget': float(tot_budget), 'total_actual': float(tot_actual),
            'total_variance': float(tot_budget - tot_actual),
        })
