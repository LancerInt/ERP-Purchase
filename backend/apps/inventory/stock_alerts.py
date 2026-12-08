"""Low-stock alert service.

Checks if a product's on-hand stock has dropped below its reorder_level
and notifies the relevant warehouse/office roles. Idempotent per
product+warehouse per day — won't spam the same alert twice in one day.
"""
import logging
from datetime import date
from decimal import Decimal

from django.db.models import Sum

logger = logging.getLogger(__name__)

WAREHOUSE_SCOPED_ROLES = ['Warehouse Manager', 'Warehouse Coordinator']
GLOBAL_ROLES = ['Office Manager', 'Purchase Coordinator']


def _compute_on_hand(product_id, warehouse_id=None):
    """Quick on-hand for a single product (optionally scoped to a warehouse)."""
    from purchase.models import ReceiptLine
    from inventory.models import OpeningStock, StockIssue, InventoryLedger

    received = (
        ReceiptLine.objects
        .filter(is_active=True, product_id=product_id)
        .exclude(receipt__approval_status='REJECTED')
    )
    if warehouse_id:
        received = received.filter(receipt__warehouse_id=warehouse_id)
    received_qty = received.aggregate(t=Sum('quantity_received'))['t'] or Decimal('0')

    opening_qs = OpeningStock.objects.filter(product_id=product_id)
    if warehouse_id:
        opening_qs = opening_qs.filter(warehouse_id=warehouse_id)
    opening_qty = Decimal('0')
    seen = set()
    for op in opening_qs.order_by('product_id', 'warehouse_id', '-as_of_date'):
        key = (op.product_id, op.warehouse_id)
        if key not in seen:
            opening_qty += op.quantity or Decimal('0')
            seen.add(key)

    issue_qs = StockIssue.objects.filter(product_id=product_id)
    if warehouse_id:
        issue_qs = issue_qs.filter(warehouse_id=warehouse_id)
    issued_qty = issue_qs.aggregate(t=Sum('quantity'))['t'] or Decimal('0')

    ledger_qs = InventoryLedger.objects.filter(product_id=product_id, is_active=True)
    if warehouse_id:
        ledger_qs = ledger_qs.filter(warehouse_id=warehouse_id)
    ledger_agg = ledger_qs.aggregate(
        tin=Sum('quantity_in'), tout=Sum('quantity_out')
    )
    ledger_net = (ledger_agg['tin'] or Decimal('0')) - (ledger_agg['tout'] or Decimal('0'))

    from purchase.models import VendorBillLine
    bill_qs = (
        VendorBillLine.objects
        .filter(is_active=True, product_id=product_id, bill__receipt_advice__isnull=True)
        .exclude(bill__status='CANCELLED')
    )
    if warehouse_id:
        bill_qs = bill_qs.filter(bill__warehouse_id=warehouse_id)
    bill_qty = bill_qs.aggregate(t=Sum('quantity'))['t'] or Decimal('0')

    return opening_qty + received_qty + bill_qty - issued_qty + ledger_net


def check_low_stock(product_id, warehouse_id=None):
    """Check if product stock is below reorder_level and send alerts.

    Idempotent per product+warehouse per day: uses Notification.category
    to avoid duplicate alerts on the same day.
    """
    try:
        from master.models import Product
        product = Product.objects.filter(id=product_id).first()
        if not product or not product.reorder_level:
            return

        on_hand = _compute_on_hand(product_id, warehouse_id)
        if on_hand >= product.reorder_level:
            return

        from notifications.models import Notification
        today = date.today().isoformat()
        alert_tag = f'low-stock:{product_id}:{warehouse_id or "all"}:{today}'
        if Notification.objects.filter(category=alert_tag).exists():
            return

        wh_label = ''
        if warehouse_id:
            from core.models import Warehouse
            wh = Warehouse.objects.filter(id=warehouse_id).first()
            wh_label = f' at {wh.name}' if wh else ''

        level = 'danger' if on_hand <= 0 else 'warning'
        title = f'Low stock: {product.product_name}'
        message = (
            f'{product.product_name}{wh_label} is below reorder level. '
            f'On hand: {on_hand:,.3f}, Reorder level: {product.reorder_level:,.3f}'
        )
        link = f'/purchase/stock/{product_id}'

        from rbac.models import UserRoleAssignment
        from django.contrib.auth import get_user_model
        User = get_user_model()

        global_user_ids = set(
            UserRoleAssignment.objects
            .filter(role__name__in=GLOBAL_ROLES, role__is_active=True)
            .values_list('user_id', flat=True)
        )

        scoped_user_ids = set()
        if warehouse_id:
            from core.mixins import _user_allowed_warehouse_ids
            candidates = UserRoleAssignment.objects.filter(
                role__name__in=WAREHOUSE_SCOPED_ROLES, role__is_active=True,
            ).select_related('user')
            for ura in candidates:
                allowed = _user_allowed_warehouse_ids(ura.user)
                if allowed is None or warehouse_id in allowed or str(warehouse_id) in {str(a) for a in allowed}:
                    scoped_user_ids.add(ura.user_id)

        users = User.objects.filter(id__in=global_user_ids | scoped_user_ids, is_active=True)

        from notifications.services import notify_users
        notify_users(
            list(users), title,
            message=message, link=link,
            category=alert_tag, level=level,
        )
        logger.info('Low stock alert: %s on_hand=%s reorder=%s',
                     product.product_name, on_hand, product.reorder_level)
    except Exception:
        logger.exception('check_low_stock failed for product=%s', product_id)
