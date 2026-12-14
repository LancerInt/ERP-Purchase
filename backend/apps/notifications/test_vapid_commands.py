"""Web Push setup commands.

  * generate_vapid_keys prints a valid P-256 pair in the base64url shapes
    push.py expects, and --write-env stores it once in backend/.env;
  * with that pair configured, push_configured() is true, check_vapid passes
    and the vapid-key endpoint hands the public key to the browser;
  * check_vapid refuses a missing or mismatched pair.
"""
import base64
import io
import tempfile
from pathlib import Path

from django.contrib.auth.models import User
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from notifications.management.commands.generate_vapid_keys import generate_pair
from notifications.push import push_configured, vapid_public_key


def _decode(b64url):
    return base64.urlsafe_b64decode(b64url + '=' * (-len(b64url) % 4))


class GenerateVapidKeysTests(TestCase):
    def test_pair_has_the_shapes_push_expects(self):
        public, private = generate_pair()
        pub = _decode(public)
        self.assertEqual(len(pub), 65)
        self.assertEqual(pub[0], 0x04)              # uncompressed point
        self.assertEqual(len(_decode(private)), 32)
        self.assertNotIn('=', public + private)      # no padding, as the browser wants

    def test_command_prints_the_three_values_and_writes_env_once(self):
        with tempfile.TemporaryDirectory() as tmp:
            with override_settings(BASE_DIR=Path(tmp)):
                out = io.StringIO()
                call_command('generate_vapid_keys', '--write-env', '--subject', 'mailto:ops@example.com', stdout=out)
                text = out.getvalue()
                self.assertIn('VAPID_PUBLIC_KEY=', text)
                self.assertIn('VAPID_PRIVATE_KEY=', text)
                self.assertIn('VAPID_SUBJECT=mailto:ops@example.com', text)
                env = (Path(tmp) / '.env').read_text(encoding='utf-8')
                self.assertIn('VAPID_PRIVATE_KEY=', env)
                # Second run never overwrites a pair already in use.
                out2 = io.StringIO()
                call_command('generate_vapid_keys', '--write-env', stdout=out2)
                self.assertIn('left unchanged', out2.getvalue())
                self.assertEqual((Path(tmp) / '.env').read_text(encoding='utf-8'), env)


class CheckVapidTests(TestCase):
    def test_unset_keys_fail_clearly(self):
        import os
        from unittest.mock import patch as _patch
        env_clean = {k: v for k, v in os.environ.items()
                     if not k.startswith('VAPID_')}
        with _patch.dict(os.environ, env_clean, clear=True):
            with override_settings(VAPID_PUBLIC_KEY='', VAPID_PRIVATE_KEY=''):
                with self.assertRaisesMessage(CommandError, 'VAPID_PUBLIC_KEY is not set'):
                    call_command('check_vapid')

    def test_matching_pair_passes_and_is_served_to_the_browser(self):
        public, private = generate_pair()
        with override_settings(VAPID_PUBLIC_KEY=public, VAPID_PRIVATE_KEY=private):
            self.assertTrue(push_configured())
            self.assertEqual(vapid_public_key(), public)
            out = io.StringIO()
            call_command('check_vapid', stdout=out)
            self.assertIn('Push is ready', out.getvalue())
            client = APIClient()
            client.force_authenticate(User.objects.create_user('p', password='pw12345'))
            r = client.get('/api/notifications/push/vapid-key/')
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.data['public_key'], public)

    def test_mismatched_pair_is_refused(self):
        public, _ = generate_pair()
        _, other_private = generate_pair()
        with override_settings(VAPID_PUBLIC_KEY=public, VAPID_PRIVATE_KEY=other_private):
            with self.assertRaisesMessage(CommandError, 'does not belong'):
                call_command('check_vapid')
