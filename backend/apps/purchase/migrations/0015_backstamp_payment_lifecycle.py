"""Back-stamp existing payments as already through the lifecycle.

The payment lifecycle (PENDING_ACK -> ACKNOWLEDGED -> ENTERED_IN_TALLY ->
RECONCILED) applies to NEW payments only. Every payment that existed before this
migration is historical/real — it was already paid and (presumably) already in
Tally — so we mark it ACKNOWLEDGED + entered-in-Tally so finance isn't flooded
with a backlog of pending items. Reconciliation state is left as-is (derived
from bank-statement links), so a back-stamped payment can still be reconciled.
"""
from django.db import migrations


def backstamp(apps, schema_editor):
    PaymentMade = apps.get_model('purchase', 'PaymentMade')
    from django.utils import timezone
    now = timezone.now()
    # Only rows not already carrying an ack state (i.e. everything pre-existing;
    # the freight flow already set PENDING_ACK/ACKNOWLEDGED on its own rows —
    # leave those alone so a genuinely pending freight payment stays pending).
    qs = PaymentMade.objects.filter(ack_status='')
    qs.update(ack_status='ACKNOWLEDGED', tally_entered_at=now)


def unstamp(apps, schema_editor):
    # Reverse: clear the back-stamp on rows that carry no acknowledger (i.e. the
    # ones this migration stamped, not a user-acknowledged one).
    PaymentMade = apps.get_model('purchase', 'PaymentMade')
    PaymentMade.objects.filter(acknowledged_by__isnull=True, tally_entered_by__isnull=True,
                               ack_status='ACKNOWLEDGED').update(ack_status='', tally_entered_at=None)


class Migration(migrations.Migration):
    dependencies = [
        ('purchase', '0014_paymentmade_tally_entered_at_and_more'),
    ]
    operations = [
        migrations.RunPython(backstamp, unstamp),
    ]
