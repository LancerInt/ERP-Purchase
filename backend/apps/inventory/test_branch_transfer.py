"""Branch Transfer document — warehouse-to-warehouse goods transfer.

Proves:
  * create with goods lines; transfer_no auto-mints BT-YYYY-NNNN; starts DRAFT
  * total_value = Σ line qty×rate
  * dispatch (DRAFT -> IN_TRANSIT) creates a Local Freight movement carrying the
    from/to warehouses + transfer no
  * only a Draft can be dispatched; only In-Transit can be received
  * confirm-receipt (IN_TRANSIT -> RECEIVED) stamps received_by
"""
import datetime
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework.test import APIClient

from core.models import Company, Warehouse
from master.models import Product
from inventory.models import StockTransferDC
from purchase.models import LocalFreight

TODAY = datetime.date.today()


class BranchTransferTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.co = Company.objects.create(company_code='COMP01', legal_name='SS Biochem', trade_name='SS Biochem')
        cls.wh_a = Warehouse.objects.create(warehouse_code='WA', company=cls.co, name='SS Biochem WH')
        cls.wh_b = Warehouse.objects.create(warehouse_code='WB', company=cls.co, name='United Agro WH')
        cls.prod = Product.objects.create(product_name='Maize (Yellow)', sku_code='MZ-1')
        cls.user = User.objects.create_superuser('bt', 'b@x.com', 'pw')

    def setUp(self):
        self.c = APIClient()
        self.c.force_authenticate(self.user)

    def _create(self, **over):
        body = {
            'transfer_date': str(TODAY),
            'company': str(self.co.id),
            'from_warehouse': str(self.wh_a.id),
            'to_warehouse': str(self.wh_b.id),
            'freight_ref': 'FR/5521', 'lorry_no': 'TN-66-L-2604',
            'lines': [
                {'product': str(self.prod.id), 'quantity': '420', 'uom': 'MT', 'rate': '100'},
                {'product_name': 'Packing bags', 'quantity': '1200', 'uom': 'NOS', 'rate': '5'},
            ],
        }
        body.update(over)
        return self.c.post('/api/inventory/branch-transfers/', body, format='json')

    def test_create_with_lines(self):
        r = self._create()
        self.assertEqual(r.status_code, 201, r.content)
        d = r.json()
        self.assertTrue(d['transfer_no'].startswith('BT-'))
        self.assertEqual(d['status'], 'DRAFT')
        self.assertEqual(len(d['lines']), 2)
        # 420*100 + 1200*5 = 42000 + 6000 = 48000
        self.assertEqual(Decimal(d['total_value']), Decimal('48000'))

    def test_transfer_no_sequential(self):
        a = self._create().json()['transfer_no']
        b = self._create().json()['transfer_no']
        self.assertEqual(int(a.split('-')[-1]) + 1, int(b.split('-')[-1]))

    def test_dispatch_creates_local_freight(self):
        tid = self._create().json()['id']
        before = LocalFreight.objects.count()
        r = self.c.post(f'/api/inventory/branch-transfers/{tid}/dispatch/')
        self.assertEqual(r.status_code, 200, r.content)
        d = r.json()
        self.assertEqual(d['status'], 'IN_TRANSIT')
        self.assertTrue(d['local_freight'])            # freight linked
        self.assertTrue(d['local_freight_no'].startswith('LF-'))
        self.assertEqual(LocalFreight.objects.count(), before + 1)
        lf = LocalFreight.objects.get(pk=d['local_freight'])
        self.assertEqual(lf.dc_from, 'SS Biochem WH')
        self.assertEqual(lf.dc_to, 'United Agro WH')
        self.assertEqual(lf.dc_no, d['transfer_no'])

    def test_cannot_dispatch_twice(self):
        tid = self._create().json()['id']
        self.c.post(f'/api/inventory/branch-transfers/{tid}/dispatch/')
        r = self.c.post(f'/api/inventory/branch-transfers/{tid}/dispatch/')
        self.assertEqual(r.status_code, 400, r.content)

    def test_confirm_receipt(self):
        tid = self._create().json()['id']
        self.c.post(f'/api/inventory/branch-transfers/{tid}/dispatch/')
        r = self.c.post(f'/api/inventory/branch-transfers/{tid}/confirm-receipt/',
                        {'received_by': 'Store — United Agro'}, format='json')
        self.assertEqual(r.status_code, 200, r.content)
        d = r.json()
        self.assertEqual(d['status'], 'RECEIVED')
        self.assertEqual(d['received_by'], 'Store — United Agro')

    def test_cannot_receive_before_dispatch(self):
        tid = self._create().json()['id']  # still DRAFT
        r = self.c.post(f'/api/inventory/branch-transfers/{tid}/confirm-receipt/', {}, format='json')
        self.assertEqual(r.status_code, 400, r.content)

    def test_list_scopes_by_company(self):
        self._create()
        other = Company.objects.create(company_code='COMP02', legal_name='United Agro', trade_name='United Agro')
        r = self.c.get(f'/api/inventory/branch-transfers/?company={self.co.id}')
        self.assertEqual(r.status_code, 200, r.content)
        rows = r.json() if isinstance(r.json(), list) else r.json().get('results', [])
        self.assertTrue(all(x['company'] == str(self.co.id) for x in rows))
        r2 = self.c.get(f'/api/inventory/branch-transfers/?company={other.id}')
        rows2 = r2.json() if isinstance(r2.json(), list) else r2.json().get('results', [])
        self.assertEqual(len(rows2), 0)
