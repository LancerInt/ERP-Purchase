"""Server side of the offline PWA's outbox replay.

  * Idempotency-Key — the same key twice creates ONE record; the second call
    is the stored answer (Idempotent-Replayed: true). A different payload under
    the same key is 422; no header keeps today's behaviour; anonymous calls are
    401 and leave no record; old records are purged; an abandoned in-flight
    record is taken over.
  * client id — a create may carry its own UUID `id` (records made offline);
    an id that already exists is 409; a non-UUID is 400.
  * X-If-Updated-At — a replayed PATCH is 409 when the row changed meanwhile,
    200 when current, and online edits without the header are untouched.
"""
import datetime
import json
import uuid
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from core.models import Company, Warehouse, Godown
from master.models import Product
from inventory.models import StockMovementRequest
from purchase.models import PurchaseRequest
from common.models import IdempotencyRecord
from common.idempotency import IDEMPOTENCY_RETENTION, IN_FLIGHT_TIMEOUT

D = Decimal
MR_URL = '/api/inventory/movement-requests/'


class _Base(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('t', 't@e.com', 'pw12345')
        cls.other = User.objects.create_superuser('u2', 'u2@e.com', 'pw12345')
        cls.co = Company.objects.create(company_code='SSB-002', legal_name='SS Biochem', trade_name='SS Biochem')
        cls.wh = Warehouse.objects.create(company=cls.co, warehouse_code='WH', name='WH')
        cls.g1 = Godown.objects.create(warehouse=cls.wh, godown_code='G1', godown_name='Shefa')
        cls.g2 = Godown.objects.create(warehouse=cls.wh, godown_code='G2', godown_name='Humic')
        cls.prod = Product.objects.create(product_name='Neem Oil', sku_code='RM-1',
                                          product_type='GOODS', goods_sub_type='RAW_MATERIAL')

    @staticmethod
    def bearer(client, user):
        """A REAL JWT, as the app sends — the middleware resolves the user from it
        (force_authenticate only informs DRF, which runs after middleware)."""
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {RefreshToken.for_user(user).access_token}')

    def setUp(self):
        self.client = APIClient()
        self.bearer(self.client, self.user)

    def payload(self, **over):
        p = {
            'movement_type': 'SHIFTING',
            'company': str(self.co.id),
            'from_warehouse': str(self.wh.id),
            'from_godown': str(self.g1.id),
            'to_warehouse': str(self.wh.id),
            'to_godown': str(self.g2.id),
            'reason_code': 'LAB_USE',
            'remarks': 'offline test',
            'products': [{'product': str(self.prod.id), 'quantity': '5', 'uom': 'KG', 'category': 'RAW_MATERIAL'}],
        }
        p.update(over)
        return p

    def post(self, data, key=None, client=None, **extra):
        c = client or self.client
        if key:
            extra['HTTP_IDEMPOTENCY_KEY'] = key
        return c.post(MR_URL, data, format='json', **extra)


class IdempotencyKeyTests(_Base):
    def test_same_key_twice_creates_one_record_and_replays_the_answer(self):
        key = str(uuid.uuid4())
        r1 = self.post(self.payload(), key=key)
        self.assertEqual(r1.status_code, 201, r1.content[:300])
        r2 = self.post(self.payload(), key=key)
        self.assertEqual(r2.status_code, 201, r2.content[:300])
        self.assertEqual(r2['Idempotent-Replayed'], 'true')
        self.assertEqual(json.loads(r2.content), json.loads(r1.content))
        self.assertFalse(r1.has_header('Idempotent-Replayed'))
        self.assertEqual(StockMovementRequest.objects.count(), 1)
        rec = IdempotencyRecord.objects.get(user=self.user, key=key)
        self.assertEqual(rec.status_code, 201)
        self.assertEqual(rec.method, 'POST')
        self.assertEqual(rec.path, MR_URL)

    def test_different_keys_create_different_records(self):
        self.post(self.payload(), key=str(uuid.uuid4()))
        self.post(self.payload(), key=str(uuid.uuid4()))
        self.assertEqual(StockMovementRequest.objects.count(), 2)

    def test_same_key_different_payload_is_422(self):
        key = str(uuid.uuid4())
        self.post(self.payload(), key=key)
        r = self.post(self.payload(remarks='something else'), key=key)
        self.assertEqual(r.status_code, 422)
        self.assertEqual(r.json()['code'], 'idempotency_mismatch')
        self.assertEqual(StockMovementRequest.objects.count(), 1)

    def test_key_is_scoped_to_the_user(self):
        key = str(uuid.uuid4())
        self.post(self.payload(), key=key)
        c2 = APIClient()
        self.bearer(c2, self.other)
        r = self.post(self.payload(), key=key, client=c2)
        self.assertEqual(r.status_code, 201, r.content[:300])
        self.assertFalse(r.has_header('Idempotent-Replayed'))
        self.assertEqual(StockMovementRequest.objects.count(), 2)

    def test_without_the_header_nothing_changes(self):
        self.post(self.payload())
        self.post(self.payload())
        self.assertEqual(StockMovementRequest.objects.count(), 2)
        self.assertEqual(IdempotencyRecord.objects.count(), 0)

    def test_anonymous_is_rejected_and_leaves_no_record(self):
        r = APIClient().post(MR_URL, self.payload(), format='json', HTTP_IDEMPOTENCY_KEY=str(uuid.uuid4()))
        self.assertIn(r.status_code, (401, 403))
        self.assertEqual(IdempotencyRecord.objects.count(), 0)

    def test_validation_error_is_stored_and_replayed_too(self):
        key = str(uuid.uuid4())
        bad = self.payload(); del bad['from_godown']
        r1 = self.post(bad, key=key)
        self.assertEqual(r1.status_code, 400)
        r2 = self.post(bad, key=key)
        self.assertEqual(r2.status_code, 400)
        self.assertEqual(r2['Idempotent-Replayed'], 'true')
        self.assertEqual(StockMovementRequest.objects.count(), 0)

    def test_old_records_are_purged_on_the_next_write(self):
        stale = IdempotencyRecord.objects.create(user=self.user, key='old', method='POST', path='/api/x/',
                                                 request_hash='h', status_code=201)
        IdempotencyRecord.objects.filter(pk=stale.pk).update(
            created_at=timezone.now() - IDEMPOTENCY_RETENTION - datetime.timedelta(hours=1))
        self.post(self.payload(), key=str(uuid.uuid4()))
        self.assertFalse(IdempotencyRecord.objects.filter(key='old').exists())

    def test_abandoned_in_flight_record_is_taken_over(self):
        key = str(uuid.uuid4())
        from common.idempotency import request_fingerprint  # noqa: F401 (documented helper)
        # Pretend a first attempt died 10 minutes ago, mid-processing, with the same payload.
        r0 = self.post(self.payload(), key=key)              # real record + fingerprint
        rec = IdempotencyRecord.objects.get(user=self.user, key=key)
        StockMovementRequest.objects.all().delete()
        IdempotencyRecord.objects.filter(pk=rec.pk).update(
            status_code=None, created_at=timezone.now() - IN_FLIGHT_TIMEOUT - datetime.timedelta(minutes=5))
        r = self.post(self.payload(), key=key)
        self.assertEqual(r.status_code, 201, r.content[:300])
        self.assertEqual(StockMovementRequest.objects.count(), 1)
        self.assertEqual(r0.status_code, 201)

    def test_multipart_replay_matches_despite_a_new_boundary(self):
        """A file upload that timed out on a slow link is replayed with the
        same key but a different multipart boundary — it must be recognised
        as the same request, not rejected as a mismatch or uploaded twice."""
        import tempfile
        from django.core.files.uploadedfile import SimpleUploadedFile
        from django.test import override_settings
        from django.test.client import encode_multipart
        row = self.post(self.payload()).json()
        url = f'{MR_URL}{row["id"]}/upload-audio/'
        key = str(uuid.uuid4())
        with tempfile.TemporaryDirectory() as media:
            with override_settings(MEDIA_ROOT=media):
                attempts = []
                for boundary in ('BoUnDaRyOne', 'BoUnDaRyTwo--longer'):
                    body = encode_multipart(boundary, {'audio': SimpleUploadedFile('note.webm', b'RIFF....', content_type='audio/webm')})
                    attempts.append(self.client.post(url, data=body, content_type=f'multipart/form-data; boundary={boundary}',
                                                     HTTP_IDEMPOTENCY_KEY=key))
        first, second = attempts
        self.assertEqual(first.status_code, 200, first.content[:300])
        self.assertEqual(second.status_code, 200, second.content[:300])
        self.assertEqual(second['Idempotent-Replayed'], 'true')
        self.assertEqual(second.json()['audio_note'], first.json()['audio_note'])

    def test_in_flight_record_is_409_still_processing(self):
        key = str(uuid.uuid4())
        self.post(self.payload(), key=key)
        IdempotencyRecord.objects.filter(user=self.user, key=key).update(status_code=None)
        r = self.post(self.payload(), key=key)
        self.assertEqual(r.status_code, 409)
        self.assertEqual(r.json()['code'], 'idempotency_in_progress')


class ClientIdTests(_Base):
    def test_create_keeps_the_client_uuid(self):
        cid = str(uuid.uuid4())
        r = self.post(self.payload(id=cid))
        self.assertEqual(r.status_code, 201, r.content[:300])
        self.assertEqual(r.json()['id'], cid)
        self.assertTrue(StockMovementRequest.objects.filter(pk=cid).exists())
        self.assertTrue(r.json()['request_no'].startswith('SMR-'))

    def test_existing_id_is_409_duplicate(self):
        cid = str(uuid.uuid4())
        self.post(self.payload(id=cid))
        r = self.post(self.payload(id=cid))
        self.assertEqual(r.status_code, 409, r.content[:300])
        self.assertEqual(StockMovementRequest.objects.count(), 1)

    def test_bad_uuid_is_400(self):
        r = self.post(self.payload(id='not-a-uuid'))
        self.assertEqual(r.status_code, 400)
        self.assertIn('id', r.json())

    def test_purchase_request_create_keeps_the_client_uuid(self):
        cid = str(uuid.uuid4())
        r = self.client.post('/api/purchase/requests/', {
            'id': cid, 'company': str(self.co.id), 'warehouse': str(self.wh.id),
            'requirement_type': 'GOODS', 'priority': 'MEDIUM',
        }, format='json')
        self.assertEqual(r.status_code, 201, r.content[:300])
        self.assertEqual(r.json()['id'], cid)
        self.assertTrue(PurchaseRequest.objects.filter(pk=cid).exists())

    def test_update_ignores_body_id(self):
        r = self.post(self.payload())
        rid = r.json()['id']
        r2 = self.client.patch(f'{MR_URL}{rid}/', {'id': str(uuid.uuid4()), 'remarks': 'edited'}, format='json')
        self.assertEqual(r2.status_code, 200, r2.content[:300])
        self.assertEqual(r2.json()['id'], rid)
        self.assertEqual(r2.json()['remarks'], 'edited')


class StaleUpdateTests(_Base):
    def _create(self):
        r = self.post(self.payload())
        self.assertEqual(r.status_code, 201, r.content[:300])
        return r.json()

    def test_current_timestamp_passes(self):
        row = self._create()
        r = self.client.patch(f'{MR_URL}{row["id"]}/', {'remarks': 'v2'}, format='json',
                              HTTP_X_IF_UPDATED_AT=row['updated_at'])
        self.assertEqual(r.status_code, 200, r.content[:300])
        self.assertEqual(r.json()['remarks'], 'v2')

    def test_stale_timestamp_is_409(self):
        row = self._create()
        # Someone else edits in between.
        StockMovementRequest.objects.filter(pk=row['id']).update(remarks='someone else',
                                                                  updated_at=timezone.now() + datetime.timedelta(seconds=5))
        r = self.client.patch(f'{MR_URL}{row["id"]}/', {'remarks': 'mine'}, format='json',
                              HTTP_X_IF_UPDATED_AT=row['updated_at'])
        self.assertEqual(r.status_code, 409, r.content[:300])
        self.assertIn('changed by someone else', r.json()['error'])
        self.assertEqual(StockMovementRequest.objects.get(pk=row['id']).remarks, 'someone else')

    def test_without_header_edits_as_before(self):
        row = self._create()
        StockMovementRequest.objects.filter(pk=row['id']).update(updated_at=timezone.now() + datetime.timedelta(seconds=5))
        r = self.client.patch(f'{MR_URL}{row["id"]}/', {'remarks': 'online edit'}, format='json')
        self.assertEqual(r.status_code, 200, r.content[:300])

    def test_garbage_header_is_409_not_500(self):
        row = self._create()
        r = self.client.patch(f'{MR_URL}{row["id"]}/', {'remarks': 'x'}, format='json',
                              HTTP_X_IF_UPDATED_AT='yesterday-ish')
        self.assertEqual(r.status_code, 409)
