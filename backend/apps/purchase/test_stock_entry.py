"""Daily stock entry screen (factory floor): several items in one go, all or nothing."""
import datetime
from decimal import Decimal
from unittest import mock

from django.contrib.auth.models import User
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from core.models import Company, Warehouse
from inventory.models import OpeningStock, StockIssue
from master.models import Product

D = Decimal
TODAY = timezone.localdate()
OPEN = TODAY - datetime.timedelta(days=5)
URL = '/api/purchase/stock/entry/'


class StockEntryTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('store', 's@e.com', 'pw12345')
        cls.other = User.objects.create_superuser('store2', 's2@e.com', 'pw12345')
        cls.co = Company.objects.create(company_code='SSB-002', legal_name='SS Biochem', trade_name='SS Biochem')
        cls.wh = Warehouse.objects.create(company=cls.co, warehouse_code='W-TVP-002', name='TVP-SS')
        cls.wh2 = Warehouse.objects.create(company=cls.co, warehouse_code='W-NKP-002', name='NKP-SS')
        cls.naga = Product.objects.create(product_name='Container Naga 100 ml', sku_code='PM-TVP-0003')
        cls.cap = Product.objects.create(product_name='Caps Outer Red', sku_code='PM-TVP-0200')
        OpeningStock.objects.create(product=cls.naga, warehouse=cls.wh, as_of_date=OPEN, quantity=D('1000'))
        OpeningStock.objects.create(product=cls.cap, warehouse=cls.wh, as_of_date=OPEN, quantity=D('300'))

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def post(self, lines, mtype='USAGE', day=TODAY, user=None, **extra):
        c = self.client
        if user:
            c = APIClient()
            c.force_authenticate(user)
        body = {'warehouse': str(self.wh.id), 'date': day.isoformat(), 'movement_type': mtype,
                'lines': [{'product': str(p.id), 'quantity': str(q)} for p, q in lines], **extra}
        return c.post(URL, body, format='json')

    def test_screen_lists_items_with_stock_in_hand(self):
        r = self.client.get(URL, {'warehouse': str(self.wh.id)})
        self.assertEqual(r.status_code, 200, r.content[:300])
        items = {i['product']: i for i in r.data['items']}
        self.assertEqual(D(items['Container Naga 100 ml']['on_hand']), D('1000'))
        self.assertEqual(items['Container Naga 100 ml']['opening_date'], OPEN.isoformat())
        self.assertEqual({w['name'] for w in r.data['warehouses']}, {'TVP-SS', 'NKP-SS'})

    def test_several_items_saved_together(self):
        r = self.post([(self.naga, 500), (self.cap, 100)], reference='Batch 028')
        self.assertEqual(r.status_code, 201, r.content[:300])
        self.assertEqual(r.data['saved'], 2)
        si = StockIssue.objects.get(product=self.naga)
        self.assertEqual((si.reference, si.created_by, si.movement_type), ('Batch 028', self.user, 'USAGE'))
        today = self.client.get(URL, {'warehouse': str(self.wh.id)}).data
        self.assertEqual(len(today['entries']), 2)
        self.assertTrue(all(e['can_undo'] for e in today['entries']))
        self.assertEqual(D({i['product']: i for i in today['items']}['Container Naga 100 ml']['on_hand']), D('500'))

    def test_one_bad_line_saves_nothing(self):
        r = self.post([(self.naga, 500), (self.cap, 301)])
        self.assertEqual(r.status_code, 409)
        self.assertEqual([e['line'] for e in r.data['errors']], [1])
        self.assertIn('only 300 in stock', r.data['errors'][0]['message'])
        self.assertEqual(StockIssue.objects.count(), 0)

    def test_same_item_twice_in_one_entry_is_added_up(self):
        r = self.post([(self.cap, 200), (self.cap, 150)])
        self.assertEqual(r.status_code, 409)
        self.assertIn('350 cannot go out', r.data['errors'][0]['message'])

    def test_damage_needs_reason_and_return_adds(self):
        self.assertEqual(self.post([(self.cap, 5)], mtype='DAMAGE').status_code, 400)
        self.assertEqual(self.post([(self.cap, 5)], mtype='DAMAGE', note='Cracked').status_code, 201)
        self.assertEqual(self.post([(self.cap, 20)], mtype='RETURN', reference='Batch 028').status_code, 201)
        items = {i['product']: i for i in self.client.get(URL, {'warehouse': str(self.wh.id)}).data['items']}
        self.assertEqual(D(items['Caps Outer Red']['on_hand']), D('315'))

    def test_opening_day_future_and_empty_are_refused(self):
        r = self.post([(self.naga, 1)], day=OPEN)
        self.assertEqual(r.status_code, 400)
        self.assertIn('opening stock is as on', r.data['errors'][0]['message'])
        self.assertEqual(self.post([(self.naga, 1)], day=TODAY + datetime.timedelta(days=1)).status_code, 400)
        self.assertEqual(self.post([]).status_code, 400)
        self.assertEqual(self.post([(self.naga, 0)]).status_code, 400)

    def test_only_assigned_warehouses(self):
        with mock.patch('core.mixins._user_allowed_warehouse_ids', return_value={self.wh2.id}):
            r = self.client.get(URL)
            self.assertEqual([w['name'] for w in r.data['warehouses']], ['NKP-SS'])
            self.assertEqual(self.post([(self.naga, 1)]).status_code, 400)   # TVP-SS is not theirs

    def test_undo_own_entry_today_only(self):
        mine = self.post([(self.naga, 100)]).data['entries'][0]['id']
        theirs = self.post([(self.cap, 10)], user=self.other).data['entries'][0]['id']
        self.assertEqual(self.client.delete(f'{URL}{theirs}/').status_code, 403)
        self.assertEqual(self.client.delete(f'{URL}{mine}/').status_code, 204)
        self.assertFalse(StockIssue.objects.filter(id=mine).exists())

    def test_voice_translate_endpoint_is_connected(self):
        with mock.patch('purchase.speech_translate.translate_to_english',
                        return_value={'status': 'success', 'translated_text': 'Cracked while unloading'}) as tr:
            r = self.client.post('/api/purchase/speech/translate/',
                                 {'text': 'இறக்கும்போது உடைந்தது', 'source_language': 'Tamil'}, format='json')
        self.assertEqual(r.status_code, 200, r.content[:200])
        self.assertEqual(r.data['translated_text'], 'Cracked while unloading')
        tr.assert_called_once_with('இறக்கும்போது உடைந்தது', 'Tamil')
        anon = APIClient().post('/api/purchase/speech/translate/', {'text': 'x'}, format='json')
        self.assertEqual(anon.status_code, 401)

    def test_undo_return_cannot_break_stock(self):
        ret = self.post([(self.cap, 50)], mtype='RETURN').data['entries'][0]['id']
        self.assertEqual(self.post([(self.cap, 350)]).status_code, 201)   # uses the returned 50
        r = self.client.delete(f'{URL}{ret}/')
        self.assertEqual(r.status_code, 409)
        self.assertTrue(StockIssue.objects.filter(id=ret).exists())
