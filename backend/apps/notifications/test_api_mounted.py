"""The notifications API is mounted and reachable for EVERY signed-in user.

The app was installed and migrated (rows were being written by PR approvals),
but config/urls.py never included notifications.urls — so the bell, the
Notifications page and Web Push all answered 404, for every role.

Covers:
  * a plain user (no role, not admin) lists ONLY their own rows + unread count;
  * unread-count / mark-all-read work for that user;
  * the push vapid-key route resolves (200);
  * an anonymous call is auth-rejected (401/403) — the route exists, it is
    not a 404.
"""
from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework.test import APIClient

from notifications.models import Notification


class NotificationsApiMountedTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.plain = User.objects.create_user('plain', password='pw12345')
        cls.other = User.objects.create_user('other', password='pw12345')
        Notification.objects.create(recipient=cls.plain, title='PR approved',
                                    message='PR-0001 was approved', link='/purchase/requests/x')
        Notification.objects.create(recipient=cls.plain, title='Older, already read', is_read=True)
        Notification.objects.create(recipient=cls.other, title='Not yours')

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.plain)

    def test_plain_user_lists_only_own_rows(self):
        r = self.client.get('/api/notifications/')
        self.assertEqual(r.status_code, 200, r.content[:300])
        self.assertEqual(sorted(n['title'] for n in r.data['results']),
                         ['Older, already read', 'PR approved'])
        self.assertEqual(r.data['unread_count'], 1)

    def test_unread_count_and_mark_all_read(self):
        r = self.client.get('/api/notifications/unread-count/')
        self.assertEqual(r.status_code, 200, r.content[:300])
        self.assertEqual(r.data['unread_count'], 1)
        r = self.client.post('/api/notifications/mark-all-read/')
        self.assertEqual(r.status_code, 200, r.content[:300])
        self.assertEqual(self.client.get('/api/notifications/unread-count/').data['unread_count'], 0)
        # The other user's row is untouched.
        self.assertFalse(Notification.objects.get(recipient=self.other).is_read)

    def test_push_vapid_key_resolves(self):
        r = self.client.get('/api/notifications/push/vapid-key/')
        self.assertEqual(r.status_code, 200, r.content[:300])
        self.assertIn('public_key', r.data)

    def test_anonymous_is_auth_rejected_not_404(self):
        r = APIClient().get('/api/notifications/')
        self.assertIn(r.status_code, (401, 403), r.status_code)
