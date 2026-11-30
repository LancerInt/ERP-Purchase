"""Payment lifecycle — the same five states for EVERY payment.

  PENDING_ACK  -> ACKNOWLEDGED -> ENTERED_IN_TALLY -> RECONCILED

Every PaymentMade (RM / Freight / Expense) moves through this. Finance Manager
+ Admin acknowledge and mark-entered; reconciliation happens on bank import.
A payment can't be marked entered before it's acknowledged, and can't reconcile
before it's entered in Tally.

State is DERIVED from the fields already on PaymentMade (ack_status,
tally_entered_at, and whether a bank-statement line matches it) so there is no
separate status column to keep in sync.
"""
from django.utils import timezone

PENDING_ACK = 'PENDING_ACK'
ACKNOWLEDGED = 'ACKNOWLEDGED'
ENTERED_IN_TALLY = 'ENTERED_IN_TALLY'
RECONCILED = 'RECONCILED'

# Roles cleared to acknowledge / mark-entered (plus superuser/admin).
FINANCE_ROLES = {'Finance Manager'}


def is_reconciled(payment):
    """A payment is reconciled once a bank-statement line points at it."""
    try:
        return payment.statement_lines.exists()
    except Exception:
        return False


def lifecycle_state(payment):
    """The payment's current lifecycle state (derived)."""
    if is_reconciled(payment):
        return RECONCILED
    if payment.tally_entered_at:
        return ENTERED_IN_TALLY
    if payment.ack_status == ACKNOWLEDGED:
        return ACKNOWLEDGED
    return PENDING_ACK


def can_finance_act(user):
    """True if the user may acknowledge / mark-entered."""
    if getattr(user, 'is_superuser', False):
        return True
    # Role lookup mirrors the viewset's get_user_role_name without importing it.
    try:
        from purchase.views import get_user_role_name
        return get_user_role_name(user) in FINANCE_ROLES
    except Exception:
        return False


def acknowledge(payment, user):
    """PENDING_ACK -> ACKNOWLEDGED (idempotent)."""
    if payment.ack_status == ACKNOWLEDGED:
        return payment
    payment.ack_status = ACKNOWLEDGED
    payment.acknowledged_by = user if getattr(user, 'is_authenticated', False) else None
    payment.acknowledged_at = timezone.now()
    payment.save(update_fields=['ack_status', 'acknowledged_by', 'acknowledged_at', 'updated_at'])
    return payment


def mark_entered_in_tally(payment, user):
    """ACKNOWLEDGED -> ENTERED_IN_TALLY. Raises ValueError if not acknowledged."""
    if payment.ack_status != ACKNOWLEDGED:
        raise ValueError('Payment must be acknowledged before it can be marked entered in Tally.')
    if payment.tally_entered_at:
        return payment
    payment.tally_entered_at = timezone.now()
    payment.tally_entered_by = user if getattr(user, 'is_authenticated', False) else None
    payment.save(update_fields=['tally_entered_at', 'tally_entered_by', 'updated_at'])
    return payment
