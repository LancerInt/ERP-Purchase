"""Create Transporter masters from a names list, deduped by vkey."""
import re
import uuid
from django.core.management.base import BaseCommand, CommandError
from core.models import Company
from master.models import Transporter
from master.merge_utils import vkey


def _tkey(s):
    """Tighter key for transport dedup: vkey with ALL spaces removed."""
    return vkey(s).replace(' ', '')


def _next_code():
    return f'TPT-{uuid.uuid4().hex[:8].upper()}'


class Command(BaseCommand):
    help = 'Create Transporter masters from a names list, deduped by vkey.'

    def add_arguments(self, parser):
        parser.add_argument('--names-file', dest='names_file', required=True)
        parser.add_argument('--company', required=True)
        parser.add_argument('--apply', action='store_true', default=False)

    def handle(self, *args, **options):
        path = options['names_file']
        company_code = options['company']
        apply = options['apply']

        if company_code == 'ALL':
            companies = list(Company.objects.all())
        else:
            try:
                companies = [Company.objects.get(company_code=company_code)]
            except Company.DoesNotExist:
                raise CommandError(f'Company {company_code!r} not found.')

        with open(path, 'r', encoding='utf-8') as fh:
            raw_names = [line.strip() for line in fh if line.strip()]

        seen_keys = set()
        clean = []
        for name in raw_names:
            if not name or not name.isprintable():
                continue
            k = _tkey(name)
            if not k or k in seen_keys:
                continue
            seen_keys.add(k)
            clean.append(name)

        created = 0
        for co in companies:
            existing_keys = {_tkey(t.name) for t in Transporter.objects.filter(company=co)}
            for name in clean:
                k = _tkey(name)
                if k in existing_keys:
                    self.stdout.write(f'  SKIP (exists): {name} [{co.company_code}]')
                    continue
                if apply:
                    Transporter.objects.create(
                        transporter_code=_next_code(),
                        company=co, name=name,
                    )
                    existing_keys.add(k)
                    created += 1
                self.stdout.write(f'  {"CREATE" if apply else "WOULD CREATE"}: {name} [{co.company_code}]')

        self.stdout.write(f'\n{"Created" if apply else "Would create"} {created} transporters.')
