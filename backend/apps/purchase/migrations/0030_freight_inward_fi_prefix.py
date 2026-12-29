"""Rename inward freight numbers FA-YYYY-NNNNN → FI-YYYY-NNNNN (Freight Inward).

Renumbered per year in creation order, so gaps left by deleted records close
(FA-2026-00002, the only live one after FA-2026-00001 was deleted, becomes
FI-2026-00001). New records already get FI- from FreightAdviceInbound.save().
"""
import re

from django.db import migrations


def forwards(apps, schema_editor):
    FA = apps.get_model('purchase', 'FreightAdviceInbound')
    by_year = {}
    for fa in FA.objects.filter(advice_no__startswith='FA-').order_by('created_date', 'id'):
        m = re.match(r'^FA-(\d{4})-\d+$', fa.advice_no or '')
        if m:
            by_year.setdefault(m.group(1), []).append(fa)
    for year, rows in by_year.items():
        taken = set(FA.objects.filter(advice_no__startswith=f'FI-{year}-')
                    .values_list('advice_no', flat=True))
        n = 0
        for fa in rows:
            n += 1
            while f'FI-{year}-{n:05d}' in taken:
                n += 1
            fa.advice_no = f'FI-{year}-{n:05d}'
            fa.save(update_fields=['advice_no'])


class Migration(migrations.Migration):

    dependencies = [
        ('purchase', '0029_receipt_invoice_charges'),
    ]

    operations = [
        migrations.RunPython(forwards, migrations.RunPython.noop),
    ]
