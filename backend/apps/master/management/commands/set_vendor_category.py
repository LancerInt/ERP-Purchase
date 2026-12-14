"""Bulk-set Vendor.vendor_type by matching names from an xlsx or text file."""
from django.core.management.base import BaseCommand, CommandError
from core.models import Company
from master.models import Vendor
from master.merge_utils import vkey

_VALID = {c[0] for c in Vendor.VENDOR_TYPE_CHOICES}


def _read_names_xlsx(path):
    import openpyxl
    wb = openpyxl.load_workbook(path, read_only=True)
    ws = wb.active
    names = []
    for i, row in enumerate(ws.iter_rows(values_only=True)):
        if i == 0:
            continue
        val = row[0] if row else None
        if val and str(val).strip():
            names.append(str(val).strip())
    wb.close()
    return names


def _read_names_txt(path):
    with open(path, 'r', encoding='utf-8') as fh:
        lines = [l.strip() for l in fh if l.strip()]
    if lines and lines[0].lower().replace(' ', '').isalpha():
        lines = lines[1:]
    return lines


class Command(BaseCommand):
    help = 'Bulk-set Vendor.vendor_type by matching names via vkey.'

    def add_arguments(self, parser):
        parser.add_argument('--file', dest='file', default='')
        parser.add_argument('--names-file', dest='names_file', default='')
        parser.add_argument('--category', required=True)
        parser.add_argument('--company', default='')
        parser.add_argument('--apply', action='store_true', default=False)
        parser.add_argument('--suggest', action='store_true', default=False)

    def handle(self, *args, **options):
        xlsx = options['file']
        txt = options['names_file']
        cat = options['category']
        company_code = options['company']
        apply = options['apply']
        suggest = options['suggest']

        if cat not in _VALID:
            raise CommandError(f'Invalid category {cat!r}. Valid: {sorted(_VALID)}')
        if not xlsx and not txt:
            raise CommandError('Pass --file (xlsx) or --names-file (txt).')

        if xlsx:
            names = _read_names_xlsx(xlsx)
        else:
            names = _read_names_txt(txt)

        qs = Vendor.objects.filter(is_active=True)
        if company_code:
            try:
                co = Company.objects.get(company_code=company_code)
                qs = qs.filter(company=co)
            except Company.DoesNotExist:
                raise CommandError(f'Company {company_code!r} not found.')

        master_by_key = {}
        for v in qs:
            k = vkey(v.vendor_name)
            if k:
                master_by_key.setdefault(k, []).append(v)

        matched = 0
        suggestions = []
        for name in names:
            k = vkey(name)
            if not k:
                continue
            hits = master_by_key.get(k, [])
            if hits and not suggest:
                for v in hits:
                    if apply:
                        v.vendor_type = [cat]
                        v.save(update_fields=['vendor_type'])
                    matched += 1
                    self.stdout.write(f'  {"SET" if apply else "WOULD SET"}: {v.vendor_code} {v.vendor_name} → [{cat}]')
            elif not hits and suggest:
                from difflib import get_close_matches
                candidates = get_close_matches(name, [v.vendor_name for vs in master_by_key.values() for v in vs], n=3, cutoff=0.5)
                if candidates:
                    suggestions.append((name, candidates))

        if suggest and suggestions:
            self.stdout.write('\n--- SUGGESTIONS (unmatched names with close masters) ---')
            for name, cands in suggestions:
                self.stdout.write(f'  {name}:')
                for c in cands:
                    self.stdout.write(f'    → {c}')

        self.stdout.write(f'\n{"Set" if apply else "Would set"} {matched} vendors to [{cat}].')
