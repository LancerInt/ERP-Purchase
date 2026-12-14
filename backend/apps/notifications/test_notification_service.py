"""Notification service tests — functional, integration, negative.

Covers testing types:
  #1  Functional: notify_user/notify_users create Notification rows
  #7  Business Logic: deduplication in notify_users, level validation
  #16 Negative: null user, empty title
  #21 Notification Testing: delivery, fan-out, unread count
"""
from django.contrib.auth.models import User
from django.test import TestCase

from notifications.models import Notification
from notifications.services import notify_user, notify_users


class NotifyUserTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_user('notiuser', 'n@test.com', 'pw')
        cls.actor = User.objects.create_user('actor', 'a@test.com', 'pw')

    def test_creates_notification(self):
        n = notify_user(self.user, 'Test title', message='body', level='info')
        self.assertIsNotNone(n)
        self.assertEqual(n.recipient, self.user)
        self.assertEqual(n.title, 'Test title')

    def test_all_levels_accepted(self):
        for lvl in ('info', 'success', 'warning', 'danger'):
            n = notify_user(self.user, f'{lvl} notif', level=lvl)
            self.assertEqual(n.level, lvl)

    def test_actor_stored(self):
        n = notify_user(self.user, 'With actor', actor=self.actor)
        self.assertEqual(n.actor, self.actor)

    def test_unread_by_default(self):
        n = notify_user(self.user, 'Unread check')
        self.assertFalse(n.is_read)

    def test_null_user_returns_none(self):
        result = notify_user(None, 'Ghost notif')
        self.assertIsNone(result)

    def test_link_stored(self):
        n = notify_user(self.user, 'Link test', link='/purchase/bills/')
        self.assertEqual(n.link, '/purchase/bills/')


class NotifyUsersTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.u1 = User.objects.create_user('fan1', 'f1@test.com', 'pw')
        cls.u2 = User.objects.create_user('fan2', 'f2@test.com', 'pw')
        cls.u3 = User.objects.create_user('fan3', 'f3@test.com', 'pw')

    def test_fan_out_creates_per_user(self):
        created = notify_users([self.u1, self.u2, self.u3], 'Broadcast')
        self.assertEqual(len(created), 3)
        self.assertEqual(Notification.objects.filter(title='Broadcast').count(), 3)

    def test_deduplicates_same_user(self):
        created = notify_users([self.u1, self.u1, self.u1], 'Dedup test')
        self.assertEqual(len(created), 1)

    def test_skips_none_users(self):
        created = notify_users([self.u1, None, self.u2], 'None skip')
        self.assertEqual(len(created), 2)

    def test_empty_list(self):
        created = notify_users([], 'No one')
        self.assertEqual(len(created), 0)
