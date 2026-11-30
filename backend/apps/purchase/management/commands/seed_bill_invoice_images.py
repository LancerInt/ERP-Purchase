"""Attach a generated invoice IMAGE to vendor bills so the Bill quick-view's
image viewer has a real picture to show (thumbnail + full-size lightbox).

Each image is drawn from the bill's OWN data — vendor, invoice no, date, line
items and totals — so it reads like that bill's actual invoice, not a stock
placeholder. Idempotent: a bill that already has a BILL image attachment is
skipped, so re-running never duplicates.

    python manage.py seed_bill_invoice_images                 # all active bills
    python manage.py seed_bill_invoice_images --company SSB-002
    python manage.py seed_bill_invoice_images --limit 20
    python manage.py seed_bill_invoice_images --overdue        # only overdue bills
    python manage.py seed_bill_invoice_images --force          # re-draw even if present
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
    """Best-effort TrueType font; falls back to PIL's bitmap default."""
    from PIL import ImageFont
    names = ([
        'arialbd.ttf', 'DejaVuSans-Bold.ttf',
    ] if bold else [
        'arial.ttf', 'DejaVuSans.ttf',
    ])
    for n in names:
        try:
            return ImageFont.truetype(n, size)
        except Exception:
            continue
    return ImageFont.load_default()


def _draw_invoice(bill):
    """Render a simple but realistic A4-ish invoice PNG for one bill."""
    from PIL import Image, ImageDraw

    W, H = 900, 1180
    BRAND = (29, 107, 92)      # SS Biochem teal
    INK = (31, 41, 55)
    MUTE = (107, 114, 128)
    LINE = (209, 213, 219)

    img = Image.new('RGB', (W, H), 'white')
    d = ImageDraw.Draw(img)

    f_h1 = _font(34, bold=True)
    f_h2 = _font(20, bold=True)
    f_lbl = _font(15, bold=True)
    f_txt = _font(15)
    f_sm = _font(13)

    # Header band
    d.rectangle([0, 0, W, 96], fill=BRAND)
    d.text((40, 26), 'TAX INVOICE', font=f_h1, fill='white')
    company = getattr(getattr(bill.vendor, 'company', None), 'trade_name', None) \
        or getattr(getattr(bill.vendor, 'company', None), 'legal_name', '') or ''
    d.text((W - 40, 36), company, font=f_h2, fill='white', anchor='ra')

    y = 128
    # Vendor (supplier) block
    d.text((40, y), 'SUPPLIER', font=f_sm, fill=MUTE)
    d.text((40, y + 20), bill.vendor.vendor_name or '-', font=f_h2, fill=INK)
    gstin = getattr(bill.vendor, 'gstin', '') or ''
    if gstin:
        d.text((40, y + 50), f'GSTIN: {gstin}', font=f_sm, fill=MUTE)

    # Invoice meta block (right)
    meta = [
        ('Invoice No', bill.vendor_invoice_no or bill.bill_no or '-'),
        ('ERP No', bill.bill_no or '-'),
        ('Date', bill.bill_date.strftime('%d-%m-%Y') if bill.bill_date else '-'),
        ('Due Date', bill.due_date.strftime('%d-%m-%Y') if bill.due_date else '-'),
    ]
    my = y
    for lbl, val in meta:
        d.text((W - 300, my), lbl, font=f_sm, fill=MUTE)
        d.text((W - 40, my), str(val), font=f_lbl, fill=INK, anchor='ra')
        my += 26

    y = 250
    d.line([40, y, W - 40, y], fill=LINE, width=2)

    # Line-items table
    y += 20
    cols = [(40, 'ITEM'), (470, 'QTY'), (600, 'RATE'), (W - 40, 'AMOUNT')]
    for x, t in cols:
        anchor = 'ra' if t in ('AMOUNT', 'RATE', 'QTY') else 'la'
        d.text((x, y), t, font=f_lbl, fill=BRAND, anchor=anchor)
    y += 26
    d.line([40, y, W - 40, y], fill=LINE, width=1)
    y += 12

    lines = list(bill.bill_lines.all()[:12]) if hasattr(bill, 'bill_lines') else []
    if not lines:
        d.text((40, y), (getattr(bill, 'description', '') or 'As per invoice'),
               font=f_txt, fill=INK)
        d.text((W - 40, y), _rup(bill.subtotal or bill.total_amount),
               font=f_txt, fill=INK, anchor='ra')
        y += 30
    for ln in lines:
        name = (getattr(ln, 'item_name', None) or getattr(ln, 'product_name', None)
                or getattr(ln, 'description', None) or 'Item')
        qty = getattr(ln, 'quantity', None)
        uom = getattr(ln, 'uom', '') or ''
        rate = getattr(ln, 'rate', None)
        amt = getattr(ln, 'amount', None)
        d.text((40, y), str(name)[:44], font=f_txt, fill=INK)
        d.text((470, y), (f'{qty} {uom}'.strip() if qty is not None else '-'),
               font=f_sm, fill=MUTE, anchor='ra')
        d.text((600, y), (_rup(rate) if rate is not None else '-'),
               font=f_sm, fill=MUTE, anchor='ra')
        d.text((W - 40, y), (_rup(amt) if amt is not None else '-'),
               font=f_txt, fill=INK, anchor='ra')
        y += 30

    # Totals box
    y = max(y + 20, 760)
    d.line([W - 420, y, W - 40, y], fill=LINE, width=1)
    y += 14
    rows = [
        ('Taxable Value', bill.subtotal),
        ('GST', bill.tax_amount),
    ]
    if getattr(bill, 'other_charges', 0):
        rows.append(('Freight / Other', bill.other_charges))
    for lbl, val in rows:
        d.text((W - 420, y), lbl, font=f_txt, fill=MUTE)
        d.text((W - 40, y), _rup(val), font=f_txt, fill=INK, anchor='ra')
        y += 28
    d.line([W - 420, y, W - 40, y], fill=LINE, width=1)
    y += 14
    d.rectangle([W - 420, y - 4, W - 40, y + 34], fill=(240, 253, 250))
    d.text((W - 412, y), 'INVOICE TOTAL', font=f_lbl, fill=BRAND)
    d.text((W - 48, y), _rup(bill.total_amount), font=f_lbl, fill=BRAND, anchor='ra')

    # Footer
    d.line([40, H - 90, W - 40, H - 90], fill=LINE, width=1)
    d.text((40, H - 72), 'This is a system-generated sample invoice image for '
           'demonstration of the attachment viewer.', font=f_sm, fill=MUTE)
    d.text((40, H - 48), 'Authorised Signatory', font=f_txt, fill=INK)

    buf = BytesIO()
    img.save(buf, format='PNG', optimize=True)
    return buf.getvalue()


class Command(BaseCommand):
    help = "Attach a generated invoice image to vendor bills (for the quick-view image viewer)."

    def add_arguments(self, p):
        p.add_argument('--company', default='', help='Limit to a company_code.')
        p.add_argument('--limit', type=int, default=0, help='Max number of bills.')
        p.add_argument('--overdue', action='store_true', help='Only not-fully-paid bills.')
        p.add_argument('--force', action='store_true',
                       help='Re-draw even if a BILL image attachment exists.')

    def handle(self, *args, **o):
        from purchase.models import VendorBill, PurchaseAttachment

        qs = VendorBill.objects.filter(is_active=True).exclude(status='CANCELLED') \
            .select_related('vendor', 'vendor__company').order_by('-bill_date')
        if o['company']:
            qs = qs.filter(vendor__company__company_code=o['company'])
        if o['overdue']:
            qs = qs.exclude(status='PAID')
        if o['limit']:
            qs = qs[:o['limit']]

        w = self.stdout.write
        made = skipped = 0
        for bill in qs:
            has_img = PurchaseAttachment.objects.filter(
                module='BILL', record_id=bill.id,
                file_type__istartswith='image/').exists()
            if has_img and not o['force']:
                skipped += 1
                continue
            try:
                data = _draw_invoice(bill)
            except Exception as e:  # pragma: no cover - drawing should not fail
                w(self.style.ERROR(f'  ! {bill.bill_no}: {e}'))
                continue
            name = f'invoice-{(bill.vendor_invoice_no or bill.bill_no or bill.id)}.png'
            att = PurchaseAttachment(
                module='BILL', record_id=bill.id, category='GENERAL',
                file_name=name, file_type='image/png', file_size=len(data),
            )
            att.file.save(name, ContentFile(data), save=False)
            att.file_size = len(data)
            att.save()
            made += 1
            w(f'  + {bill.bill_no}  ({bill.vendor.vendor_name})  {len(data)//1024} KB')

        w(self.style.SUCCESS(
            f'Done at {timezone.localtime():%H:%M:%S} — {made} image(s) attached, '
            f'{skipped} already had one.'))
