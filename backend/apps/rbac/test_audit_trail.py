"""Audit trail tests — CRUD logging, immutability, API access.

Covers testing types:
  #23 Audit Trail Testing: events logged on create/edit/delete
  #9  RBAC: audit API restricted to admin; per-record open to auth users
  #18 Data Integrity: audit rows are append-only, immutable
"""
from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework.test import APIClient

from rbac.models import AuditLog


class AuditLogCreationTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('auditor', 'aud@test.com', 'pw')

    def test_create_audit_entry(self):
        log = AuditLog.objects.create(
            user=self.user, action='CREATE',
            module_name='Vendor', details='Created vendor XYZ',
        )
        self.assertEqual(log.action, 'CREATE')
        self.assertEqual(log.module_name, 'Vendor')

    def test_all_action_types(self):
        for action, _ in AuditLog.ACTION_CHOICES:
            log = AuditLog.objects.create(
                user=self.user, action=action,
                module_name='Test', details=f'{action} test',
            )
            self.assertEqual(log.action, action)

    def test_system_event_no_user(self):
        log = AuditLog.objects.create(
            user=None, action='CREATE',
            module_name='System', details='Auto import',
        )
        self.assertIsNone(log.user)

    def test_record_id_stored(self):
        import uuid
        rid = uuid.uuid4()
        log = AuditLog.objects.create(
            user=self.user, action='EDIT',
            module_name='Bill', record_id=rid,
            details='Updated amount',
        )
        self.assertEqual(log.record_id, rid)

    def test_ip_address_stored(self):
        log = AuditLog.objects.create(
            user=self.user, action='LOGIN',
            module_name='Auth', ip_address='192.168.1.1',
        )
        self.assertEqual(log.ip_address, '192.168.1.1')


class AuditLogImmutabilityTests(TestCase):
    """Audit rows should be append-only (admin read-only in Django admin)."""
    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('immut', 'im@test.com', 'pw')

    def test_entries_ordered_newest_first(self):
        AuditLog.objects.create(user=self.user, action='CREATE', module_name='A')
        AuditLog.objects.create(user=self.user, action='EDIT', module_name='B')
        logs = list(AuditLog.objects.all()[:2])
        self.assertGreaterEqual(logs[0].timestamp, logs[1].timestamp)

    def test_cannot_add_via_admin(self):
        from rbac.admin import AuditLogAdmin
        from django.contrib.admin.sites import AdminSite
        ma = AuditLogAdmin(AuditLog, AdminSite())
        from django.test import RequestFactory
        req = RequestFactory().get('/')
        req.user = self.user
        self.assertFalse(ma.has_add_permission(req))

    def test_cannot_change_via_admin(self):
        from rbac.admin import AuditLogAdmin
        from django.contrib.admin.sites import AdminSite
        ma = AuditLogAdmin(AuditLog, AdminSite())
        from django.test import RequestFactory
        req = RequestFactory().get('/')
        req.user = self.user
        self.assertFalse(ma.has_change_permission(req))


class AuditLogAPIAccessTests(TestCase):
    """RBAC on the audit API endpoint."""
    @classmethod
    def setUpTestData(cls):
        cls.admin = User.objects.create_superuser('aadmin', 'aa@test.com', 'pw')
        cls.staff = User.objects.create_user('astaff', 'as@test.com', 'pw')

    def setUp(self):
        self.client = APIClient()

    def test_unauthenticated_blocked(self):
        resp = self.client.get('/api/rbac/audit-logs/')
        self.assertIn(resp.status_code, (401, 403))

    def test_admin_can_list(self):
        self.client.force_authenticate(user=self.admin)
        resp = self.client.get('/api/rbac/audit-logs/')
        self.assertEqual(resp.status_code, 200)

    def test_staff_blocked_without_record_id(self):
        self.client.force_authenticate(user=self.staff)
        resp = self.client.get('/api/rbac/audit-logs/')
        self.assertIn(resp.status_code, (403,))

    def test_staff_allowed_with_record_id(self):
        import uuid
        rid = uuid.uuid4()
        AuditLog.objects.create(user=self.admin, action='CREATE',
                                module_name='Test', record_id=rid)
        self.client.force_authenticate(user=self.staff)
        resp = self.client.get('/api/rbac/audit-logs/', {'record_id': str(rid)})
        self.assertEqual(resp.status_code, 200)
