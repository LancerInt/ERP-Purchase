"""Seed realistic freight data so the Freight Workspace shows meaningful numbers
in every section (By Type, Routes, Ageing, RCM/GTA, TDS 194C, MSME, Payment
Efficiency).

Adds a spread of transporters (MSME / GTA / constitution variety) and inbound
freight advices across Inward / Local / Outward, with destination states, due
dates, partial payments and some overdue — for both demo companies.

Idempotent: advices are keyed by advice_no, transporters by (company, name);
re-running updates in place and never duplicates.

    python manage.py seed_freight_demo
    python manage.py seed_freight_demo --company COMP01
    python manage.py seed_freight_demo --clear     # remove seeded rows first
"""
import datetime
from decimal import Decimal

from django.core.management.base import BaseCommand
from django.utils import timezone


TODAY = datetime.date.today()


def _d(v):
    return Decimal(str(v))


# (name, code, gta, msme, constitution)
TRANSPORTERS = [
    ('Balamurugan Transport', 'TPT-D01', True, True, 'INDIVIDUAL'),
    ('VRL Logistics', 'TPT-D02', True, False, 'COMPANY'),
    ('TCI Freight', 'TPT-D03', True, False, 'COMPANY'),
    ('Sri Lakshmi Lorries', 'TPT-D04', False, True, 'INDIVIDUAL'),
    ('KPN Roadways', 'TPT-D05', True, True, 'INDIVIDUAL'),
    ('Sri Balaji Transports', 'TPT-D06', True, False, 'INDIVIDUAL'),
    ('Namakkal Carriers', 'TPT-D07', True, True, 'INDIVIDUAL'),
]

# (advice_suffix, tpt_index, ftype, direction, state, base, paid_frac, due_offset_days)
# ftype LINEHAUL=inward/outward, LOCAL_DRAYAGE=local. due_offset: +future / -overdue
ADVICES = [
    ('A01', 0, 'LINEHAUL', 'INBOUND', 'Tamil Nadu', 185040, 0.6, -12),
    ('A02', 0, 'LINEHAUL', 'INBOUND', 'Tamil Nadu', 154000, 1.0, 5),
    ('A03', 1, 'LINEHAUL', 'INBOUND', 'Karnataka', 240000, 0.5, -40),
    ('A04', 2, 'LINEHAUL', 'INBOUND', 'Andhra Pradesh', 198500, 1.0, 8),
    ('A05', 3, 'LOCAL_DRAYAGE', 'INBOUND', 'Tamil Nadu', 26400, 0.0, 3),
    ('A06', 3, 'LOCAL_DRAYAGE', 'INBOUND', 'Tamil Nadu', 31800, 1.0, 12),
    ('A07', 4, 'LINEHAUL', 'INBOUND', 'Kerala', 112000, 0.4, 6),
    ('A08', 4, 'LINEHAUL', 'OUTBOUND', 'Karnataka', 98000, 0.0, 20),
    ('A09', 0, 'LINEHAUL', 'OUTBOUND', 'Maharashtra', 146000, 1.0, -70),
    ('A10', 5, 'LINEHAUL', 'INBOUND', 'Tamil Nadu', 88000, 0.7, -25),
    ('A11', 6, 'LOCAL_DRAYAGE', 'INBOUND', 'Tamil Nadu', 18600, 0.0, 2),
    ('A12', 1, 'LINEHAUL', 'INBOUND', 'Karnataka', 172000, 1.0, 15),
]


class Command(BaseCommand):
    help = 'Seed realistic freight advices + transporters for the Freight Workspace.'

    def add_arguments(self, p):
        p.add_argument('--company', default='', help='Limit to a company_code (default: both).')
        p.add_argument('--clear', action='store_true', help='Delete previously seeded rows first.')

    def handle(self, *args, **o):
        from core.models import Company
        from master.models import Transporter
        from purchase.models import FreightAdviceInbound

        w = self.stdout.write
        companies = Company.objects.all()
        if o['company']:
            companies = companies.filter(company_code=o['company'])
        companies = list(companies)
        if not companies:
            w(self.style.ERROR('No matching company.'))
            return

        if o['clear']:
            n = FreightAdviceInbound.objects.filter(advice_no__startswith='FWD-').delete()[0]
            w(f'Cleared {n} seeded advices.')

        fy = TODAY.year if TODAY.month >= 4 else TODAY.year - 1
        made_t = made_a = 0

        for ci, company in enumerate(companies):
            # transporters
            tmap = {}
            for name, code, gta, msme, const in TRANSPORTERS:
                t, created = Transporter.objects.get_or_create(
                    company=company, name=name,
                    defaults={'transporter_code': f'{code}-{company.company_code}'},
                )
                t.is_gta = gta
                t.is_msme = msme
                t.constitution = const
                t.has_194c_declaration = (const == 'INDIVIDUAL')
                t.save()
                tmap[name] = t
                if created:
                    made_t += 1

            tlist = [tmap[row[0]] for row in TRANSPORTERS]

            for suf, ti, ftype, direction, state, base, paidfrac, due_off in ADVICES:
                tpt = tlist[ti % len(tlist)]
                advice_no = f'FWD-{company.company_code}-{suf}'
                base_d = _d(base)
                paid_d = (base_d * _d(paidfrac)).quantize(Decimal('0.01'))
                bal = base_d - paid_d
                freight_date = TODAY - datetime.timedelta(days=max(1, 30 - int(suf[1:]) * 2))
                due_date = TODAY + datetime.timedelta(days=due_off)
                approved_at = None
                if paid_d > 0:
                    approved_at = timezone.make_aware(
                        datetime.datetime.combine(freight_date + datetime.timedelta(days=14 + (ti % 10)),
                                                  datetime.time(10, 0)))
                defaults = dict(
                    transporter=tpt, freight_source='SEPARATE_SLIP',
                    direction=direction, freight_type=ftype,
                    base_amount=base_d, payable_amount=base_d,
                    total_paid=paid_d, balance=bal,
                    status='PAID' if bal == 0 else 'APPROVED',
                    destination_state=state, freight_date=freight_date,
                    expected_arrival_date=due_date, approved_at=approved_at,
                    created_date=freight_date,
                )
                obj, created = FreightAdviceInbound.objects.update_or_create(
                    advice_no=advice_no, defaults=defaults)
                made_a += 1

        w(self.style.SUCCESS(
            f'Done {timezone.localtime():%H:%M:%S} — {made_a} advices, {made_t} new transporters '
            f'across {len(companies)} company(ies).'))
