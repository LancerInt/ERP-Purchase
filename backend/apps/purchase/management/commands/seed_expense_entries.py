"""Seed realistic ExpenseEntry + ExpensePayment demo data.

Creates Direct & Indirect expense entries spread across the last several
months, with a mix of fully-paid / part-paid / unpaid rows so every
Expense Workspace section (Top Spend, By Ledger, Monthly Trend, Payables,
Payments, Register) and the settlement flow have data to show.

Idempotent-ish: pass --fresh to wipe existing seeded rows first (matched by
narration tag). Safe — only touches ExpenseEntry/ExpensePayment.

    python manage.py seed_expense_entries --company COMP01
    python manage.py seed_expense_entries --company COMP01 --fresh
"""
import random
from datetime import date, timedelta
from decimal import Decimal

from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from core.models import Company, StakeholderUser
from purchase.models import ExpenseEntry, ExpensePayment

TAG = '[seed-demo]'

# (group_type, sub_category, ledger_name, typical-amount-range)
LEDGERS = [
    # Direct expenses — tied to production / goods
    ('DIRECT', 'Freight & Cartage', 'Freight Inward Charges', (8000, 45000)),
    ('DIRECT', 'Freight & Cartage', 'Loading & Unloading Charges', (1500, 9000)),
    ('DIRECT', 'Power & Fuel', 'Electricity Charges - Factory', (40000, 120000)),
    ('DIRECT', 'Power & Fuel', 'Diesel / Generator Fuel', (6000, 28000)),
    ('DIRECT', 'Labour', 'Casual Labour Wages', (12000, 60000)),
    ('DIRECT', 'Labour', 'Contract Labour Charges', (20000, 85000)),
    ('DIRECT', 'Consumables', 'Factory Consumables & Stores', (3000, 22000)),
    ('DIRECT', 'Repairs', 'Repairs - Plant & Machinery', (5000, 55000)),
    # Indirect expenses — overheads / admin
    ('INDIRECT', 'Office & Admin', 'Printing & Stationery', (800, 6000)),
    ('INDIRECT', 'Office & Admin', 'Office Maintenance', (2000, 15000)),
    ('INDIRECT', 'Travel', 'Travelling & Conveyance', (2500, 35000)),
    ('INDIRECT', 'Travel', 'Vehicle Running & Maintenance', (3000, 18000)),
    ('INDIRECT', 'Communication', 'Telephone & Internet', (1500, 8000)),
    ('INDIRECT', 'Professional', 'Professional & Consultancy Fees', (10000, 90000)),
    ('INDIRECT', 'Professional', 'Audit Fees', (15000, 50000)),
    ('INDIRECT', 'Rent & Rates', 'Office Rent', (25000, 65000)),
    ('INDIRECT', 'Rent & Rates', 'Rates & Taxes', (4000, 30000)),
    ('INDIRECT', 'Marketing', 'Advertisement & Publicity', (5000, 40000)),
    ('INDIRECT', 'Bank Charges', 'Bank Charges & Commission', (300, 4500)),
    ('INDIRECT', 'Insurance', 'Insurance Premium', (8000, 45000)),
]

REFS = ['INV', 'BILL', 'VCH', 'RCPT']
MODES = ['BANK', 'BANK', 'BANK', 'CASH', 'UPI', 'CREDIT']


class Command(BaseCommand):
    help = 'Seed demo Direct/Indirect expense entries with mixed settlement.'

    def add_arguments(self, parser):
        parser.add_argument('--company', default='COMP01',
                            help='Company code to seed against (default COMP01).')
        parser.add_argument('--count', type=int, default=90,
                            help='How many expense entries to create (default 90).')
        parser.add_argument('--months', type=int, default=8,
                            help='Spread entries across the last N months (default 8).')
        parser.add_argument('--fresh', action='store_true',
                            help='Delete previously-seeded demo rows first.')
        parser.add_argument('--seed', type=int, default=42,
                            help='RNG seed for repeatable data (default 42).')

    def handle(self, *args, **opts):
        rng = random.Random(opts['seed'])
        try:
            company = Company.objects.get(company_code=opts['company'])
        except Company.DoesNotExist:
            raise CommandError(
                f"No company with code {opts['company']!r}. "
                f"Available: {list(Company.objects.values_list('company_code', flat=True))}")

        raiser = StakeholderUser.objects.filter(user__username='admin').first()
        acker = StakeholderUser.objects.filter(user__username='office').first() or raiser

        if opts['fresh']:
            qs = ExpenseEntry.objects.filter(company=company, narration__contains=TAG)
            n = qs.count()
            # payments cascade on delete
            qs.delete()
            self.stdout.write(self.style.WARNING(f'Deleted {n} previously-seeded entries.'))

        today = date.today()
        earliest = today - timedelta(days=opts['months'] * 30)
        span_days = (today - earliest).days

        created = 0
        total_amt = Decimal('0')
        total_paid = Decimal('0')
        now = timezone.now()

        for i in range(opts['count']):
            grp, sub, ledger, (lo, hi) = rng.choice(LEDGERS)
            # round-ish amount
            amount = Decimal(rng.randint(lo, hi)).quantize(Decimal('1'))
            amount = (amount / 10).quantize(Decimal('1')) * 10  # round to nearest 10
            exp_date = earliest + timedelta(days=rng.randint(0, span_days))
            mode = rng.choice(MODES)
            ref = f'{rng.choice(REFS)}-{rng.randint(1000, 9999)}'

            entry = ExpenseEntry(
                company=company,
                group_type=grp,
                sub_category=sub,
                ledger_name=ledger,
                expense_date=exp_date,
                amount=amount,
                payment_mode=mode,
                ref_no=ref,
                narration=f'{TAG} {ledger} for {exp_date:%b %Y}',
                status='APPROVED' if rng.random() < 0.75 else 'SUBMITTED',
                raised_by=raiser,
            )
            # lifecycle: most older entries acknowledged + entered in Tally
            age = (today - exp_date).days
            if age > 20 and rng.random() < 0.8:
                entry.ack_status = 'ENTERED_IN_TALLY'
                entry.acknowledged_by = acker
                entry.acknowledged_at = now
                entry.tally_entered_at = now
                entry.tally_voucher_no = f'JV-{rng.randint(100, 999)}'
            elif rng.random() < 0.5:
                entry.ack_status = 'ACKNOWLEDGED'
                entry.acknowledged_by = acker
                entry.acknowledged_at = now
            else:
                entry.ack_status = 'PENDING_ACK'
            entry.save()

            # Settlement mix: credit mode often unpaid; others fully/partly paid.
            r = rng.random()
            if mode == 'CREDIT':
                pay_fraction = 0.0 if r < 0.55 else (0.5 if r < 0.8 else 1.0)
            else:
                pay_fraction = 1.0 if r < 0.6 else (0.5 if r < 0.85 else 0.0)

            if pay_fraction > 0:
                pay_amt = (amount * Decimal(str(pay_fraction))).quantize(Decimal('0.01'))
                if pay_fraction == 0.5 and rng.random() < 0.5:
                    # split into two part-payments
                    first = (pay_amt / 2).quantize(Decimal('0.01'))
                    self._pay(entry, first, exp_date, rng)
                    self._pay(entry, pay_amt - first, exp_date, rng, extra_days=7)
                else:
                    self._pay(entry, pay_amt, exp_date, rng)
                entry.recompute_paid()
                total_paid += pay_amt

            created += 1
            total_amt += amount

        self.stdout.write(self.style.SUCCESS(
            f'\nSeeded {created} expense entries for {company.legal_name} ({company.company_code}).'))
        self.stdout.write(f'  Total booked    : Rs.{total_amt:,.2f}')
        self.stdout.write(f'  Total settled   : Rs.{total_paid:,.2f}')
        self.stdout.write(f'  Outstanding     : Rs.{total_amt - total_paid:,.2f}')
        self.stdout.write(f'  Date range      : {earliest:%d %b %Y} to {today:%d %b %Y}')
        self.stdout.write(self.style.SUCCESS('Done. Open the Expense Workspace to see it.'))

    def _pay(self, entry, amount, base_date, rng, extra_days=0):
        pay_date = base_date + timedelta(days=rng.randint(1, 25) + extra_days)
        if pay_date > date.today():
            pay_date = date.today()
        mode = entry.payment_mode if entry.payment_mode != 'CREDIT' else 'BANK'
        ExpensePayment.objects.create(
            expense=entry,
            payment_date=pay_date,
            amount=amount,
            mode=mode,
            utr=(f'UTR{rng.randint(10**9, 10**10 - 1)}' if mode == 'BANK' else ''),
            notes=f'{TAG} settlement',
        )
