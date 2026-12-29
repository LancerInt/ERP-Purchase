"""A receipt / bill's vendor must belong to its warehouse's company.

Live case: bill G26-27/0643 + receipt PUR-2026-00012 at warehouse TVP-SS (SS
Biochem) were saved against United Agro's "Gemini packs - Coimbatore" master,
so the bill showed under UNITED AGRO INDUSTRIES. Saving such a pair is refused.

Run:
  python manage.py test purchase.test_vendor_company_guard --verbosity=2
"""
import datetime
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework.test import APIClient

from core.models import Company, Warehouse
from master.models import Vendor
from purchase.models import ReceiptAdvice, VendorBill


class VendorCompanyGuardTests(TestCase):

    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('vcg', 'v@x.com', 'pw')
        cls.ssb = Company.objects.create(legal_name='SS BIOCHEM INDIA PVT LTD', company_code='SSB')
        cls.uai = Company.objects.create(legal_name='UNITED AGRO INDUSTRIES', company_code='UAI')
        cls.tvp_ss = Warehouse.objects.create(name='TVP-SS', warehouse_code='TVPSS', company=cls.ssb,
                                              warehouse_type='FACTORY')
        cls.gemini_ssb = Vendor.objects.create(vendor_name='Gemini Pack - SSB', vendor_code='V-1', company=cls.ssb)
        cls.gemini_uai = Vendor.objects.create(vendor_name='Gemini packs - Coimbatore', vendor_code='U-5',
                                               company=cls.uai)

    def setUp(self):
        self.c = APIClient()
        self.c.force_authenticate(self.user)
        self.ra = ReceiptAdvice.objects.create(vendor=self.gemini_ssb, warehouse=self.tvp_ss, created_by=self.user)

    def test_receipt_cannot_be_saved_with_other_companys_vendor(self):
        r = self.c.patch(f'/api/purchase/receipts/{self.ra.id}/', {'vendor': str(self.gemini_uai.id)}, format='json')
        self.assertEqual(r.status_code, 400, r.content[:300])
        msg = str(r.data['vendor'][0])
        self.assertIn('UNITED AGRO INDUSTRIES', msg)
        self.assertIn('TVP-SS', msg)
        self.ra.refresh_from_db()
        self.assertEqual(self.ra.vendor_id, self.gemini_ssb.id)

    def test_receipt_with_same_company_vendor_saves(self):
        r = self.c.patch(f'/api/purchase/receipts/{self.ra.id}/', {'vendor': str(self.gemini_ssb.id)}, format='json')
        self.assertEqual(r.status_code, 200, r.content[:300])

    def test_unrelated_edit_of_old_mismatched_receipt_is_not_blocked(self):
        old = ReceiptAdvice.objects.create(vendor=self.gemini_uai, warehouse=self.tvp_ss, created_by=self.user)
        r = self.c.patch(f'/api/purchase/receipts/{old.id}/', {'remarks': 'note'}, format='json')
        self.assertEqual(r.status_code, 200, r.content[:300])

    def test_bill_cannot_be_saved_with_other_companys_vendor(self):
        bill = VendorBill.objects.create(vendor=self.gemini_ssb, warehouse=self.tvp_ss,
                                         bill_date=datetime.date(2026, 12, 19), total_amount=Decimal('100'))
        r = self.c.patch(f'/api/purchase/bills/{bill.id}/', {'vendor': str(self.gemini_uai.id)}, format='json')
        self.assertEqual(r.status_code, 400, r.content[:300])
        self.assertIn('UNITED AGRO INDUSTRIES', str(r.data['vendor'][0]))
