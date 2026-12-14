from datetime import date

from django.db import transaction
from django.utils import timezone
from rest_framework import viewsets, status, filters
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.parsers import MultiPartParser, FormParser
from rest_framework.response import Response
from django_filters.rest_framework import DjangoFilterBackend

from common.concurrency import StaleUpdateCheckMixin
from core.mixins import WarehouseScopedQuerysetMixin, check_geo_fence
from rbac.permissions import HasModulePermission
from .stock_service import post_transfer_stock, post_shifting_stock
from .models import (
    StockDeclaration, OpeningStock,
    StockTransferDC, TransferLine,
    WarehouseShifting, ShiftingProduct,
    StockMovementRequest,
)
from .serializers import (
    StockDeclarationSerializer,
    StockTransferDCSerializer, WarehouseShiftingSerializer,
    StockMovementRequestSerializer,
)


def _stakeholder(user):
    """The StakeholderUser profile for a request user, or None."""
    return getattr(user, 'stakeholder_profile', None) or getattr(user, 'stakeholderuser', None)


def _user_warehouse_ids(user):
    """Return set of warehouse IDs the user has access to."""
    su = _stakeholder(user)
    if not su:
        return set()
    return set(su.warehouses.values_list('id', flat=True))


def _run_ai_photo_match(dispatch_photo_field, arrival_photo_field):
    """Run AI-powered photo comparison using Claude vision.
    Accepts two ImageField instances (dispatch & arrival)."""
    import anthropic
    import base64
    import json
    from pathlib import Path

    client = anthropic.Anthropic()
    content = []

    content.append({
        "type": "text",
        "text": (
            "You are verifying a stock movement shipment. "
            "Compare the DISPATCH photo (taken at the source warehouse/godown) "
            "with the ARRIVAL photo (taken at the destination warehouse/godown). "
            "Check:\n"
            "1. Vehicle/lorry number plate — do they match? Extract the number from each.\n"
            "2. Visual appearance — stickers, branding, color, body marks, any identifying features.\n"
            "3. Load condition — tarpaulin, covering, visible goods condition.\n"
            "4. Overall confidence that this is the same vehicle.\n\n"
            "DISPATCH PHOTO:"
        ),
    })

    for photo_field in [dispatch_photo_field]:
        img_path = photo_field.path
        ext = Path(img_path).suffix.lower().lstrip('.')
        media_map = {'jpg': 'jpeg', 'jpeg': 'jpeg', 'png': 'png', 'gif': 'gif', 'webp': 'webp'}
        media_type = f"image/{media_map.get(ext, 'jpeg')}"
        with open(img_path, 'rb') as f:
            img_data = base64.b64encode(f.read()).decode('utf-8')
        content.append({
            "type": "image",
            "source": {"type": "base64", "media_type": media_type, "data": img_data},
        })

    content.append({"type": "text", "text": "\nARRIVAL PHOTO:"})

    for photo_field in [arrival_photo_field]:
        img_path = photo_field.path
        ext = Path(img_path).suffix.lower().lstrip('.')
        media_map = {'jpg': 'jpeg', 'jpeg': 'jpeg', 'png': 'png', 'gif': 'gif', 'webp': 'webp'}
        media_type = f"image/{media_map.get(ext, 'jpeg')}"
        with open(img_path, 'rb') as f:
            img_data = base64.b64encode(f.read()).decode('utf-8')
        content.append({
            "type": "image",
            "source": {"type": "base64", "media_type": media_type, "data": img_data},
        })

    content.append({
        "type": "text",
        "text": (
            "\nRespond ONLY with valid JSON (no markdown):\n"
            '{"match": true/false, "score": 0-100, '
            '"dispatch_plate": "extracted number", "arrival_plate": "extracted number", '
            '"plate_match": true/false, '
            '"visual_match": true/false, '
            '"visual_details": "description of visual comparison", '
            '"load_condition": "description of load/tarpaulin condition", '
            '"reason": "one line summary"}'
        ),
    })

    response = client.messages.create(
        model="claude-sonnet-4-20250514",
        max_tokens=500,
        messages=[{"role": "user", "content": content}],
    )

    raw = response.content[0].text.strip()
    if raw.startswith('```'):
        raw = raw.split('\n', 1)[1].rsplit('```', 1)[0].strip()
    result = json.loads(raw)

    return {
        'status': 'MATCHED' if result.get('match') else 'MISMATCHED',
        'score': result.get('score', 0),
        'details': result,
    }


class StockDeclarationViewSet(WarehouseScopedQuerysetMixin, viewsets.ModelViewSet):
    queryset = StockDeclaration.objects.filter(is_active=True).select_related(
        'product', 'warehouse', 'godown', 'created_by', 'approved_by',
    )
    serializer_class = StockDeclarationSerializer
    permission_classes = [IsAuthenticated]
    warehouse_field = 'warehouse'
    warehouse_scope_include_null = True

    def get_queryset(self):
        qs = super().get_queryset()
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
                as_of_date=date.today(),
                defaults={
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
        'company', 'from_warehouse', 'from_godown', 'to_warehouse', 'to_godown',
        'transporter', 'source_request',
        'dispatch_photo_by__user', 'arrival_photo_by__user', 'manual_verified_by__user',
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
        """DRAFT to APPROVED."""
        t = self.get_object()
        if t.status != 'DRAFT':
            return Response({'error': f'Only DRAFT transfers can be approved (current: {t.get_status_display()}).'},
                            status=status.HTTP_400_BAD_REQUEST)
        t.status = 'APPROVED'
        t.save(update_fields=['status', 'updated_at'])
        return Response(self.get_serializer(t).data)

    @action(detail=True, methods=['post'], parser_classes=[MultiPartParser, FormParser])
    def send(self, request, pk=None):
        """APPROVED → SENT. From-warehouse dispatches with a lorry photo."""
        t = self.get_object()
        if t.status != 'APPROVED':
            return Response({'error': f'Only APPROVED transfers can be sent (current: {t.get_status_display()}).'},
                            status=status.HTTP_400_BAD_REQUEST)
        user_wh = _user_warehouse_ids(request.user)
        if t.from_warehouse_id not in user_wh:
            return Response({'error': 'Only the From warehouse can send this transfer.'},
                            status=status.HTTP_403_FORBIDDEN)
        ok, resp = check_geo_fence(request, t.from_warehouse)
        if not ok:
            return resp
        photo = request.FILES.get('photo')
        if not photo:
            return Response({'error': 'Dispatch photo is required.'}, status=status.HTTP_400_BAD_REQUEST)
        t.dispatch_photo = photo
        t.dispatch_photo_at = timezone.now()
        t.dispatch_photo_by = _stakeholder(request.user)
        t.status = 'SENT'
        t.save(update_fields=[
            'dispatch_photo', 'dispatch_photo_at', 'dispatch_photo_by',
            'status', 'updated_at',
        ])
        return Response(self.get_serializer(t).data)

    @action(detail=True, methods=['post'], parser_classes=[MultiPartParser, FormParser])
    def receive(self, request, pk=None):
        """SENT → RECEIVED. To-warehouse receives with a lorry photo."""
        t = self.get_object()
        if t.status != 'SENT':
            return Response({'error': f'Only SENT transfers can be received (current: {t.get_status_display()}).'},
                            status=status.HTTP_400_BAD_REQUEST)
        user_wh = _user_warehouse_ids(request.user)
        if t.to_warehouse_id not in user_wh:
            return Response({'error': 'Only the To warehouse can receive this transfer.'},
                            status=status.HTTP_403_FORBIDDEN)
        ok, resp = check_geo_fence(request, t.to_warehouse)
        if not ok:
            return resp
        photo = request.FILES.get('photo')
        if not photo:
            return Response({'error': 'Arrival photo is required.'}, status=status.HTTP_400_BAD_REQUEST)
        t.arrival_photo = photo
        t.arrival_photo_at = timezone.now()
        t.arrival_photo_by = _stakeholder(request.user)
        t.status = 'RECEIVED'
        t.save(update_fields=[
            'arrival_photo', 'arrival_photo_at', 'arrival_photo_by',
            'status', 'updated_at',
        ])
        return Response(self.get_serializer(t).data)

    @action(detail=True, methods=['post'], url_path='ai-verify')
    def ai_verify(self, request, pk=None):
        """Run AI photo matching on dispatch vs arrival photos."""
        t = self.get_object()
        if t.status != 'RECEIVED':
            return Response({'error': 'Transfer must be in RECEIVED status for AI verification.'},
                            status=status.HTTP_400_BAD_REQUEST)
        if not t.dispatch_photo or not t.arrival_photo:
            return Response({'error': 'Both dispatch and arrival photos are required.'},
                            status=status.HTTP_400_BAD_REQUEST)
        try:
            result = _run_ai_photo_match(t.dispatch_photo, t.arrival_photo)
            t.ai_match_status = result['status']
            t.ai_match_score = result.get('score')
            t.ai_match_details = result.get('details')
            t.ai_matched_at = timezone.now()
            t.save(update_fields=[
                'ai_match_status', 'ai_match_score', 'ai_match_details', 'ai_matched_at', 'updated_at',
            ])
        except Exception as e:
            t.ai_match_status = 'FAILED'
            t.ai_match_details = {'error': str(e)}
            t.ai_matched_at = timezone.now()
            t.save(update_fields=['ai_match_status', 'ai_match_details', 'ai_matched_at', 'updated_at'])
            return Response({'error': f'AI verification failed: {e}'}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)
        return Response(self.get_serializer(t).data)

    @action(detail=True, methods=['post'], url_path='manual-verify')
    def manual_verify(self, request, pk=None):
        """Manual approval/rejection after AI verification."""
        t = self.get_object()
        if t.status != 'RECEIVED':
            return Response({'error': 'Transfer must be in RECEIVED status for manual verification.'},
                            status=status.HTTP_400_BAD_REQUEST)
        action_val = request.data.get('action', '').upper()
        if action_val not in ('APPROVED', 'REJECTED'):
            return Response({'error': 'action must be APPROVED or REJECTED.'}, status=status.HTTP_400_BAD_REQUEST)
        with transaction.atomic():
            t.manual_verify_status = action_val
            t.manual_verified_by = _stakeholder(request.user)
            t.manual_verified_at = timezone.now()
            t.manual_verify_remarks = request.data.get('remarks', '')
            fields = ['manual_verify_status', 'manual_verified_by', 'manual_verified_at',
                       'manual_verify_remarks', 'updated_at']
            if action_val == 'APPROVED':
                t.status = 'CLOSED'
                fields.append('status')
            t.save(update_fields=fields)
            if action_val == 'APPROVED':
                post_transfer_stock(t)
        return Response(self.get_serializer(t).data)

    @action(detail=True, methods=['post'])
    def complete(self, request, pk=None):
        """APPROVED to COMPLETED (legacy path without photo verification)."""
        t = self.get_object()
        if t.status != 'APPROVED':
            return Response({'error': f'Only APPROVED transfers can be completed (current: {t.get_status_display()}).'},
                            status=status.HTTP_400_BAD_REQUEST)
        with transaction.atomic():
            t.status = 'COMPLETED'
            t.save(update_fields=['status', 'updated_at'])
            post_transfer_stock(t)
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
        'warehouse', 'from_godown', 'to_godown', 'source_request',
        'dispatch_photo_by__user', 'arrival_photo_by__user', 'manual_verified_by__user',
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
        """DRAFT/PENDING_APPROVAL to APPROVED."""
        s = self.get_object()
        if s.status not in ('DRAFT', 'PENDING_APPROVAL'):
            return Response({'error': f'Only Draft/Pending shiftings can be approved (current: {s.get_status_display()}).'},
                            status=status.HTTP_400_BAD_REQUEST)
        s.status = 'APPROVED'
        s.save(update_fields=['status', 'updated_at'])
        return Response(self.get_serializer(s).data)

    @action(detail=True, methods=['post'], parser_classes=[MultiPartParser, FormParser])
    def send(self, request, pk=None):
        """APPROVED → SENT. From-godown dispatches with a lorry photo."""
        s = self.get_object()
        if s.status != 'APPROVED':
            return Response({'error': f'Only APPROVED shiftings can be sent (current: {s.get_status_display()}).'},
                            status=status.HTTP_400_BAD_REQUEST)
        ok, resp = check_geo_fence(request, s.warehouse)
        if not ok:
            return resp
        photo = request.FILES.get('photo')
        if not photo:
            return Response({'error': 'Dispatch photo is required.'}, status=status.HTTP_400_BAD_REQUEST)
        s.dispatch_photo = photo
        s.dispatch_photo_at = timezone.now()
        s.dispatch_photo_by = _stakeholder(request.user)
        s.status = 'SENT'
        s.save(update_fields=[
            'dispatch_photo', 'dispatch_photo_at', 'dispatch_photo_by',
            'status', 'updated_at',
        ])
        return Response(self.get_serializer(s).data)

    @action(detail=True, methods=['post'], parser_classes=[MultiPartParser, FormParser])
    def receive(self, request, pk=None):
        """SENT → RECEIVED. To-godown receives with a lorry photo."""
        s = self.get_object()
        if s.status != 'SENT':
            return Response({'error': f'Only SENT shiftings can be received (current: {s.get_status_display()}).'},
                            status=status.HTTP_400_BAD_REQUEST)
        ok, resp = check_geo_fence(request, s.warehouse)
        if not ok:
            return resp
        photo = request.FILES.get('photo')
        if not photo:
            return Response({'error': 'Arrival photo is required.'}, status=status.HTTP_400_BAD_REQUEST)
        s.arrival_photo = photo
        s.arrival_photo_at = timezone.now()
        s.arrival_photo_by = _stakeholder(request.user)
        s.status = 'RECEIVED'
        s.save(update_fields=[
            'arrival_photo', 'arrival_photo_at', 'arrival_photo_by',
            'status', 'updated_at',
        ])
        return Response(self.get_serializer(s).data)

    @action(detail=True, methods=['post'], url_path='ai-verify')
    def ai_verify(self, request, pk=None):
        """Run AI photo matching on dispatch vs arrival photos."""
        s = self.get_object()
        if s.status != 'RECEIVED':
            return Response({'error': 'Shifting must be in RECEIVED status for AI verification.'},
                            status=status.HTTP_400_BAD_REQUEST)
        if not s.dispatch_photo or not s.arrival_photo:
            return Response({'error': 'Both dispatch and arrival photos are required.'},
                            status=status.HTTP_400_BAD_REQUEST)
        try:
            result = _run_ai_photo_match(s.dispatch_photo, s.arrival_photo)
            s.ai_match_status = result['status']
            s.ai_match_score = result.get('score')
            s.ai_match_details = result.get('details')
            s.ai_matched_at = timezone.now()
            s.save(update_fields=[
                'ai_match_status', 'ai_match_score', 'ai_match_details', 'ai_matched_at', 'updated_at',
            ])
        except Exception as e:
            s.ai_match_status = 'FAILED'
            s.ai_match_details = {'error': str(e)}
            s.ai_matched_at = timezone.now()
            s.save(update_fields=['ai_match_status', 'ai_match_details', 'ai_matched_at', 'updated_at'])
            return Response({'error': f'AI verification failed: {e}'}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)
        return Response(self.get_serializer(s).data)

    @action(detail=True, methods=['post'], url_path='manual-verify')
    def manual_verify(self, request, pk=None):
        """Manual approval/rejection after AI verification."""
        s = self.get_object()
        if s.status != 'RECEIVED':
            return Response({'error': 'Shifting must be in RECEIVED status for manual verification.'},
                            status=status.HTTP_400_BAD_REQUEST)
        action_val = request.data.get('action', '').upper()
        if action_val not in ('APPROVED', 'REJECTED'):
            return Response({'error': 'action must be APPROVED or REJECTED.'}, status=status.HTTP_400_BAD_REQUEST)
        with transaction.atomic():
            s.manual_verify_status = action_val
            s.manual_verified_by = _stakeholder(request.user)
            s.manual_verified_at = timezone.now()
            s.manual_verify_remarks = request.data.get('remarks', '')
            fields = ['manual_verify_status', 'manual_verified_by', 'manual_verified_at',
                       'manual_verify_remarks', 'updated_at']
            if action_val == 'APPROVED':
                s.status = 'CLOSED'
                fields.append('status')
            s.save(update_fields=fields)
            if action_val == 'APPROVED':
                post_shifting_stock(s)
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
        with transaction.atomic():
            smr.status = 'APPROVED'
            smr.approved_at = timezone.now()
            smr.approved_by = _stakeholder(request.user)
            smr.save(update_fields=['status', 'approved_at', 'approved_by', 'updated_at'])

            if smr.movement_type == 'SHIFTING':
                shifting = WarehouseShifting.objects.create(
                    warehouse=smr.from_warehouse,
                    from_godown=smr.from_godown,
                    to_godown=smr.to_godown,
                    reason_code=smr.reason_code or 'OTHER',
                    other_reason=smr.other_reason,
                    status='APPROVED',
                    source_request=smr,
                )
                for line in smr.products.all():
                    ShiftingProduct.objects.create(
                        shifting=shifting,
                        product=line.product,
                        batch=line.batch,
                        quantity=line.quantity,
                        uom=line.uom,
                    )
                smr.status = 'CONVERTED'
                smr.converted_shifting = shifting
                smr.save(update_fields=['status', 'converted_shifting', 'updated_at'])

            elif smr.movement_type == 'TRANSFER':
                transfer = StockTransferDC.objects.create(
                    company=smr.company,
                    from_warehouse=smr.from_warehouse,
                    from_godown=smr.from_godown,
                    to_warehouse=smr.to_warehouse,
                    to_godown=smr.to_godown,
                    transporter=smr.transporter,
                    vehicle_no=smr.vehicle_no,
                    remarks=smr.remarks,
                    status='APPROVED',
                    source_request=smr,
                )
                for line in smr.products.all():
                    TransferLine.objects.create(
                        transfer=transfer,
                        product=line.product,
                        batch=line.batch,
                        quantity=line.quantity,
                        uom=line.uom,
                    )
                smr.status = 'CONVERTED'
                smr.converted_transfer = transfer
                smr.save(update_fields=['status', 'converted_transfer', 'updated_at'])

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
            try:
                transfer = StockTransferDC.objects.get(id=transfer_id, is_active=True)
            except StockTransferDC.DoesNotExist:
                return Response({'error': 'Transfer not found.'}, status=status.HTTP_400_BAD_REQUEST)
            if smr.company_id and transfer.company_id and smr.company_id != transfer.company_id:
                return Response({'error': 'Transfer belongs to a different company.'},
                                status=status.HTTP_400_BAD_REQUEST)
            smr.converted_transfer = transfer
            fields.append('converted_transfer')
        if shifting_id:
            try:
                shifting = WarehouseShifting.objects.get(id=shifting_id, is_active=True)
            except WarehouseShifting.DoesNotExist:
                return Response({'error': 'Shifting not found.'}, status=status.HTTP_400_BAD_REQUEST)
            smr.converted_shifting = shifting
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
