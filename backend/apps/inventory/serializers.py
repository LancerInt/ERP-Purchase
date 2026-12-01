from rest_framework import serializers
from .models import StockDeclaration, StockTransferDC, BranchTransferLine


class BranchTransferLineSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(required=False, allow_blank=True)
    line_value = serializers.DecimalField(max_digits=18, decimal_places=2, read_only=True)

    class Meta:
        model = BranchTransferLine
        fields = ['id', 'product', 'product_name', 'quantity', 'uom', 'rate', 'line_value']
        read_only_fields = ['id', 'line_value']


class BranchTransferSerializer(serializers.ModelSerializer):
    lines = BranchTransferLineSerializer(many=True, required=False)
    company_name = serializers.CharField(source='company.trade_name', read_only=True, default='')
    from_warehouse_name = serializers.CharField(source='from_warehouse.name', read_only=True, default='')
    to_warehouse_name = serializers.CharField(source='to_warehouse.name', read_only=True, default='')
    transporter_name = serializers.CharField(source='transporter.name', read_only=True, default='')
    status_display = serializers.CharField(source='get_status_display', read_only=True)
    total_value = serializers.DecimalField(max_digits=18, decimal_places=2, read_only=True)
    local_freight_no = serializers.CharField(source='local_freight.freight_no', read_only=True, default='')

    class Meta:
        model = StockTransferDC
        fields = [
            'id', 'transfer_no', 'dc_no', 'transfer_date', 'company', 'company_name',
            'from_warehouse', 'from_warehouse_name', 'to_warehouse', 'to_warehouse_name',
            'freight_ref', 'lorry_no', 'transporter', 'transporter_name',
            'status', 'status_display', 'dispatched_at', 'received_at', 'received_by',
            'local_freight', 'local_freight_no', 'remarks', 'total_value', 'lines',
            'created_at', 'updated_at',
        ]
        read_only_fields = [
            'id', 'transfer_no', 'status', 'dispatched_at', 'received_at',
            'local_freight', 'created_at', 'updated_at',
        ]

    def _save_lines(self, transfer, lines_data):
        transfer.lines.all().delete()
        for ld in lines_data:
            prod = ld.get('product')
            BranchTransferLine.objects.create(
                transfer=transfer,
                product=prod,
                product_name=ld.get('product_name') or (getattr(prod, 'product_name', '') if prod else ''),
                quantity=ld.get('quantity') or 0,
                uom=ld.get('uom') or 'KG',
                rate=ld.get('rate') or 0,
            )

    def create(self, validated_data):
        lines_data = validated_data.pop('lines', [])
        validated_data['created_by'] = self.context['request'].user
        transfer = super().create(validated_data)
        self._save_lines(transfer, lines_data)
        return transfer

    def update(self, instance, validated_data):
        lines_data = validated_data.pop('lines', None)
        transfer = super().update(instance, validated_data)
        if lines_data is not None:
            self._save_lines(transfer, lines_data)
        return transfer


class StockDeclarationSerializer(serializers.ModelSerializer):
    created_by_name = serializers.SerializerMethodField()
    approved_by_name = serializers.SerializerMethodField()
    product_sku = serializers.SerializerMethodField()
    warehouse_name = serializers.SerializerMethodField()
    godown_name = serializers.SerializerMethodField()

    class Meta:
        model = StockDeclaration
        fields = [
            'id', 'product', 'is_new_product', 'product_name',
            'specification', 'quantity', 'uom', 'warehouse', 'godown',
            'approval_status', 'approved_by', 'approved_by_name',
            'approved_at', 'admin_remarks',
            'created_by', 'created_by_name', 'product_sku',
            'warehouse_name', 'godown_name', 'created_at', 'updated_at',
        ]
        read_only_fields = [
            'id', 'approval_status', 'approved_by', 'approved_at',
            'created_by', 'created_at', 'updated_at',
        ]

    def get_created_by_name(self, obj):
        u = obj.created_by
        if u:
            return u.get_full_name() or u.username
        return ''

    def get_approved_by_name(self, obj):
        u = obj.approved_by
        if u:
            return u.get_full_name() or u.username
        return ''

    def get_product_sku(self, obj):
        if obj.product:
            return obj.product.sku_code
        return ''

    def get_warehouse_name(self, obj):
        if obj.warehouse:
            return obj.warehouse.name
        return ''

    def get_godown_name(self, obj):
        if obj.godown:
            return obj.godown.godown_name
        return ''

    def create(self, validated_data):
        validated_data['created_by'] = self.context['request'].user
        if validated_data.get('product'):
            validated_data['is_new_product'] = False
            validated_data['product_name'] = validated_data['product'].product_name
        else:
            validated_data['is_new_product'] = True
        return super().create(validated_data)
