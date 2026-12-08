"""Verify the Web Push configuration: keys present, loadable, a matching pair,
and pywebpush installed. Exit code 1 with the reason when anything is off.

    python manage.py check_vapid
"""
import base64

from cryptography.hazmat.primitives import serialization
from django.core.management.base import BaseCommand, CommandError


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b'=').decode()


def vapid_status():
    """Return (ok: bool, message: str) for the configured VAPID keys."""
    from notifications.push import vapid_public_key, _vapid_object
    public = (vapid_public_key() or '').rstrip('=')
    if not public:
        return False, 'VAPID_PUBLIC_KEY is not set.'
    try:
        import pywebpush  # noqa: F401
    except Exception:  # noqa: BLE001
        return False, 'pywebpush is not installed (add it to requirements.txt).'
    vapid = _vapid_object()
    if vapid is None:
        return False, 'VAPID_PRIVATE_KEY is not set or could not be loaded.'
    derived = _b64url(vapid.private_key.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint,
    ))
    if derived != public:
        return False, 'VAPID_PUBLIC_KEY does not belong to VAPID_PRIVATE_KEY (keys from different pairs).'
    return True, 'VAPID keys are set and match; pywebpush is installed. Push is ready.'


class Command(BaseCommand):
    help = 'Verify the Web Push (VAPID) configuration.'

    def handle(self, *args, **opts):
        ok, message = vapid_status()
        if not ok:
            raise CommandError(message)
        self.stdout.write(self.style.SUCCESS(message))
