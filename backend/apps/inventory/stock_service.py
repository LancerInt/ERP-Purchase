"""Stock movement service — posts InventoryLedger rows when Transfers /
Shifting are closed or completed."""
from datetime import date
from django.db import transaction as db_transaction
from .models import InventoryLedger
from .stock_alerts import check_low_stock


def post_transfer_stock(transfer):
    """Post ledger entries for a completed/closed StockTransferDC.

    Creates one OUT row per line (from_warehouse) and one IN row per line
    (to_warehouse). Idempotent: skips if entries already exist for this
    reference_no.
    """
    ref = transfer.transfer_no
    if InventoryLedger.objects.filter(reference_no=ref).exists():
        return

    today = date.today()
    entries = []
    for line in transfer.lines.select_related('product').all():
        entries.append(InventoryLedger(
            product=line.product,
            warehouse=transfer.from_warehouse,
            godown=line.source_godown or transfer.from_godown,
            quantity_in=0,
            quantity_out=line.quantity,
            transaction_type='TRANSFER_OUT',
            reference_no=ref,
            transaction_date=transfer.transfer_date or today,
            batch=line.batch,
            uom=line.uom,
        ))
        entries.append(InventoryLedger(
            product=line.product,
            warehouse=transfer.to_warehouse,
            godown=line.destination_godown or transfer.to_godown,
            quantity_in=line.quantity,
            quantity_out=0,
            transaction_type='TRANSFER_IN',
            reference_no=ref,
            transaction_date=transfer.transfer_date or today,
            batch=line.batch,
            uom=line.uom,
        ))

    if entries:
        with db_transaction.atomic():
            InventoryLedger.objects.bulk_create(entries)
        seen = set()
        for line in transfer.lines.all():
            if line.product_id not in seen:
                seen.add(line.product_id)
                check_low_stock(line.product_id, transfer.from_warehouse_id)


def post_shifting_stock(shifting):
    """Post ledger entries for a closed WarehouseShifting.

    Creates one OUT row per product (from_godown) and one IN row per product
    (to_godown), both under the same warehouse. Idempotent.
    """
    ref = shifting.shifting_no
    if InventoryLedger.objects.filter(reference_no=ref).exists():
        return

    today = date.today()
    entries = []
    for sp in shifting.products.select_related('product').all():
        entries.append(InventoryLedger(
            product=sp.product,
            warehouse=shifting.warehouse,
            godown=shifting.from_godown,
            quantity_in=0,
            quantity_out=sp.quantity,
            transaction_type='SHIFTING_OUT',
            reference_no=ref,
            transaction_date=shifting.request_date or today,
            batch=sp.batch,
            uom=sp.uom,
        ))
        entries.append(InventoryLedger(
            product=sp.product,
            warehouse=shifting.warehouse,
            godown=shifting.to_godown,
            quantity_in=sp.quantity,
            quantity_out=0,
            transaction_type='SHIFTING_IN',
            reference_no=ref,
            transaction_date=shifting.request_date or today,
            batch=sp.batch,
            uom=sp.uom,
        ))

    if entries:
        with db_transaction.atomic():
            InventoryLedger.objects.bulk_create(entries)
        seen = set()
        for sp in shifting.products.all():
            if sp.product_id not in seen:
                seen.add(sp.product_id)
                check_low_stock(sp.product_id, shifting.warehouse_id)
