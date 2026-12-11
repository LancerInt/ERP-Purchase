"""Data migration: set template_type on existing email templates."""

from django.db import migrations


def set_types(apps, schema_editor):
    EmailTemplate = apps.get_model('communications', 'EmailTemplate')
    # "Purchase Order Email" → po
    EmailTemplate.objects.filter(name__iregex=r'purchase\s*order').update(template_type='po')
    # "Default RFQ Email Template" → rfq
    EmailTemplate.objects.filter(name__iregex=r'rfq').update(template_type='rfq')


class Migration(migrations.Migration):
    dependencies = [
        ('communications', '0005_add_template_type'),
    ]

    operations = [
        migrations.RunPython(set_types, migrations.RunPython.noop),
    ]
