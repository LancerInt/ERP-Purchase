from datetime import date

from django.utils import timezone
from rest_framework import viewsets, status
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from .models import StockDeclaration, OpeningStock, StockTransferDC
from .serializers import StockDeclarationSerializer, BranchTransferSerializer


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


class BranchTransferViewSet(viewsets.ModelViewSet):
    """Branch Transfer — warehouse-to-warehouse goods transfer. On DISPATCH it
    creates a Local Freight movement (In Transit); CONFIRM RECEIPT flips both
    the transfer and its freight to Received."""
    serializer_class = BranchTransferSerializer
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        qs = StockTransferDC.objects.filter(is_active=True).select_related(
            'company', 'from_warehouse', 'to_warehouse', 'transporter', 'local_freight',
        ).prefetch_related('lines')
        company = self.request.query_params.get('company')
        if company:
            qs = qs.filter(company_id=company)
        st = self.request.query_params.get('status')
        if st:
            qs = qs.filter(status=st.upper())
        return qs

    def _create_local_freight(self, transfer):
        """On dispatch, create the Local Freight movement for this transfer."""
        from purchase.models import LocalFreight
        from purchase.local_freight import generate_local_freight_no
        lf = LocalFreight.objects.create(
            freight_no=generate_local_freight_no(),
            date=transfer.transfer_date,
            company=transfer.company,
            factory=transfer.to_warehouse,
            freight_type='STOCK_TRANSFER',
            lorry_no=transfer.lorry_no,
            transporter=transfer.transporter,
            freight_amount=0,
            is_dc=True,
            dc_no=transfer.transfer_no,
            dc_from=getattr(transfer.from_warehouse, 'name', '') or '',
            dc_to=getattr(transfer.to_warehouse, 'name', '') or '',
            dc_value=transfer.total_value,
            remarks=f'Branch Transfer {transfer.transfer_no} · ref {transfer.freight_ref}',
        )
        return lf

    @action(detail=True, methods=['post'], url_path='dispatch')
    def dispatch_transfer(self, request, pk=None):
        transfer = self.get_object()
        if transfer.status != 'DRAFT':
            return Response({'error': f'Only a Draft transfer can be dispatched (this is {transfer.get_status_display()}).'},
                            status=status.HTTP_400_BAD_REQUEST)
        lf = self._create_local_freight(transfer)
        transfer.local_freight = lf
        transfer.status = 'IN_TRANSIT'
        transfer.dispatched_at = timezone.now()
        transfer.save(update_fields=['local_freight', 'status', 'dispatched_at', 'updated_at'])
        return Response(BranchTransferSerializer(transfer).data)

    @action(detail=True, methods=['post'], url_path='confirm-receipt')
    def confirm_receipt(self, request, pk=None):
        transfer = self.get_object()
        if transfer.status != 'IN_TRANSIT':
            return Response({'error': f'Only an In-Transit transfer can be received (this is {transfer.get_status_display()}).'},
                            status=status.HTTP_400_BAD_REQUEST)
        transfer.status = 'RECEIVED'
        transfer.received_at = timezone.now()
        transfer.received_by = request.data.get('received_by', '') or ''
        transfer.save(update_fields=['status', 'received_at', 'received_by', 'updated_at'])
        return Response(BranchTransferSerializer(transfer).data)
