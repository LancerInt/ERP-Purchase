"""Bulk-assign TVP factory products to their correct warehouses.

Matches by product name against the factory Excel data rather than
relying on fragile SKU sequence numbers.
"""
from django.core.management.base import BaseCommand
from django.db import transaction

from master.models import Product
from core.models import Warehouse


# UAI product names (from factory Excel sections "TVP ROTARY-UNITED" and "UAI")
UAI_NAMES = {
    # Raw Material — TVP ROTARY-UNITED section
    'NEEM FRUIT', 'FRUIT SHELL', 'FRUIT HUSK', 'CDOC', 'PLAM DOC',
    'TN KERNAL', 'OS KERNAL', 'WB SPK', 'ATB SPK', 'MS CURED',
    'Neem Sludge', 'BROKEN KERNEL',
    # Bulk — BULK PRODUCTION IN UAI
    'NEEM CAKE - Bulk', 'KERNEL NEEM CAKE - Bulk', 'KERNEL NEEM OIL - Bulk',
    # Finished Goods — UAI section
    'PLAIN NEEM CAKE', 'SPIC NEEM CAKE FLACKS',
    'SUBHAM NEEM CAKE', 'SUBHAM NEEM CAKE - FG',
}

# BTPL product names (from factory Excel "BTPL" section)
BTPL_NAMES = {
    'RALLI NEEM 300PPM', 'RALLI NEEM 1500 PPM', 'RALLI NEEM PLUS',
}


class Command(BaseCommand):
    help = 'Assign TVP-SS / TVP-UAI / TVP-BTPL warehouses to imported products'

    @transaction.atomic
    def handle(self, *args, **options):
        try:
            wh_ss = Warehouse.objects.get(warehouse_code='W-TVP-002')
        except Warehouse.DoesNotExist:
            wh_ss = Warehouse.objects.filter(name__icontains='TVP-SS').first()

        try:
            wh_uai = Warehouse.objects.get(warehouse_code='W-TVP-001')
        except Warehouse.DoesNotExist:
            wh_uai = Warehouse.objects.filter(name__icontains='TVP-UAI').first()

        try:
            wh_btpl = Warehouse.objects.get(warehouse_code='W-TVP-003')
        except Warehouse.DoesNotExist:
            wh_btpl = Warehouse.objects.filter(name__icontains='TVP-BTPL').first()

        if not wh_ss or not wh_uai:
            self.stderr.write('Could not find TVP-SS or TVP-UAI warehouses.')
            return

        self.stdout.write(f'TVP-SS:   {wh_ss.warehouse_code} — {wh_ss.name}')
        self.stdout.write(f'TVP-UAI:  {wh_uai.warehouse_code} — {wh_uai.name}')
        if wh_btpl:
            self.stdout.write(f'TVP-BTPL: {wh_btpl.warehouse_code} — {wh_btpl.name}')

        # Case-insensitive lookup sets
        uai_lower = {n.lower() for n in UAI_NAMES}
        btpl_lower = {n.lower() for n in BTPL_NAMES}

        tvp_products = Product.objects.filter(
            sku_code__regex=r'^(PM|RM|FG|BK)-TVP-',
            is_active=True,
        )

        ss_count = 0
        uai_count = 0
        btpl_count = 0
        skipped = 0

        for p in tvp_products:
            name_lower = p.product_name.strip().lower()

            if name_lower in uai_lower:
                wh = wh_uai
            elif name_lower in btpl_lower and wh_btpl:
                wh = wh_btpl
            else:
                wh = wh_ss

            p.warehouse = wh
            p.save(update_fields=['warehouse', 'updated_at'])
            p.warehouses.add(wh)

            if wh == wh_uai:
                uai_count += 1
            elif wh == wh_btpl:
                btpl_count += 1
            else:
                ss_count += 1

        total = ss_count + uai_count + btpl_count
        self.stdout.write(self.style.SUCCESS(
            f'Done! {total} products updated — '
            f'TVP-SS: {ss_count}, TVP-UAI: {uai_count}, TVP-BTPL: {btpl_count}'
        ))
