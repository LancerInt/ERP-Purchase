from datetime import date

from django.utils import timezone
from rest_framework import viewsets, status, filters
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.parsers import MultiPartParser, FormParser
from rest_framework.response import Response
from django_filters.rest_framework import DjangoFilterBackend

from common.concurrency import StaleUpdateCheckMixin
from core.mixins import WarehouseScopedQuerysetMixin
from rbac.permissions import HasModulePermission
from .models import (
    StockDeclaration, OpeningStock,
    StockTransferDC, WarehouseShifting, StockMovementRequest,
)
from .serializers import (
    StockDeclarationSerializer,
    StockTransferDCSerializer, WarehouseShiftingSerializer,
    StockMovementRequestSerializer,
)


def _stakeholder(user):
    """The StakeholderUser profile for a request user, or None."""
    return getattr(user, 'stakeholder_profile', None) or getattr(user, 'stakeholderuser', None)


class StockDeclarationViewSet(viewsets.ModelViewSet):
    serializer_class = StockDeclarationSerializer
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        qs = StockDeclaration.objects.filter(is_active=True).select_related(
            'product', 'warehouse', 'godown', 'created_by', 'approved_by',
        )
        st = self.request.query_params.get('status')
        if st:
            qs = qs.filter(approval_status=st.upper())
        return qs

    @action(detail=True, methods=['post'])
    def approve(self, request, pk=None):
        decl = self.get_object()
        if decl.approval_status != 'PENDING':
            return Response(
                {'error': f'Cannot approve — status is {decl.approval_status}.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        product = decl.product
        if decl.is_new_product and not product:
            from master.models import Product
            from master.serializers import ProductSerializer
            ctx = {'request': request}
            prod_data = {
                'product_name': decl.product_name,
                'description': decl.specification,
                'product_type': 'GOODS',
                'goods_sub_type': 'RAW_MATERIAL',
                'uom': decl.uom,
            }
            if decl.warehouse:
                prod_data['warehouse'] = decl.warehouse.pk
            ser = ProductSerializer(data=prod_data, context=ctx)
            ser.is_valid(raise_exception=True)
            product = ser.save(created_by=request.user)
            decl.product = product

        if product:
            OpeningStock.objects.update_or_create(
                product=product,
                warehouse=decl.warehouse,
                defaults={
                    'as_of_date': date.today(),
                    'quantity': decl.quantity,
                    'uom': decl.uom,
                    'created_by': request.user,
                },
            )

        decl.approval_status = 'APPROVED'
        decl.approved_by = request.user
        decl.approved_at = timezone.now()
        decl.admin_remarks = request.data.get('admin_remarks', decl.admin_remarks)
        decl.save()

        return Response(StockDeclarationSerializer(decl).data)

    @action(detail=True, methods=['post'])
    def reject(self, request, pk=None):
        decl = self.get_object()
        if decl.approval_status != 'PENDING':
            return Response(
                {'error': f'Cannot reject — status is {decl.approval_status}.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        decl.approval_status = 'REJECTED'
        decl.approved_by = request.user
        decl.approved_at = timezone.now()
        decl.admin_remarks = request.data.get('admin_remarks', '')
        decl.save()

        return Response(StockDeclarationSerializer(decl).data)


# ─────────────────────────────────────────────────────────────
# Stock-movement layer — ported from production. Reference/request
# documents only: approving one flips status; this build does NOT
# post stock-ledger rows (no stock tracking in the Purchase model).
# ─────────────────────────────────────────────────────────────

class StockTransferDCViewSet(WarehouseScopedQuerysetMixin, viewsets.ModelViewSet):
    """Stock Transfer (warehouse to warehouse)."""

    warehouse_field = ['from_warehouse', 'to_warehouse']
    queryset = StockTransferDC.objects.select_related(
        'company', 'from_warehouse', 'from_godown', 'to_warehouse', 'to_godown', 'transporter',
    ).prefetch_related('lines__product').filter(is_active=True)
    serializer_class = StockTransferDCSerializer
    permission_classes = [IsAuthenticated, HasModulePermission]
    module_name = 'Stock Transfer'
    module_category = 'INVENTORY'
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_fields = ['from_warehouse', 'to_warehouse', 'status', 'company']
    search_fields = ['transfer_no', 'vehicle_no']
    ordering_fields = ['created_date', 'transfer_date', 'transfer_no', 'status']
    ordering = ['-created_date']

    @action(detail=True, methods=['post'])
    def approve(self, request, pk=None):
        """DRAFT to APPROVED (no stock ledger in this build)."""
        t = self.get_object()
        if t.status != 'DRAFT':
            return Response({'error': f'Only DRAFT transfers can be approved (current: {t.get_status_display()}).'},
                            status=status.HTTP_400_BAD_REQUEST)
        t.status = 'APPROVED'
        t.save(update_fields=['status', 'updated_at'])
        return Response(self.get_serializer(t).data)

    @action(detail=True, methods=['post'])
    def complete(self, request, pk=None):
        """APPROVED to COMPLETED."""
        t = self.get_object()
        if t.status != 'APPROVED':
            return Response({'error': f'Only APPROVED transfers can be completed (current: {t.get_status_display()}).'},
                            status=status.HTTP_400_BAD_REQUEST)
        t.status = 'COMPLETED'
        t.save(update_fields=['status', 'updated_at'])
        return Response(self.get_serializer(t).data)

    @action(detail=True, methods=['post'])
    def cancel(self, request, pk=None):
        """DRAFT to CANCELLED."""
        t = self.get_object()
        if t.status != 'DRAFT':
            return Response({'error': 'Only DRAFT transfers can be cancelled.'},
                            status=status.HTTP_400_BAD_REQUEST)
        t.status = 'CANCELLED'
        t.save(update_fields=['status', 'updated_at'])
        return Response(self.get_serializer(t).data)


class WarehouseShiftingViewSet(WarehouseScopedQuerysetMixin, viewsets.ModelViewSet):
    """Warehouse Shifting (godown to godown, same warehouse)."""

    warehouse_field = 'warehouse'
    queryset = WarehouseShifting.objects.select_related(
        'warehouse', 'from_godown', 'to_godown',
    ).prefetch_related('products__product').filter(is_active=True)
    serializer_class = WarehouseShiftingSerializer
    permission_classes = [IsAuthenticated, HasModulePermission]
    module_name = 'Shifting'
    module_category = 'INVENTORY'
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_fields = ['warehouse', 'status']
    search_fields = ['shifting_no']
    ordering_fields = ['request_date', 'shifting_no', 'status']
    ordering = ['-request_date']

    @action(detail=True, methods=['post'])
    def approve(self, request, pk=None):
        """DRAFT/PENDING_APPROVAL to APPROVED (no stock ledger in this build)."""
        s = self.get_object()
        if s.status not in ('DRAFT', 'PENDING_APPROVAL'):
            return Response({'error': f'Only Draft/Pending shiftings can be approved (current: {s.get_status_display()}).'},
                            status=status.HTTP_400_BAD_REQUEST)
        s.status = 'APPROVED'
        s.save(update_fields=['status', 'updated_at'])
        return Response(self.get_serializer(s).data)


class StockMovementRequestViewSet(StaleUpdateCheckMixin, WarehouseScopedQuerysetMixin, viewsets.ModelViewSet):
    """Stock Movement Request — the request + approval layer before a Transfer /
    Shifting. No stock moves here; it moves when that Transfer/Shifting is
    approved. Approved requests are pulled into the Transfer/Shifting form.

    StaleUpdateCheckMixin: an edit replayed from the offline outbox carries
    X-If-Updated-At and gets 409 if the request changed meanwhile.
    """

    warehouse_field = 'from_warehouse'
    queryset = StockMovementRequest.objects.select_related(
        'company', 'from_warehouse', 'from_godown', 'to_warehouse', 'to_godown',
        'transporter', 'raised_by__user', 'approved_by__user',
    ).prefetch_related('products__product').filter(is_active=True)
    serializer_class = StockMovementRequestSerializer
    permission_classes = [IsAuthenticated, HasModulePermission]
    module_name = 'Stock Movement Request'
    module_category = 'INVENTORY'
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_fields = ['movement_type', 'status', 'from_warehouse', 'to_warehouse', 'company']
    search_fields = ['request_no', 'work_order_ref']
    ordering_fields = ['request_date', 'created_at', 'request_no', 'status']
    ordering = ['-request_date', '-created_at']

    @action(detail=True, methods=['post'])
    def approve(self, request, pk=None):
        smr = self.get_object()
        if smr.status not in ('DRAFT', 'PENDING_APPROVAL'):
            return Response({'error': f'Only Draft/Pending requests can be approved (current: {smr.get_status_display()}).'},
                            status=status.HTTP_400_BAD_REQUEST)
        smr.status = 'APPROVED'
        smr.approved_at = timezone.now()
        smr.approved_by = _stakeholder(request.user)
        smr.save(update_fields=['status', 'approved_at', 'approved_by', 'updated_at'])
        return Response(self.get_serializer(smr).data)

    @action(detail=True, methods=['post'])
    def reject(self, request, pk=None):
        smr = self.get_object()
        if smr.status not in ('DRAFT', 'PENDING_APPROVAL'):
            return Response({'error': 'Only Draft/Pending requests can be rejected.'},
                            status=status.HTTP_400_BAD_REQUEST)
        smr.status = 'REJECTED'
        smr.save(update_fields=['status', 'updated_at'])
        return Response(self.get_serializer(smr).data)

    @action(detail=True, methods=['post'])
    def convert(self, request, pk=None):
        smr = self.get_object()
        if smr.status != 'APPROVED':
            return Response({'error': 'Only an approved request can be converted.'},
                            status=status.HTTP_400_BAD_REQUEST)
        smr.status = 'CONVERTED'
        fields = ['status', 'updated_at']
        transfer_id = request.data.get('transfer_id')
        shifting_id = request.data.get('shifting_id')
        if transfer_id:
            smr.converted_transfer_id = transfer_id
            fields.append('converted_transfer')
        if shifting_id:
            smr.converted_shifting_id = shifting_id
            fields.append('converted_shifting')
        smr.save(update_fields=fields)
        return Response(self.get_serializer(smr).data)

    @action(detail=True, methods=['post'], parser_classes=[MultiPartParser, FormParser], url_path='upload-audio')
    def upload_audio(self, request, pk=None):
        smr = self.get_object()
        f = request.FILES.get('audio')
        if not f:
            return Response({'error': 'No audio file uploaded (key "audio").'}, status=status.HTTP_400_BAD_REQUEST)
        smr.audio_note = f
        smr.save(update_fields=['audio_note', 'updated_at'])
        return Response(self.get_serializer(smr).data)
