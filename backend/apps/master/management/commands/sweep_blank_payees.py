"""Tag blank-chip on-account payees as EXPENSE.

A payee has a blank chip when:
- it has at least one on-account payment (PaymentMade where bill IS NULL)
- its vendor_type is empty
- no bill gives it a purchase_category
- it's not a bank-ledger stub (name contains 'Bank' + account-ish pattern)
"""
import re
from django.core.management.base import BaseCommand, CommandError
from django.db.models import Q, Exists, OuterRef
from core.models import Company
from master.models import Vendor
from purchase.models import PaymentMade, VendorBill

_BANK_RE = re.compile(r'bank.*\b(ca|sa|od|cc|fd)\b', re.IGNORECASE)


class Command(BaseCommand):
    help = 'Tag blank-chip on-account payees as EXPENSE.'

    def add_arguments(self, parser):
        parser.add_argument('--company', required=True)
        parser.add_argument('--apply', action='store_true', default=False)

    def handle(self, *args, **options):
        code = options['company']
        apply = options['apply']

        try:
            co = Company.objects.get(company_code=code)
        except Company.DoesNotExist:
            raise CommandError(f'Company {code!r} not found.')

        has_onaccount = Exists(
            PaymentMade.objects.filter(vendor=OuterRef('pk'), bill__isnull=True)
        )
        has_categorised_bill = Exists(
            VendorBill.objects.filter(vendor=OuterRef('pk'))
            .exclude(purchase_category='')
            .exclude(purchase_category__isnull=True)
        )

        candidates = (
            Vendor.objects.filter(company=co, is_active=True)
            .filter(has_onaccount)
            .filter(Q(vendor_type=[]) | Q(vendor_type__isnull=True))
            .exclude(has_categorised_bill)
        )

        tagged = 0
        for v in candidates:
            if _BANK_RE.search(v.vendor_name or ''):
                continue
            if apply:
                v.vendor_type = ['EXPENSE']
                v.save(update_fields=['vendor_type'])
                tagged += 1
            self.stdout.write(f'  {"TAG" if apply else "WOULD TAG"}: {v.vendor_code} {v.vendor_name}')

        self.stdout.write(f'\n{"Tagged" if apply else "Would tag"} {tagged} vendors as EXPENSE.')
