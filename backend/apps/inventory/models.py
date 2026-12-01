"""Minimal inventory stubs — purchase freight-advice rows FK to these
(SET_NULL/nullable) to tag a stock-transfer/shifting source. No stock
tracking logic in this Purchase-only build.
"""
from django.db import models

from common.models import BaseModel


class StockTransferDC(BaseModel):
    """Branch Transfer — warehouse-to-warehouse goods transfer (branch / sister
    entity). Goods move from `from_warehouse` to `to_warehouse`; on DISPATCH a
    Local Freight movement is created (In Transit), matched on freight ref +
    lorry; the destination confirms receipt -> RECEIVED.

    Keeps the original stub fields (`dc_no`, `transfer_date`) + FK name so the
    existing freight `stock_transfer_source` relation stays intact; `warehouse`
    is a compatibility alias used by freight code (= to_warehouse).
    """
    STATUS_CHOICES = (
        ('DRAFT', 'Draft'),
        ('IN_TRANSIT', 'In Transit'),
        ('RECEIVED', 'Received'),
        ('CANCELLED', 'Cancelled'),
    )

    transfer_no = models.CharField(max_length=50, blank=True, default='', db_index=True)
    dc_no = models.CharField(max_length=50, blank=True, default='')  # legacy / external DC no
    transfer_date = models.DateField(null=True, blank=True)
    company = models.ForeignKey('core.Company', on_delete=models.CASCADE,
                                null=True, blank=True, related_name='branch_transfers')
    from_warehouse = models.ForeignKey('core.Warehouse', on_delete=models.SET_NULL,
                                       null=True, blank=True, related_name='branch_transfers_out')
    to_warehouse = models.ForeignKey('core.Warehouse', on_delete=models.SET_NULL,
                                     null=True, blank=True, related_name='branch_transfers_in')
    # Freight movement match key — the user-entered freight ref + lorry link this
    # transfer's dispatch to its arrival receipt.
    freight_ref = models.CharField(max_length=100, blank=True, default='')
    lorry_no = models.CharField(max_length=50, blank=True, default='')
    transporter = models.ForeignKey('master.Transporter', on_delete=models.SET_NULL,
                                    null=True, blank=True, related_name='branch_transfers')
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='DRAFT', db_index=True)
    dispatched_at = models.DateTimeField(null=True, blank=True)
    received_at = models.DateTimeField(null=True, blank=True)
    received_by = models.CharField(max_length=120, blank=True, default='')
    # The Local Freight movement created when this transfer is dispatched.
    local_freight = models.ForeignKey('purchase.LocalFreight', on_delete=models.SET_NULL,
                                      null=True, blank=True, related_name='branch_transfers')
    remarks = models.TextField(blank=True, default='')

    class Meta:
        app_label = 'inventory'
        ordering = ['-created_at']

    def __str__(self):
        return self.transfer_no or self.dc_no or f'BT-{self.pk}'

    # Compatibility: freight code reads `.warehouse` off the source to decide the
    # destination — map it to to_warehouse.
    @property
    def warehouse(self):
        return self.to_warehouse

    @property
    def total_value(self):
        from decimal import Decimal
        return sum((l.line_value for l in self.lines.all()), Decimal('0'))

    def save(self, *args, **kwargs):
        if not self.transfer_no:
            from datetime import date as _date
            yr = (self.transfer_date or _date.today()).year
            prefix = f'BT-{yr}-'
            last = (StockTransferDC.objects.filter(transfer_no__startswith=prefix)
                    .order_by('-transfer_no').first())
            num = int(last.transfer_no.split('-')[-1]) + 1 if last else 1
            self.transfer_no = f'{prefix}{num:04d}'
        super().save(*args, **kwargs)


class BranchTransferLine(BaseModel):
    """A goods line on a Branch Transfer — product + quantity moved."""
    transfer = models.ForeignKey('inventory.StockTransferDC', on_delete=models.CASCADE,
                                 related_name='lines')
    product = models.ForeignKey('master.Product', on_delete=models.SET_NULL,
                                null=True, blank=True, related_name='branch_transfer_lines')
    product_name = models.CharField(max_length=255, blank=True, default='')
    quantity = models.DecimalField(max_digits=15, decimal_places=3, default=0)
    uom = models.CharField(max_length=10, blank=True, default='KG')
    rate = models.DecimalField(max_digits=15, decimal_places=2, default=0)

    class Meta:
        app_label = 'inventory'

    @property
    def line_value(self):
        from decimal import Decimal
        return (self.quantity or Decimal('0')) * (self.rate or Decimal('0'))

    def __str__(self):
        return f'{self.product_name or self.product_id} × {self.quantity}'


class WarehouseShifting(BaseModel):
    """Stub: warehouse-shifting record a freight row may reference."""
    reference_no = models.CharField(max_length=50, blank=True, default='')
    shift_date = models.DateField(null=True, blank=True)

    class Meta:
        app_label = 'inventory'

    def __str__(self):
        return self.reference_no or f'WHS-{self.pk}'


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
    """A quantity of a product ISSUED / USED / consumed out of stock, entered
    manually on the Stock page. On-hand = Opening + Received − Σ(StockIssue).
    One row per issue event (date + qty + optional note)."""
    product = models.ForeignKey('master.Product', on_delete=models.CASCADE, related_name='stock_issues')
    warehouse = models.ForeignKey('core.Warehouse', on_delete=models.SET_NULL, null=True, blank=True)
    issue_date = models.DateField(db_index=True)
    quantity = models.DecimalField(max_digits=15, decimal_places=3, default=0)
    uom = models.CharField(max_length=10, blank=True, default='')
    note = models.CharField(max_length=255, blank=True, default='')

    class Meta:
        app_label = 'inventory'
        ordering = ['-issue_date']
        indexes = [models.Index(fields=['product', 'issue_date'])]

    def __str__(self):
        return f'{self.product_id} issued {self.quantity} @ {self.issue_date}'


class InventoryLedger(BaseModel):
    """Stub: on-hand stock ledger. Empty here (purchase-only build), so the
    Purchase Items page shows blank current_stock rather than crashing.
    """
    product = models.ForeignKey('master.Product', on_delete=models.CASCADE, null=True, blank=True)
    warehouse = models.ForeignKey('core.Warehouse', on_delete=models.SET_NULL, null=True, blank=True)
    godown = models.ForeignKey('core.Godown', on_delete=models.SET_NULL, null=True, blank=True)
    quantity_in = models.DecimalField(max_digits=15, decimal_places=3, default=0)
    quantity_out = models.DecimalField(max_digits=15, decimal_places=3, default=0)

    class Meta:
        app_label = 'inventory'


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
