"""Inventory models.

Stock-movement layer (Movement Requests → Transfers / Shifting) ported from
production (ERP-APPLICATION). These are REFERENCE / REQUEST documents: raising
or approving one records the intent — this build does not post stock-ledger
rows (InventoryLedger is a stub here), matching the Purchase-only data model.
"""
from decimal import Decimal
from django.db import models
from django.core.validators import MinValueValidator
from django.utils.translation import gettext_lazy as _

from common.models import BaseModel


def _next_doc_no(model_cls, field_name, prefix):
    """Self-contained per-year sequential document number, e.g. ST-DC-2026-00001.

    Each inventory doc has its own number field (transfer_no / shifting_no /
    request_no), so this is used instead of common.utils.generate_document_number
    (which assumes a `document_number` column).
    """
    from datetime import datetime as _dt
    from django.db.models import Max
    year = _dt.now().year
    full_prefix = f'{prefix}-{year}-'
    last = (
        model_cls.objects
        .filter(**{f'{field_name}__startswith': full_prefix})
        .aggregate(maxid=Max(field_name))['maxid']
    )
    try:
        counter = int(last.split('-')[-1]) + 1 if last else 1
    except (ValueError, IndexError):
        counter = 1
    return f'{full_prefix}{counter:05d}'


class StockTransferDC(BaseModel):
    """Stock Transfer Delivery Challan — stock moving warehouse → warehouse."""

    STATUS_CHOICES = (
        ('DRAFT', _('Draft')),
        ('APPROVED', _('Approved')),
        ('SENT', _('Sent')),
        ('RECEIVED', _('Received')),
        ('CLOSED', _('Closed')),
        ('COMPLETED', _('Completed')),
        ('CANCELLED', _('Cancelled')),
    )
    VERIFY_STATUS_CHOICES = (
        ('PENDING', _('Pending')),
        ('APPROVED', _('Approved')),
        ('REJECTED', _('Rejected')),
    )
    AI_MATCH_STATUS_CHOICES = (
        ('PENDING', _('Pending')),
        ('MATCHED', _('Matched')),
        ('MISMATCHED', _('Mismatched')),
    )

    transfer_no = models.CharField(max_length=50, unique=True, db_index=True, editable=False)
    transfer_date = models.DateField(null=True, blank=True, db_index=True,
                                     help_text='Business date for this transfer (defaults to today)')
    created_date = models.DateTimeField(auto_now_add=True, db_index=True)
    company = models.ForeignKey('core.Company', on_delete=models.PROTECT, related_name='stock_transfers',
                                null=True, blank=True)
    from_warehouse = models.ForeignKey('core.Warehouse', on_delete=models.PROTECT, related_name='outbound_transfers')
    from_godown = models.ForeignKey('core.Godown', on_delete=models.SET_NULL, null=True, blank=True,
                                    related_name='outbound_transfers')
    to_warehouse = models.ForeignKey('core.Warehouse', on_delete=models.PROTECT, related_name='inbound_transfers')
    to_godown = models.ForeignKey('core.Godown', on_delete=models.SET_NULL, null=True, blank=True,
                                  related_name='inbound_transfers')
    dispatch_date = models.DateField(null=True, blank=True, db_index=True)
    transporter = models.ForeignKey('master.Transporter', on_delete=models.SET_NULL, null=True, blank=True,
                                    related_name='stock_transfers')
    freight_terms = models.CharField(max_length=50, blank=True)
    loading_wages = models.DecimalField(max_digits=15, decimal_places=2, default=0,
                                        validators=[MinValueValidator(Decimal('0'))])
    freight_amount = models.DecimalField(max_digits=15, decimal_places=2, default=0,
                                         validators=[MinValueValidator(Decimal('0'))])
    vehicle_no = models.CharField(max_length=50, blank=True, default='')
    remarks = models.TextField(blank=True, default='')
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='DRAFT', db_index=True)
    source_request = models.ForeignKey('inventory.StockMovementRequest', on_delete=models.SET_NULL,
                                       null=True, blank=True, related_name='created_transfers')
    dispatch_photo = models.ImageField(upload_to='transfer_photos/%Y/%m/', null=True, blank=True)
    dispatch_photo_at = models.DateTimeField(null=True, blank=True)
    dispatch_photo_by = models.ForeignKey('core.StakeholderUser', on_delete=models.SET_NULL,
                                          null=True, blank=True, related_name='+')
    arrival_photo = models.ImageField(upload_to='transfer_photos/%Y/%m/', null=True, blank=True)
    arrival_photo_at = models.DateTimeField(null=True, blank=True)
    arrival_photo_by = models.ForeignKey('core.StakeholderUser', on_delete=models.SET_NULL,
                                         null=True, blank=True, related_name='+')
    ai_match_status = models.CharField(max_length=20, choices=AI_MATCH_STATUS_CHOICES, default='PENDING')
    ai_match_score = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    ai_match_details = models.JSONField(null=True, blank=True)
    ai_matched_at = models.DateTimeField(null=True, blank=True)
    manual_verify_status = models.CharField(max_length=20, choices=VERIFY_STATUS_CHOICES, default='PENDING')
    manual_verified_by = models.ForeignKey('core.StakeholderUser', on_delete=models.SET_NULL,
                                           null=True, blank=True, related_name='+')
    manual_verified_at = models.DateTimeField(null=True, blank=True)
    manual_verify_remarks = models.TextField(blank=True, default='')

    class Meta:
        app_label = 'inventory'
        db_table = 'stock_transfer_dc'
        ordering = ['-created_date']
        indexes = [
            models.Index(fields=['from_warehouse', 'to_warehouse']),
            models.Index(fields=['status', '-created_date']),
        ]

    def save(self, *args, **kwargs):
        if not self.transfer_no:
            self.transfer_no = _next_doc_no(StockTransferDC, 'transfer_no', 'ST-DC')
        super().save(*args, **kwargs)

    def __str__(self):
        return self.transfer_no


class TransferLine(BaseModel):
    """Line items for a Stock Transfer."""

    transfer = models.ForeignKey(StockTransferDC, on_delete=models.CASCADE, related_name='lines')
    product = models.ForeignKey('master.Product', on_delete=models.PROTECT)
    batch = models.CharField(max_length=100, blank=True, default='')
    quantity = models.DecimalField(max_digits=18, decimal_places=6, validators=[MinValueValidator(Decimal('0'))])
    uom = models.CharField(max_length=50, blank=True, default='')
    source_godown = models.ForeignKey('core.Godown', on_delete=models.PROTECT, null=True, blank=True,
                                      related_name='transfer_lines_from')
    destination_godown = models.ForeignKey('core.Godown', on_delete=models.PROTECT, null=True, blank=True,
                                           related_name='transfer_lines_to')

    class Meta:
        app_label = 'inventory'
        db_table = 'transfer_line'
        ordering = ['transfer', 'product']

    def __str__(self):
        return f"{self.transfer.transfer_no} - {self.product}"


class WarehouseShifting(BaseModel):
    """Warehouse shifting — stock moving godown → godown inside one warehouse."""

    REASON_CHOICES = (
        ('DAMAGE', _('Damage')),
        ('SPACE_OPTIMISATION', _('Space Optimisation')),
        ('AUDIT', _('Audit')),
        ('PRODUCTION', _('Production')),
        ('OTHER', _('Other')),
    )
    APPROVAL_STATUS_CHOICES = (
        ('DRAFT', _('Draft')),
        ('PENDING_APPROVAL', _('Pending Approval')),
        ('APPROVED', _('Approved')),
        ('SENT', _('Sent')),
        ('RECEIVED', _('Received')),
        ('CLOSED', _('Closed')),
        ('COMPLETED', _('Completed')),
    )
    VERIFY_STATUS_CHOICES = (
        ('PENDING', _('Pending')),
        ('APPROVED', _('Approved')),
        ('REJECTED', _('Rejected')),
    )
    AI_MATCH_STATUS_CHOICES = (
        ('PENDING', _('Pending')),
        ('MATCHED', _('Matched')),
        ('MISMATCHED', _('Mismatched')),
    )

    shifting_no = models.CharField(max_length=50, unique=True, db_index=True, editable=False)
    warehouse = models.ForeignKey('core.Warehouse', on_delete=models.PROTECT, related_name='shiftings')
    request_date = models.DateField(auto_now_add=True, db_index=True)
    from_godown = models.ForeignKey('core.Godown', on_delete=models.PROTECT, related_name='shiftings_from')
    to_godown = models.ForeignKey('core.Godown', on_delete=models.PROTECT, related_name='shiftings_to')
    reason_code = models.CharField(max_length=30, choices=REASON_CHOICES)
    other_reason = models.TextField(blank=True, default='')
    status = models.CharField(max_length=30, choices=APPROVAL_STATUS_CHOICES, default='DRAFT', db_index=True)
    in_transit_flag = models.BooleanField(default=False)
    source_request = models.ForeignKey('inventory.StockMovementRequest', on_delete=models.SET_NULL,
                                       null=True, blank=True, related_name='created_shiftings')
    dispatch_photo = models.ImageField(upload_to='shifting_photos/%Y/%m/', null=True, blank=True)
    dispatch_photo_at = models.DateTimeField(null=True, blank=True)
    dispatch_photo_by = models.ForeignKey('core.StakeholderUser', on_delete=models.SET_NULL,
                                          null=True, blank=True, related_name='+')
    arrival_photo = models.ImageField(upload_to='shifting_photos/%Y/%m/', null=True, blank=True)
    arrival_photo_at = models.DateTimeField(null=True, blank=True)
    arrival_photo_by = models.ForeignKey('core.StakeholderUser', on_delete=models.SET_NULL,
                                         null=True, blank=True, related_name='+')
    ai_match_status = models.CharField(max_length=20, choices=AI_MATCH_STATUS_CHOICES, default='PENDING')
    ai_match_score = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    ai_match_details = models.JSONField(null=True, blank=True)
    ai_matched_at = models.DateTimeField(null=True, blank=True)
    manual_verify_status = models.CharField(max_length=20, choices=VERIFY_STATUS_CHOICES, default='PENDING')
    manual_verified_by = models.ForeignKey('core.StakeholderUser', on_delete=models.SET_NULL,
                                           null=True, blank=True, related_name='+')
    manual_verified_at = models.DateTimeField(null=True, blank=True)
    manual_verify_remarks = models.TextField(blank=True, default='')

    class Meta:
        app_label = 'inventory'
        db_table = 'warehouse_shifting'
        ordering = ['-request_date']
        indexes = [
            models.Index(fields=['warehouse', 'status']),
            models.Index(fields=['-request_date']),
        ]

    def save(self, *args, **kwargs):
        if not self.shifting_no:
            self.shifting_no = _next_doc_no(WarehouseShifting, 'shifting_no', 'WH-SHIFT')
        super().save(*args, **kwargs)

    def __str__(self):
        return self.shifting_no


class ShiftingProduct(BaseModel):
    """Products included in a warehouse shifting."""

    shifting = models.ForeignKey(WarehouseShifting, on_delete=models.CASCADE, related_name='products')
    product = models.ForeignKey('master.Product', on_delete=models.PROTECT)
    batch = models.CharField(max_length=100, blank=True, default='')
    quantity = models.DecimalField(max_digits=18, decimal_places=6, validators=[MinValueValidator(Decimal('0'))])
    uom = models.CharField(max_length=50, blank=True, default='')

    class Meta:
        app_label = 'inventory'
        db_table = 'shifting_product'

    def __str__(self):
        return f"{self.shifting.shifting_no} - {self.product}"


class ShiftingFreightWageDraft(BaseModel):
    """Freight and wage expenses attached to a warehouse shifting."""

    shifting = models.ForeignKey(WarehouseShifting, on_delete=models.CASCADE, related_name='freight_wages')
    expense_type = models.CharField(max_length=100, blank=True, default='')
    vendor = models.ForeignKey('master.Vendor', on_delete=models.SET_NULL, null=True, blank=True)
    amount = models.DecimalField(max_digits=15, decimal_places=2, validators=[MinValueValidator(Decimal('0'))])
    payable_by = models.CharField(max_length=100, blank=True, default='')
    approval_status = models.CharField(max_length=50, default='DRAFT')

    class Meta:
        app_label = 'inventory'
        db_table = 'shifting_freight_wage_draft'

    def __str__(self):
        return f"{self.shifting.shifting_no} - {self.expense_type}"


class StockMovementRequest(BaseModel):
    """A request to move stock (Shifting or Transfer), raised and then approved,
    then converted into the resulting Transfer / Shifting. Stock does NOT move
    here — this is the request + approval layer that precedes it.
    """

    MOVEMENT_TYPE_CHOICES = (
        ('SHIFTING', _('Shifting')),
        ('TRANSFER', _('Transfer')),
    )
    STATUS_CHOICES = (
        ('DRAFT', _('Draft')),
        ('PENDING_APPROVAL', _('Pending Approval')),
        ('APPROVED', _('Approved')),
        ('CONVERTED', _('Converted')),
        ('REJECTED', _('Rejected')),
    )
    REASON_CHOICES = (
        ('PARTY_SAMPLE', _('Party Sample')),
        ('LAB_USE', _('Lab Use')),
        ('EXTRA_BAG', _('Extra Bag')),
        ('OTHER', _('Others')),
    )
    LORRY_TYPE_CHOICES = (
        ('COMPANY', _('Company Lorry')),
        ('TRANSPORTER', _('Transporter Lorry')),
    )

    request_no = models.CharField(max_length=50, unique=True, db_index=True, editable=False)
    movement_type = models.CharField(max_length=20, choices=MOVEMENT_TYPE_CHOICES, default='TRANSFER', db_index=True)
    company = models.ForeignKey('core.Company', on_delete=models.PROTECT, null=True, blank=True,
                                related_name='stock_movement_requests')
    from_warehouse = models.ForeignKey('core.Warehouse', on_delete=models.PROTECT, related_name='movement_requests_from')
    from_godown = models.ForeignKey('core.Godown', on_delete=models.PROTECT, related_name='movement_requests_from')
    to_warehouse = models.ForeignKey('core.Warehouse', on_delete=models.PROTECT, related_name='movement_requests_to')
    to_godown = models.ForeignKey('core.Godown', on_delete=models.PROTECT, related_name='movement_requests_to')
    reason_code = models.CharField(max_length=30, choices=REASON_CHOICES, blank=True, default='')
    other_reason = models.TextField(blank=True, default='')
    work_order_ref = models.CharField(max_length=100, blank=True, default='')
    lorry_type = models.CharField(max_length=20, choices=LORRY_TYPE_CHOICES, default='COMPANY')
    coolie_wage = models.DecimalField(max_digits=15, decimal_places=2, default=Decimal('0'),
                                      validators=[MinValueValidator(Decimal('0'))])
    lorry_rent = models.DecimalField(max_digits=15, decimal_places=2, default=Decimal('0'),
                                     validators=[MinValueValidator(Decimal('0'))])
    transporter = models.ForeignKey('master.Transporter', on_delete=models.SET_NULL, null=True, blank=True,
                                    related_name='movement_requests')
    vehicle_no = models.CharField(max_length=50, blank=True, default='')
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='PENDING_APPROVAL', db_index=True)
    request_date = models.DateField(auto_now_add=True, db_index=True)
    raised_by = models.ForeignKey('core.StakeholderUser', on_delete=models.SET_NULL, null=True, blank=True,
                                  related_name='raised_movement_requests')
    approved_by = models.ForeignKey('core.StakeholderUser', on_delete=models.SET_NULL, null=True, blank=True,
                                    related_name='approved_movement_requests')
    approved_at = models.DateTimeField(null=True, blank=True)
    converted_transfer = models.ForeignKey('inventory.StockTransferDC', on_delete=models.SET_NULL, null=True,
                                           blank=True, related_name='+')
    converted_shifting = models.ForeignKey('inventory.WarehouseShifting', on_delete=models.SET_NULL, null=True,
                                           blank=True, related_name='+')
    remarks = models.TextField(blank=True, default='')
    audio_note = models.FileField(upload_to='stock_movement_audio/', null=True, blank=True)

    class Meta:
        app_label = 'inventory'
        db_table = 'stock_movement_request'
        ordering = ['-request_date', '-created_at']
        indexes = [
            models.Index(fields=['movement_type', 'status']),
            models.Index(fields=['status', '-request_date']),
        ]

    def save(self, *args, **kwargs):
        if not self.request_no:
            self.request_no = _next_doc_no(StockMovementRequest, 'request_no', 'SMR')
        super().save(*args, **kwargs)

    def __str__(self):
        return self.request_no


class StockMovementRequestLine(BaseModel):
    """One product line on a Stock Movement Request."""

    request = models.ForeignKey(StockMovementRequest, on_delete=models.CASCADE, related_name='products')
    product = models.ForeignKey('master.Product', on_delete=models.PROTECT, related_name='+')
    category = models.CharField(max_length=30, blank=True, default='')
    batch = models.CharField(max_length=100, blank=True, default='')
    quantity = models.DecimalField(max_digits=18, decimal_places=6, validators=[MinValueValidator(Decimal('0'))])
    uom = models.CharField(max_length=50, blank=True, default='')

    class Meta:
        app_label = 'inventory'
        db_table = 'stock_movement_request_line'
        ordering = ['request', 'product']

    def __str__(self):
        return f"{self.request.request_no} - {self.product}"


class OpeningStock(BaseModel):
    """Opening on-hand quantity for a product as of a date — the starting point
    the Stock page adds received quantities onto. One row per (product,
    warehouse, as_of_date); the latest as_of_date on/before the viewed period
    is the opening used."""
    product = models.ForeignKey('master.Product', on_delete=models.CASCADE, related_name='opening_stocks')
    warehouse = models.ForeignKey('core.Warehouse', on_delete=models.SET_NULL, null=True, blank=True)
    as_of_date = models.DateField(db_index=True)
    quantity = models.DecimalField(max_digits=15, decimal_places=3, default=0)
    uom = models.CharField(max_length=10, blank=True, default='')

    class Meta:
        app_label = 'inventory'
        ordering = ['-as_of_date']
        indexes = [models.Index(fields=['product', 'as_of_date'])]

    def __str__(self):
        return f'{self.product_id} opening {self.quantity} @ {self.as_of_date}'


class StockIssue(BaseModel):
    """A stock movement entered by hand on the Stock page (or the factory screen):
    material USED in production, RETURNED to store, DAMAGED or SCRAPPED.
    Return adds to stock; the other three take it out. One row per event
    (date + qty + type + optional production reference / note).
    The stock engine (purchase.stock_engine) counts only rows dated AFTER the
    opening stock date of that product at that warehouse."""
    USAGE, RETURN, DAMAGE, SCRAP = 'USAGE', 'RETURN', 'DAMAGE', 'SCRAP'
    MOVEMENT_TYPE_CHOICES = (
        (USAGE, _('Used')),
        (RETURN, _('Returned to store')),
        (DAMAGE, _('Damage')),
        (SCRAP, _('Scrap')),
    )
    INWARD_TYPES = (RETURN,)
    OUTWARD_TYPES = (USAGE, DAMAGE, SCRAP)

    product = models.ForeignKey('master.Product', on_delete=models.CASCADE, related_name='stock_issues')
    warehouse = models.ForeignKey('core.Warehouse', on_delete=models.SET_NULL, null=True, blank=True)
    issue_date = models.DateField(db_index=True)
    movement_type = models.CharField(max_length=10, choices=MOVEMENT_TYPE_CHOICES, default=USAGE, db_index=True)
    quantity = models.DecimalField(max_digits=15, decimal_places=3, default=0)
    uom = models.CharField(max_length=10, blank=True, default='')
    reference = models.CharField(max_length=100, blank=True, default='',
                                 help_text='Production batch / work order the material went to or came back from.')
    note = models.CharField(max_length=255, blank=True, default='')

    class Meta:
        app_label = 'inventory'
        ordering = ['-issue_date']
        indexes = [models.Index(fields=['product', 'issue_date'])]

    def __str__(self):
        return f'{self.product_id} issued {self.quantity} @ {self.issue_date}'


class InventoryLedger(BaseModel):
    """Stock ledger — every stock-in or stock-out is one row. On-hand at any
    point = Opening + Σ quantity_in − Σ quantity_out (filtered by warehouse /
    godown / product / date)."""

    TRANSACTION_TYPES = (
        ('TRANSFER_OUT', _('Transfer Out')),
        ('TRANSFER_IN', _('Transfer In')),
        ('SHIFTING_OUT', _('Shifting Out')),
        ('SHIFTING_IN', _('Shifting In')),
    )

    product = models.ForeignKey('master.Product', on_delete=models.CASCADE, null=True, blank=True,
                                related_name='ledger_entries')
    warehouse = models.ForeignKey('core.Warehouse', on_delete=models.SET_NULL, null=True, blank=True)
    godown = models.ForeignKey('core.Godown', on_delete=models.SET_NULL, null=True, blank=True)
    quantity_in = models.DecimalField(max_digits=15, decimal_places=3, default=0)
    quantity_out = models.DecimalField(max_digits=15, decimal_places=3, default=0)
    transaction_type = models.CharField(max_length=30, choices=TRANSACTION_TYPES, blank=True, default='')
    reference_no = models.CharField(max_length=50, blank=True, default='', db_index=True)
    transaction_date = models.DateField(null=True, blank=True, db_index=True)
    batch = models.CharField(max_length=100, blank=True, default='')
    uom = models.CharField(max_length=50, blank=True, default='')

    class Meta:
        app_label = 'inventory'
        indexes = [
            models.Index(fields=['product', 'warehouse', 'transaction_date']),
            models.Index(fields=['reference_no']),
        ]

    def __str__(self):
        return f'{self.transaction_type} {self.reference_no} — {self.product_id}'


class StockDeclaration(BaseModel):
    """Factory coordinator declares opening stock for a product.
    On admin approval, creates the Product (if new) and an OpeningStock entry."""

    APPROVAL_STATUS_CHOICES = (
        ('PENDING', 'Pending Approval'),
        ('APPROVED', 'Approved'),
        ('REJECTED', 'Rejected'),
    )

    product = models.ForeignKey(
        'master.Product', on_delete=models.SET_NULL,
        null=True, blank=True, related_name='stock_declarations',
    )
    is_new_product = models.BooleanField(default=False)
    product_name = models.CharField(max_length=255)
    specification = models.TextField(blank=True, default='')
    quantity = models.DecimalField(max_digits=15, decimal_places=3, default=0)
    uom = models.CharField(max_length=10, default='KG')
    warehouse = models.ForeignKey(
        'core.Warehouse', on_delete=models.SET_NULL,
        null=True, blank=True, related_name='stock_declarations',
    )
    godown = models.ForeignKey(
        'core.Godown', on_delete=models.SET_NULL,
        null=True, blank=True, related_name='stock_declarations',
    )
    approval_status = models.CharField(
        max_length=20, choices=APPROVAL_STATUS_CHOICES,
        default='PENDING', db_index=True,
    )
    approved_by = models.ForeignKey(
        'auth.User', on_delete=models.SET_NULL,
        null=True, blank=True, related_name='approved_stock_declarations',
    )
    approved_at = models.DateTimeField(null=True, blank=True)
    admin_remarks = models.TextField(blank=True, default='')

    class Meta:
        app_label = 'inventory'
        ordering = ['-created_at']

    def __str__(self):
        return f'{self.product_name} — {self.quantity} {self.uom} ({self.approval_status})'
