"""One-time renumber: receipt PUR-2026-00027 becomes PUR-2026-00011.

PUR-2026-00011 was deleted earlier, leaving a gap; the user asked for the
Arun Cans receipt (invoice AC/26-27/3814, 29-12-2026) to take that number so
the series reads ...24, 25 and the next new receipt is PUR-2026-00026 (the
next number is always the highest + 1).

Safe by design:
  * touches ONLY the receipt numbered PUR-2026-00027 whose invoice is
    AC/26-27/3814, and only while PUR-2026-00011 is still free — anywhere
    else (local copies, tests) it does nothing;
  * bills, freight, payments are linked by record, not by number, so they
    follow automatically;
  * text that carries the number is updated too: the auto debit-note tag
    "[auto:receipt=PUR-2026-00027]" (used to find that debit note again) and
    the invoice-freight remarks;
  * reversible: migrating back swaps the number (and the text) back.
"""
from django.db import migrations

OLD, NEW, INVOICE = 'PUR-2026-00027', 'PUR-2026-00011', 'AC/26-27/3814'


def _swap(apps, frm, to):
    ReceiptAdvice = apps.get_model('purchase', 'ReceiptAdvice')
    if ReceiptAdvice.objects.filter(receipt_advice_no=to).exists():
        return
    receipt = ReceiptAdvice.objects.filter(receipt_advice_no=frm, invoice_no=INVOICE).first()
    if receipt is None:
        return
    ReceiptAdvice.objects.filter(pk=receipt.pk).update(receipt_advice_no=to)

    VendorCredit = apps.get_model('purchase', 'VendorCredit')
    for vc in VendorCredit.objects.filter(vendor_id=receipt.vendor_id, reason__contains=frm):
        VendorCredit.objects.filter(pk=vc.pk).update(reason=vc.reason.replace(frm, to))

    FreightAdviceInbound = apps.get_model('purchase', 'FreightAdviceInbound')
    for fa in FreightAdviceInbound.objects.filter(receipt_advice_id=receipt.pk, remarks__contains=frm):
        FreightAdviceInbound.objects.filter(pk=fa.pk).update(remarks=fa.remarks.replace(frm, to))


def forwards(apps, schema_editor):
    _swap(apps, OLD, NEW)


def backwards(apps, schema_editor):
    _swap(apps, NEW, OLD)


class Migration(migrations.Migration):

    dependencies = [
        ('purchase', '0031_invoice_freight_backfill_transport'),
    ]

    operations = [
        migrations.RunPython(forwards, backwards),
    ]
