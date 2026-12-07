from django.db import transaction
from rest_framework import serializers
from common.client_id import ClientIdMixin
from .models import (
    StockDeclaration,
    StockTransferDC, TransferLine,
    WarehouseShifting, ShiftingProduct,
    StockMovementRequest, StockMovementRequestLine,
)


# ───────────────────────── Transfers ─────────────────────────

class TransferLineSerializer(serializers.ModelSerializer):
    id = serializers.UUIDField(required=False, allow_null=True)
    product_sku = serializers.CharField(source='product.sku_code', read_only=True, default='')
    product_name = serializers.CharField(source='product.product_name', read_only=True, default='')
    source_godown_name = serializers.CharField(source='source_godown.godown_name', read_only=True, default='')
    destination_godown_name = serializers.CharField(source='destination_godown.godown_name', read_only=True, default='')

    class Meta:
        model = TransferLine
        fields = [
            'id', 'product', 'product_sku', 'product_name', 'batch', 'quantity', 'uom',
            'source_godown', 'source_godown_name', 'destination_godown', 'destination_godown_name',
        ]
        extra_kwargs = {
            'batch': {'required': False, 'allow_blank': True},
            'uom': {'required': False, 'allow_blank': True},
            'source_godown': {'required': False, 'allow_null': True},
            'destination_godown': {'required': False, 'allow_null': True},
        }


class StockTransferDCSerializer(serializers.ModelSerializer):
    lines = TransferLineSerializer(many=True, required=False)
    company_name = serializers.CharField(source='company.legal_name', read_only=True, default='')
    from_warehouse_name = serializers.CharField(source='from_warehouse.name', read_only=True, default='')
    to_warehouse_name = serializers.CharField(source='to_warehouse.name', read_only=True, default='')
    from_godown_name = serializers.CharField(source='from_godown.godown_name', read_only=True, default='')
    to_godown_name = serializers.CharField(source='to_godown.godown_name', read_only=True, default='')
    transporter_name = serializers.CharField(source='transporter.name', read_only=True, default='')
    status_display = serializers.CharField(source='get_status_display', read_only=True)
    total_qty = serializers.SerializerMethodField()

    def get_total_qty(self, obj):
        return float(sum((line.quantity or 0) for line in obj.lines.all()))

    dispatch_photo_by_name = serializers.SerializerMethodField()
    arrival_photo_by_name = serializers.SerializerMethodField()
    manual_verified_by_name = serializers.SerializerMethodField()
    source_request_no = serializers.CharField(source='source_request.request_no', read_only=True, default='')

    def get_dispatch_photo_by_name(self, obj):
        u = obj.dispatch_photo_by
        return u.user.get_full_name() if u and u.user else ''

    def get_arrival_photo_by_name(self, obj):
        u = obj.arrival_photo_by
        return u.user.get_full_name() if u and u.user else ''

    def get_manual_verified_by_name(self, obj):
        u = obj.manual_verified_by
        return u.user.get_full_name() if u and u.user else ''

    class Meta:
        model = StockTransferDC
        fields = [
            'id', 'transfer_no', 'transfer_date', 'created_date',
            'company', 'company_name',
            'from_warehouse', 'from_warehouse_name', 'from_godown', 'from_godown_name',
            'to_warehouse', 'to_warehouse_name', 'to_godown', 'to_godown_name',
            'dispatch_date', 'transporter', 'transporter_name', 'freight_terms',
            'loading_wages', 'freight_amount', 'vehicle_no', 'remarks',
            'status', 'status_display', 'total_qty', 'lines', 'created_at', 'updated_at',
            'source_request', 'source_request_no',
            'dispatch_photo', 'dispatch_photo_at', 'dispatch_photo_by', 'dispatch_photo_by_name',
            'arrival_photo', 'arrival_photo_at', 'arrival_photo_by', 'arrival_photo_by_name',
            'ai_match_status', 'ai_match_score', 'ai_match_details', 'ai_matched_at',
            'manual_verify_status', 'manual_verified_by', 'manual_verified_by_name',
            'manual_verified_at', 'manual_verify_remarks',
        ]
        read_only_fields = [
            'id', 'transfer_no', 'created_date', 'created_at', 'updated_at',
            'source_request', 'source_request_no',
            'dispatch_photo', 'dispatch_photo_at', 'dispatch_photo_by', 'dispatch_photo_by_name',
            'arrival_photo', 'arrival_photo_at', 'arrival_photo_by', 'arrival_photo_by_name',
            'ai_match_status', 'ai_match_score', 'ai_match_details', 'ai_matched_at',
            'manual_verify_status', 'manual_verified_by', 'manual_verified_by_name',
            'manual_verified_at', 'manual_verify_remarks',
        ]
        extra_kwargs = {
            'transfer_date': {'required': False, 'allow_null': True},
            'dispatch_date': {'required': False},
            'transporter': {'required': False, 'allow_null': True},
            'freight_terms': {'required': False, 'allow_blank': True},
            'loading_wages': {'required': False},
            'company': {'required': False, 'allow_null': True},
            'from_godown': {'required': False, 'allow_null': True},
            'to_godown': {'required': False, 'allow_null': True},
            'freight_amount': {'required': False},
            'vehicle_no': {'required': False, 'allow_blank': True},
            'remarks': {'required': False, 'allow_blank': True},
            'status': {'required': False, 'allow_blank': True},
        }

    def validate(self, data):
        from_wh = data.get('from_warehouse') or getattr(self.instance, 'from_warehouse', None)
        to_wh = data.get('to_warehouse') or getattr(self.instance, 'to_warehouse', None)
        if from_wh and to_wh and from_wh == to_wh:
            raise serializers.ValidationError({
                'to_warehouse': 'From Warehouse and To Warehouse cannot be the same. Use Shifting for godown-to-godown movement within one warehouse.'
            })
        return data

    def create(self, validated_data):
        lines_data = validated_data.pop('lines', [])
        with transaction.atomic():
            transfer = StockTransferDC.objects.create(**validated_data)
            for line_data in lines_data:
                line_data.pop('id', None)
                TransferLine.objects.create(transfer=transfer, **line_data)
        return transfer

    def update(self, instance, validated_data):
        lines_data = validated_data.pop('lines', None)
        with transaction.atomic():
            for attr, value in validated_data.items():
                setattr(instance, attr, value)
            instance.save()
            if lines_data is not None:
                existing = {l.id: l for l in instance.lines.all()}
                seen = set()
                for line_data in lines_data:
                    line_id = line_data.pop('id', None)
                    if line_id and line_id in existing:
                        line = existing[line_id]
                        for attr, value in line_data.items():
                            setattr(line, attr, value)
                        line.save()
                        seen.add(line_id)
                    else:
                        new_line = TransferLine.objects.create(transfer=instance, **line_data)
                        seen.add(new_line.id)
                for old_id, old_line in existing.items():
                    if old_id not in seen:
                        old_line.delete()
        return instance


# ───────────────────────── Shifting ─────────────────────────

class ShiftingProductSerializer(serializers.ModelSerializer):
    id = serializers.UUIDField(required=False, allow_null=True)
    product_sku = serializers.CharField(source='product.sku_code', read_only=True, default='')
    product_name = serializers.CharField(source='product.product_name', read_only=True, default='')

    class Meta:
        model = ShiftingProduct
        fields = ['id', 'product', 'product_sku', 'product_name', 'batch', 'quantity', 'uom']
        extra_kwargs = {
            'batch': {'required': False, 'allow_blank': True},
            'uom': {'required': False, 'allow_blank': True},
        }


class WarehouseShiftingSerializer(serializers.ModelSerializer):
    products = ShiftingProductSerializer(many=True, required=False)
    warehouse_name = serializers.CharField(source='warehouse.name', read_only=True, default='')
    from_godown_name = serializers.CharField(source='from_godown.godown_name', read_only=True, default='')
    to_godown_name = serializers.CharField(source='to_godown.godown_name', read_only=True, default='')
    reason_display = serializers.CharField(source='get_reason_code_display', read_only=True)
    status_display = serializers.CharField(source='get_status_display', read_only=True)
    total_qty = serializers.SerializerMethodField()

    def get_total_qty(self, obj):
        return float(sum((p.quantity or 0) for p in obj.products.all()))

    dispatch_photo_by_name = serializers.SerializerMethodField()
    arrival_photo_by_name = serializers.SerializerMethodField()
    manual_verified_by_name = serializers.SerializerMethodField()
    source_request_no = serializers.CharField(source='source_request.request_no', read_only=True, default='')

    def get_dispatch_photo_by_name(self, obj):
        u = obj.dispatch_photo_by
        return u.user.get_full_name() if u and u.user else ''

    def get_arrival_photo_by_name(self, obj):
        u = obj.arrival_photo_by
        return u.user.get_full_name() if u and u.user else ''

    def get_manual_verified_by_name(self, obj):
        u = obj.manual_verified_by
        return u.user.get_full_name() if u and u.user else ''

    class Meta:
        model = WarehouseShifting
        fields = [
            'id', 'shifting_no', 'warehouse', 'warehouse_name', 'request_date',
            'from_godown', 'from_godown_name', 'to_godown', 'to_godown_name',
            'reason_code', 'reason_display', 'other_reason', 'status', 'status_display',
            'in_transit_flag', 'total_qty', 'products', 'created_at', 'updated_at',
            'source_request', 'source_request_no',
            'dispatch_photo', 'dispatch_photo_at', 'dispatch_photo_by', 'dispatch_photo_by_name',
            'arrival_photo', 'arrival_photo_at', 'arrival_photo_by', 'arrival_photo_by_name',
            'ai_match_status', 'ai_match_score', 'ai_match_details', 'ai_matched_at',
            'manual_verify_status', 'manual_verified_by', 'manual_verified_by_name',
            'manual_verified_at', 'manual_verify_remarks',
        ]
        read_only_fields = [
            'id', 'shifting_no', 'request_date', 'created_at', 'updated_at',
            'source_request', 'source_request_no',
            'dispatch_photo', 'dispatch_photo_at', 'dispatch_photo_by', 'dispatch_photo_by_name',
            'arrival_photo', 'arrival_photo_at', 'arrival_photo_by', 'arrival_photo_by_name',
            'ai_match_status', 'ai_match_score', 'ai_match_details', 'ai_matched_at',
            'manual_verify_status', 'manual_verified_by', 'manual_verified_by_name',
            'manual_verified_at', 'manual_verify_remarks',
        ]
        extra_kwargs = {
            'other_reason': {'required': False, 'allow_blank': True},
            'status': {'required': False, 'allow_blank': True},
        }

    def validate(self, data):
        from_g = data.get('from_godown') or getattr(self.instance, 'from_godown', None)
        to_g = data.get('to_godown') or getattr(self.instance, 'to_godown', None)
        if from_g and to_g and from_g == to_g:
            raise serializers.ValidationError({'to_godown': 'From Godown and To Godown cannot be the same.'})
        return data

    def create(self, validated_data):
        products_data = validated_data.pop('products', [])
        with transaction.atomic():
            shifting = WarehouseShifting.objects.create(**validated_data)
            for p in products_data:
                p.pop('id', None)
                ShiftingProduct.objects.create(shifting=shifting, **p)
        return shifting

    def update(self, instance, validated_data):
        products_data = validated_data.pop('products', None)
        with transaction.atomic():
            for attr, value in validated_data.items():
                setattr(instance, attr, value)
            instance.save()
            if products_data is not None:
                existing = {p.id: p for p in instance.products.all()}
                seen = set()
                for p in products_data:
                    pid = p.pop('id', None)
                    if pid and pid in existing:
                        row = existing[pid]
                        for attr, value in p.items():
                            setattr(row, attr, value)
                        row.save()
                        seen.add(pid)
                    else:
                        new_row = ShiftingProduct.objects.create(shifting=instance, **p)
                        seen.add(new_row.id)
                for old_id, old_row in existing.items():
                    if old_id not in seen:
                        old_row.delete()
        return instance


# ─────────────────────── Movement Requests ───────────────────────

class StockMovementRequestLineSerializer(serializers.ModelSerializer):
    id = serializers.UUIDField(required=False, allow_null=True)
    product_sku = serializers.CharField(source='product.sku_code', read_only=True, default='')
    product_name = serializers.CharField(source='product.product_name', read_only=True, default='')

    class Meta:
        model = StockMovementRequestLine
        fields = ['id', 'product', 'product_name', 'product_sku', 'category', 'batch', 'quantity', 'uom']
        extra_kwargs = {
            'category': {'required': False, 'allow_blank': True},
            'batch': {'required': False, 'allow_blank': True},
            'uom': {'required': False, 'allow_blank': True},
        }


class StockMovementRequestSerializer(ClientIdMixin, serializers.ModelSerializer):
    # ClientIdMixin: a request raised offline arrives with its own UUID `id`.
    products = StockMovementRequestLineSerializer(many=True, required=False)
    company_name = serializers.CharField(source='company.legal_name', read_only=True, default='')
    from_warehouse_name = serializers.CharField(source='from_warehouse.name', read_only=True, default='')
    to_warehouse_name = serializers.CharField(source='to_warehouse.name', read_only=True, default='')
    from_godown_name = serializers.CharField(source='from_godown.godown_name', read_only=True, default='')
    to_godown_name = serializers.CharField(source='to_godown.godown_name', read_only=True, default='')
    transporter_name = serializers.CharField(source='transporter.name', read_only=True, default='')
    movement_type_display = serializers.CharField(source='get_movement_type_display', read_only=True)
    status_display = serializers.CharField(source='get_status_display', read_only=True)
    reason_display = serializers.CharField(source='get_reason_code_display', read_only=True)
    total_qty = serializers.SerializerMethodField()

    def get_total_qty(self, obj):
        return float(sum((p.quantity or 0) for p in obj.products.all()))

    class Meta:
        model = StockMovementRequest
        fields = [
            'id', 'request_no', 'movement_type', 'movement_type_display',
            'company', 'company_name',
            'from_warehouse', 'from_warehouse_name', 'from_godown', 'from_godown_name',
            'to_warehouse', 'to_warehouse_name', 'to_godown', 'to_godown_name',
            'reason_code', 'reason_display', 'other_reason', 'work_order_ref',
            'lorry_type', 'coolie_wage', 'lorry_rent', 'transporter', 'transporter_name',
            'vehicle_no', 'status', 'status_display', 'request_date',
            'raised_by', 'approved_by', 'approved_at',
            'converted_transfer', 'converted_shifting', 'remarks', 'audio_note',
            'total_qty', 'products', 'created_at', 'updated_at',
        ]
        read_only_fields = [
            'id', 'request_no', 'status', 'request_date', 'raised_by',
            'approved_by', 'approved_at', 'converted_transfer', 'converted_shifting',
            'audio_note', 'created_at', 'updated_at',
        ]
        extra_kwargs = {
            'company': {'required': False, 'allow_null': True},
            'reason_code': {'required': False, 'allow_blank': True},
            'other_reason': {'required': False, 'allow_blank': True},
            'work_order_ref': {'required': False, 'allow_blank': True},
            'transporter': {'required': False, 'allow_null': True},
            'vehicle_no': {'required': False, 'allow_blank': True},
            'remarks': {'required': False, 'allow_blank': True},
        }

    def create(self, validated_data):
        products_data = validated_data.pop('products', [])
        request = self.context.get('request')
        raised_by = None
        if request is not None:
            raised_by = getattr(request.user, 'stakeholder_profile', None) \
                or getattr(request.user, 'stakeholderuser', None)
        with transaction.atomic():
            smr = StockMovementRequest.objects.create(raised_by=raised_by, **validated_data)
            for p in products_data:
                p.pop('id', None)
                StockMovementRequestLine.objects.create(request=smr, **p)
        return smr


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
