"""Finish the PUR-2026-00027 -> PUR-2026-00011 renumber (0032 could not).

Receipts are never erased, only hidden (soft delete, is_active=False). The
deleted PUR-2026-00011 still holds its number, so 0032 rightly did nothing.
The deleted duplicate PUR-2026-00026 also counts for "next number = highest
+ 1", which would make the next receipt 00027 instead of 00026.

This migration:
  1. moves HIDDEN receipt numbers out of the series: PUR-2026-00011 and any
     hidden PUR-2026-xxxxx above 00025 become DEL-PUR-2026-xxxxx (still
     findable, no longer blocking a number or counted for the next one);
  2. renames the ACTIVE Arun Cans receipt PUR-2026-00027 (invoice
     AC/26-27/3814) to PUR-2026-00011, with the debit-note tag and the
     invoice-freight remarks that carry the number;
so the next new receipt this year is PUR-2026-00026.

Active receipts other than that one are never touched. Reversible.
"""
from django.db import migrations

PREFIX = 'PUR-2026-'
OLD, NEW, INVOICE = 'PUR-2026-00027', 'PUR-2026-00011', 'AC/26-27/3814'
LAST_KEPT = 'PUR-2026-00025'   # highest number that stays in the series
DEL = 'DEL-'


def _retag(apps, receipt, frm, to):
    VendorCredit = apps.get_model('purchase', 'VendorCredit')
    for vc in VendorCredit.objects.filter(vendor_id=receipt.vendor_id, reason__contains=frm):
        VendorCredit.objects.filter(pk=vc.pk).update(reason=vc.reason.replace(frm, to))
    FreightAdviceInbound = apps.get_model('purchase', 'FreightAdviceInbound')
    for fa in FreightAdviceInbound.objects.filter(receipt_advice_id=receipt.pk, remarks__contains=frm):
        FreightAdviceInbound.objects.filter(pk=fa.pk).update(remarks=fa.remarks.replace(frm, to))


def forwards(apps, schema_editor):
    ReceiptAdvice = apps.get_model('purchase', 'ReceiptAdvice')
    target = ReceiptAdvice.objects.filter(receipt_advice_no=OLD, invoice_no=INVOICE, is_active=True).first()
    if target is None:
        return   # not this database (or already done)

    # 1. Hidden receipts that block 00011 or sit above 00025.
    hidden = ReceiptAdvice.objects.filter(is_active=False, receipt_advice_no__startswith=PREFIX)
    for r in hidden:
        no = r.receipt_advice_no
        if no == NEW or no > LAST_KEPT:
            new_no = DEL + no
            n = 2
            while ReceiptAdvice.objects.filter(receipt_advice_no=new_no).exists():
                new_no = f'{DEL}{no}-{n}'
                n += 1
            ReceiptAdvice.objects.filter(pk=r.pk).update(receipt_advice_no=new_no)

    # 2. The Arun receipt takes 00011 (only if nothing active holds it).
    if ReceiptAdvice.objects.filter(receipt_advice_no=NEW).exists():
        return
    ReceiptAdvice.objects.filter(pk=target.pk).update(receipt_advice_no=NEW)
    _retag(apps, target, OLD, NEW)


def backwards(apps, schema_editor):
    ReceiptAdvice = apps.get_model('purchase', 'ReceiptAdvice')
    target = ReceiptAdvice.objects.filter(receipt_advice_no=NEW, invoice_no=INVOICE, is_active=True).first()
    if target is not None and not ReceiptAdvice.objects.filter(receipt_advice_no=OLD).exists():
        ReceiptAdvice.objects.filter(pk=target.pk).update(receipt_advice_no=OLD)
        _retag(apps, target, NEW, OLD)
    for r in ReceiptAdvice.objects.filter(is_active=False, receipt_advice_no__startswith=DEL + PREFIX):
        original = r.receipt_advice_no[len(DEL):]
        if '-' in original[len(PREFIX):]:          # DEL-PUR-2026-00026-2 style duplicates stay
            continue
        if not ReceiptAdvice.objects.filter(receipt_advice_no=original).exists():
            ReceiptAdvice.objects.filter(pk=r.pk).update(receipt_advice_no=original)


class Migration(migrations.Migration):

    dependencies = [
        ('purchase', '0032_rename_receipt_pur_2026_00027'),
    ]

    operations = [
        migrations.RunPython(forwards, backwards),
    ]
