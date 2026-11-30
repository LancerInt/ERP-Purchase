"""Freight-payment Tally voucher numbering.

The ERP mints the voucher number and Tally FOLLOWS it — the same string is
keyed into Tally's Payment voucher, so the two books share one number per
freight payment.

Format:  FP/{COMPANY}/{FY}/{NNNN}
  FP        — Freight Payment (identifiable in Tally's Day Book)
  COMPANY   — short company code (SS Biochem -> SSB, United Agro -> UAI),
              because Tally numbers vouchers PER COMPANY
  FY        — financial year 'YY-YY' (Apr-Mar), so the series RESETS each FY
  NNNN      — running number, zero-padded to 4, per company per FY

Example:  FP/SSB/26-27/0001

The sequence is owned by the ERP: mint_freight_voucher_no() returns the NEXT
number for a company+FY by scanning existing PaymentMade.tally_voucher_no with
the same FP/{CODE}/{FY}/ prefix. Undo/delete does NOT reuse numbers — a gap is
fine, exactly as Tally tolerates voided vouchers.
"""
import re


# Authoritative short codes for the known companies. A company's own
# `tally_code` (if the model carries one) always wins over this map; this is the
# fallback so the two live companies read correctly without a schema change.
_KNOWN_CODES = {
    'SS BIOCHEM': 'SSB',
    'UNITED AGRO': 'UAI',
}


def company_short_code(company):
    """A short, stable Tally code for a company, used in the voucher number.

    Resolution order:
      1. an explicit `tally_code` on the company (if the model has one),
      2. a known mapping for the live companies (SS Biochem -> SSB, …),
      3. a derived 3-letter code from the name as a last resort.
    """
    explicit = (getattr(company, 'tally_code', '') or '').strip()
    if explicit:
        return explicit.upper()
    name = (getattr(company, 'trade_name', '') or getattr(company, 'legal_name', '') or '').strip()
    key = name.upper()
    if key in _KNOWN_CODES:
        return _KNOWN_CODES[key]
    if name:
        letters = re.sub(r'[^A-Za-z0-9]', '', name).upper()
        return (letters[:3] or 'CO').ljust(3, 'X')
    code = (getattr(company, 'company_code', '') or '').strip().upper()
    return code or 'CO'


def _as_date(d):
    """Coerce a date / datetime / ISO-ish string into a date.

    The API hands us a 'YYYY-MM-DD' string; tests pass a date object. Fall back
    to today if it can't be parsed, so voucher minting never crashes on input.
    """
    import datetime
    if isinstance(d, datetime.datetime):
        return d.date()
    if isinstance(d, datetime.date):
        return d
    if isinstance(d, str) and d.strip():
        try:
            return datetime.date.fromisoformat(d.strip()[:10])
        except ValueError:
            pass
    return datetime.date.today()


def fy_label(d):
    """Financial-year label 'YY-YY' for a date (Apr-Mar year).

    2026-12-12 -> '26-27';  2026-02-10 -> '25-26'. Accepts a date or a string.
    """
    d = _as_date(d)
    start = d.year if d.month >= 4 else d.year - 1
    return f"{start % 100:02d}-{(start + 1) % 100:02d}"


def voucher_prefix(company, d):
    """The FP/{CODE}/{FY}/ prefix a voucher number begins with."""
    return f"FP/{company_short_code(company)}/{fy_label(d)}/"


def create_freight_payment(freight, *, amount, payment_date, payment_mode,
                           bank_account=None, utr='', notes='', created_by=None):
    """Record a freight payment in the Payments Made hub (single source of truth).

    Mints the Tally voucher number, creates ONE PaymentMade (freight FK set,
    transporter payee, PENDING_ACK), and refreshes the freight's paid/balance/
    status. Returns the PaymentMade. Validation (invoice-included, freight_terms,
    balance, LINEHAUL full-pay) is the caller's job (the viewset action).
    """
    from decimal import Decimal
    from purchase.models import PaymentMade
    company = freight.resolve_company()
    payment_date = _as_date(payment_date)
    voucher = mint_freight_voucher_no(company, payment_date)
    pay = PaymentMade.objects.create(
        freight=freight,
        transporter=freight.transporter,
        payment_date=payment_date,
        amount=Decimal(str(amount)),
        payment_mode=payment_mode or 'BANK_TRANSFER',
        bank_account=bank_account,
        utr=(utr or '').strip(),
        reference_no=(utr or '').strip(),
        tally_voucher_no=voucher,
        ack_status='PENDING_ACK',
        payment_category='VENDOR',
        status='APPROVED',
        notes=notes or '',
    )
    freight.update_payment_status()
    return pay


def acknowledge_freight_payment(payment, user):
    """Finance-manager acknowledgement: PENDING_ACK -> ACKNOWLEDGED.

    Stamps who + when. Only an acknowledged freight payment is cleared to be
    keyed into Tally. Idempotent-safe: re-acknowledging is a no-op.
    """
    from django.utils import timezone
    if payment.ack_status == 'ACKNOWLEDGED':
        return payment
    payment.ack_status = 'ACKNOWLEDGED'
    payment.acknowledged_by = user if getattr(user, 'is_authenticated', False) else None
    payment.acknowledged_at = timezone.now()
    payment.save(update_fields=['ack_status', 'acknowledged_by', 'acknowledged_at', 'updated_at'])
    return payment


def mint_freight_voucher_no(company, payment_date):
    """Return the NEXT freight-payment voucher number for this company + FY.

    Scans PaymentMade.tally_voucher_no for the same prefix, takes the highest
    running number, and returns prefix + (max+1) zero-padded to 4. The ERP owns
    this sequence; Tally follows the returned string.
    """
    from purchase.models import PaymentMade
    prefix = voucher_prefix(company, payment_date)
    existing = (PaymentMade.objects
                .filter(tally_voucher_no__startswith=prefix)
                .values_list('tally_voucher_no', flat=True))
    max_n = 0
    for v in existing:
        m = re.search(r'/(\d+)$', v or '')
        if m:
            max_n = max(max_n, int(m.group(1)))
    return f"{prefix}{max_n + 1:04d}"
