"""Expense Entry — the ERP's own staff-entered expenses (Direct / Indirect).

Serializer + viewset for ExpenseEntry: create / list / update, plus the
acknowledge -> entered-in-Tally lifecycle actions (same shape as PaymentMade),
and a `summary` action that returns the Direct/Indirect tree built from
ExpenseEntry rows (so the Expense Workspace can show the ERP side without
depending on the Tally snapshot).
"""
from decimal import Decimal

from django.db.models import Sum, Count
from django.utils import timezone
from rest_framework import viewsets, serializers, status, filters
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated
from rest_framework.parsers import MultiPartParser, FormParser, JSONParser
from django_filters.rest_framework import DjangoFilterBackend

from rbac.permissions import HasModulePermission
from .models import ExpenseEntry


def _stakeholder(user):
    return getattr(user, 'stakeholder_profile', None) or getattr(user, 'stakeholderuser', None)


class ExpenseEntrySerializer(serializers.ModelSerializer):
    company_name = serializers.CharField(source='company.legal_name', read_only=True, default='')
    group_display = serializers.CharField(source='get_group_type_display', read_only=True)
    mode_display = serializers.CharField(source='get_payment_mode_display', read_only=True)
    status_display = serializers.CharField(source='get_status_display', read_only=True)
    raised_by_name = serializers.CharField(source='raised_by.user.get_full_name', read_only=True, default='')

    class Meta:
        model = ExpenseEntry
        fields = [
            'id', 'entry_no', 'company', 'company_name',
            'group_type', 'group_display', 'sub_category', 'ledger_name',
            'expense_date', 'amount', 'payment_mode', 'mode_display',
            'ref_no', 'narration', 'attachment', 'status', 'status_display',
            'ack_status', 'acknowledged_by', 'acknowledged_at',
            'tally_entered_at', 'tally_voucher_no',
            'raised_by', 'raised_by_name', 'created_at', 'updated_at',
        ]
        read_only_fields = [
            'id', 'entry_no', 'ack_status', 'acknowledged_by', 'acknowledged_at',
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

    queryset = ExpenseEntry.objects.select_related('company', 'raised_by__user', 'acknowledged_by__user').filter(is_active=True)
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

    @action(detail=False, methods=['get'])
    def summary(self, request):
        """Direct/Indirect tree of ERP expense entries for the period, in the same
        shape the By-Category expense tree uses: {groups:[{key,label,value,
        subcategories:[{sub,value,count}]}]}. Filtered by company + date range."""
        qs = self.filter_queryset(self.get_queryset()).exclude(status='REJECTED')
        company = request.query_params.get('company')
        if company:
            qs = qs.filter(company_id=company)
        date_from = request.query_params.get('from')
        date_to = request.query_params.get('to')
        if date_from:
            qs = qs.filter(expense_date__gte=date_from)
        if date_to:
            qs = qs.filter(expense_date__lte=date_to)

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
