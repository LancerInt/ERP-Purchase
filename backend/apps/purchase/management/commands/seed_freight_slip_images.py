"""Attach a generated freight-slip IMAGE to freight advices so the Freight
Workspace's Attachment column has a real picture to show (View → lightbox).

Each slip is drawn from the advice's own data (transporter, advice no, date,
route, amount). Idempotent: an advice that already has a FREIGHT image
attachment is skipped unless --force.

    python manage.py seed_freight_slip_images
    python manage.py seed_freight_slip_images --company COMP01
    python manage.py seed_freight_slip_images --force
"""
from decimal import Decimal
from io import BytesIO

from django.core.files.base import ContentFile
from django.core.management.base import BaseCommand
from django.utils import timezone


def _rup(v):
    try:
        return f"Rs. {Decimal(str(v or 0)):,.2f}"
    except Exception:
        return "Rs. 0.00"


def _font(size, bold=False):
    from PIL import ImageFont
    names = (['arialbd.ttf', 'DejaVuSans-Bold.ttf'] if bold else ['arial.ttf', 'DejaVuSans.ttf'])
    for n in names:
        try:
            return ImageFont.truetype(n, size)
        except Exception:
            continue
    return ImageFont.load_default()


def _draw_slip(fa):
    from PIL import Image, ImageDraw

    W, H = 860, 560
    BRAND = (79, 70, 229)   # indigo
    INK = (31, 41, 55)
    MUTE = (107, 114, 128)
    LINE = (209, 213, 219)

    img = Image.new('RGB', (W, H), 'white')
    d = ImageDraw.Draw(img)
    f_h1 = _font(30, bold=True); f_h2 = _font(18, bold=True)
    f_lbl = _font(14, bold=True); f_txt = _font(14); f_sm = _font(12)

    d.rectangle([0, 0, W, 86], fill=BRAND)
    d.text((34, 26), 'FREIGHT SLIP', font=f_h1, fill='white')
    tpt = fa.transporter.name if fa.transporter_id and fa.transporter else 'Transporter'
    d.text((W - 34, 32), tpt, font=f_h2, fill='white', anchor='ra')

    y = 118
    meta = [
        ('Advice No', fa.advice_no or '-'),
        ('Date', fa.freight_date.strftime('%d-%m-%Y') if fa.freight_date else '-'),
        ('Direction', (fa.freight_type or '').replace('_', ' ').title() or '-'),
        ('Destination', getattr(fa, 'destination_state', '') or '-'),
        ('Lorry No', getattr(fa, 'lorry_no', '') or '-'),
    ]
    for lbl, val in meta:
        d.text((40, y), lbl, font=f_sm, fill=MUTE)
        d.text((300, y), str(val), font=f_lbl, fill=INK)
        y += 32

    y += 10
    d.line([40, y, W - 40, y], fill=LINE, width=2); y += 20
    base = getattr(fa, 'base_amount', 0) or 0
    payable = getattr(fa, 'payable_amount', 0) or base
    rows = [('Base freight', base), ('Loading / Unloading', (getattr(fa, 'loading_wages_amount', 0) or 0) + (getattr(fa, 'unloading_wages_amount', 0) or 0))]
    for lbl, val in rows:
        d.text((40, y), lbl, font=f_txt, fill=MUTE)
        d.text((W - 40, y), _rup(val), font=f_txt, fill=INK, anchor='ra'); y += 30
    d.line([W - 420, y, W - 40, y], fill=LINE, width=1); y += 14
    d.rectangle([W - 420, y - 4, W - 40, y + 34], fill=(238, 242, 255))
    d.text((W - 412, y), 'FREIGHT PAYABLE', font=f_lbl, fill=BRAND)
    d.text((W - 48, y), _rup(payable), font=f_lbl, fill=BRAND, anchor='ra')

    d.line([40, H - 70, W - 40, H - 70], fill=LINE, width=1)
    d.text((40, H - 54), 'System-generated sample freight slip for the attachment viewer.', font=f_sm, fill=MUTE)
    d.text((40, H - 32), 'Authorised Signatory', font=f_txt, fill=INK)

    buf = BytesIO()
    img.save(buf, format='PNG', optimize=True)
    return buf.getvalue()


class Command(BaseCommand):
    help = 'Attach a generated freight-slip image to freight advices.'

    def add_arguments(self, p):
        p.add_argument('--company', default='')
        p.add_argument('--force', action='store_true')

    def handle(self, *args, **o):
        from purchase.models import FreightAdviceInbound, PurchaseAttachment

        qs = (FreightAdviceInbound.objects.filter(is_active=True)
              .exclude(status='CANCELLED').select_related('transporter'))
        w = self.stdout.write
        made = skipped = 0
        for fa in qs:
            if o['company']:
                tpt = fa.transporter
                if not (tpt and str(getattr(tpt, 'company_id', '')) and
                        tpt.company and tpt.company.company_code == o['company']):
                    continue
            has_img = PurchaseAttachment.objects.filter(
                module='FREIGHT', record_id=fa.id, file_type__istartswith='image/').exists()
            if has_img and not o['force']:
                skipped += 1
                continue
            try:
                data = _draw_slip(fa)
            except Exception as e:
                w(self.style.ERROR(f'  ! {fa.advice_no}: {e}'))
                continue
            name = f'freight-slip-{fa.advice_no or fa.id}.png'
            att = PurchaseAttachment(
                module='FREIGHT', record_id=fa.id, category='GENERAL',
                file_name=name, file_type='image/png', file_size=len(data))
            att.file.save(name, ContentFile(data), save=False)
            att.file_size = len(data)
            att.save()
            made += 1

        w(self.style.SUCCESS(
            f'Done {timezone.localtime():%H:%M:%S} — {made} slip image(s) attached, {skipped} already had one.'))
