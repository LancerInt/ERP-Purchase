"""Bills list shows the product(s) on each bill, still in one query.

Run:
  python manage.py test purchase.test_bill_list_product --verbosity=2
"""
import datetime
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework.test import APIClient

from core.models import Company, Warehouse
from master.models import Product, Vendor
from purchase.models import VendorBill, VendorBillLine


class BillListProductTests(TestCase):

    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('blp', 'b@x.com', 'pw')
        co = Company.objects.create(legal_name='SSB', company_code='SSB')
        wh = Warehouse.objects.create(name='TVP-SS', warehouse_code='TVPSS', company=co, warehouse_type='FACTORY')
        v = Vendor.objects.create(vendor_name='Supreme Packs', vendor_code='SP', company=co)
        p10 = Product.objects.create(product_name='Carton Box 10 Kg', sku_code='CB10', product_type='GOODS')
        p20 = Product.objects.create(product_name='Carton Box 20 Kg', sku_code='CB20', product_type='GOODS')
        cls.two = VendorBill.objects.create(vendor=v, warehouse=wh, bill_date=datetime.date(2026, 12, 18),
                                            vendor_invoice_no='2627075', total_amount=Decimal('280754'))
        for i, p in enumerate((p10, p20), 1):
            VendorBillLine.objects.create(bill=cls.two, product=p, description=p.product_name,
                                          quantity=Decimal('100'), rate=Decimal('1'), amount=Decimal('100'))
        cls.one = VendorBill.objects.create(vendor=v, warehouse=wh, bill_date=datetime.date(2026, 12, 19),
                                            vendor_invoice_no='2627076', total_amount=Decimal('100'))
        VendorBillLine.objects.create(bill=cls.one, product=p10, description='x',
                                      quantity=Decimal('1'), rate=Decimal('100'), amount=Decimal('100'))
        cls.none = VendorBill.objects.create(vendor=v, warehouse=wh, bill_date=datetime.date(2026, 12, 20),
                                             vendor_invoice_no='X1', total_amount=Decimal('5'))

    def _rows(self):
        c = APIClient()
        c.force_authenticate(self.user)
        r = c.get('/api/purchase/bills/', {'slim': 'list'})
        self.assertEqual(r.status_code, 200, r.content[:300])
        data = r.data.get('results', r.data) if isinstance(r.data, dict) else r.data
        return {str(x['id']): x for x in data}

    def test_product_name_and_count_on_list_rows(self):
        rows = self._rows()
        two, one, none = rows[str(self.two.id)], rows[str(self.one.id)], rows[str(self.none.id)]
        self.assertIn(two['product_name'], ('Carton Box 10 Kg', 'Carton Box 20 Kg'))
        self.assertEqual(two['product_count'], 2)
        self.assertEqual((one['product_name'], one['product_count']), ('Carton Box 10 Kg', 1))
        self.assertEqual((none['product_name'], none['product_count']), ('', 0))

    def test_list_stays_a_fixed_number_of_queries(self):
        c = APIClient()
        c.force_authenticate(self.user)
        c.get('/api/purchase/bills/', {'slim': 'list'})   # warm caches / perms
        from django.db import connection
        from django.test.utils import CaptureQueriesContext
        with CaptureQueriesContext(connection) as before:
            c.get('/api/purchase/bills/', {'slim': 'list'})
        n1 = len(before)
        VendorBill.objects.create(vendor=self.one.vendor, warehouse=self.one.warehouse,
                                  bill_date=datetime.date(2026, 12, 21), vendor_invoice_no='X2',
                                  total_amount=Decimal('1'))
        with CaptureQueriesContext(connection) as after:
            c.get('/api/purchase/bills/', {'slim': 'list'})
        self.assertEqual(len(after), n1)   # one more bill, no extra queries
