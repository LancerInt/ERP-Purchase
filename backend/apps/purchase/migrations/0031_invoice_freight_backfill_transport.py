"""Backfill invoice-included Freight Inward records made from a receipt:
lorry no / driver from the receipt's Transport Details (blanks only) and a
copy of the receipt's attachments (the vendor invoice), so the freight's
paperclip shows it instead of asking for it again. Idempotent."""
from django.db import migrations


def forwards(apps, schema_editor):
    FA = apps.get_model('purchase', 'FreightAdviceInbound')
    Att = apps.get_model('purchase', 'PurchaseAttachment')
    for fa in FA.objects.filter(freight_source='INVOICE_INCLUDED', receipt_advice__isnull=False) \
            .select_related('receipt_advice'):
        ra = fa.receipt_advice
        changed = []
        if not fa.lorry_no and (ra.vehicle_number or '').strip():
            fa.lorry_no = ra.vehicle_number.strip()[:50]
            changed.append('lorry_no')
        if not fa.driver_name and (ra.driver_name or '').strip():
            fa.driver_name = ra.driver_name.strip()[:100]
            changed.append('driver_name')
        if changed:
            fa.save(update_fields=changed)
        have = set(Att.objects.filter(module='FREIGHT', record_id=fa.id).values_list('file_name', flat=True))
        for att in Att.objects.filter(module='RECEIPT', record_id=ra.id, is_active=True):
            if att.file_name in have:
                continue
            Att.objects.create(module='FREIGHT', record_id=fa.id, file=att.file, category=att.category,
                               file_name=att.file_name, file_size=att.file_size,
                               file_type=att.file_type, uploaded_by_id=att.uploaded_by_id)
            have.add(att.file_name)


class Migration(migrations.Migration):

    dependencies = [
        ('purchase', '0030_freight_inward_fi_prefix'),
    ]

    operations = [
        migrations.RunPython(forwards, migrations.RunPython.noop),
    ]
