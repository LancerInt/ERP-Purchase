"""Idempotency-Key middleware — a replayed write never creates a second record.

The offline PWA stores writes made without internet and replays them when it
is back, each with `Idempotency-Key: <uuid>` (the outbox row id). Networks
being what they are, the FIRST attempt may land on the server while its
answer is lost on the way back; the device then retries with the same key.
Without this, that retry would raise a second Purchase Request / GRN /
Movement Request. With it:

  * first request for (user, key)   → processed normally; the response
                                       (status + body) is stored for 7 days.
  * same key again, same payload    → the stored response is returned as-is
                                       with `Idempotent-Replayed: true`;
                                       the view never runs.
  * same key, different payload     → 422 (a client bug, never silently
                                       mis-attributed).
  * same key while the first is still
    being processed                 → 409 "still processing" (after 5 minutes
                                       the first attempt is taken as dead and
                                       the request is processed afresh).

Only authenticated `/api/` POST/PUT/PATCH/DELETE requests that carry the
header are affected; everything else passes straight through. The user is
resolved from the JWT here (DRF authenticates later, in the view), so a key
is always scoped to the user who sent it.

5xx responses are NOT stored — the client should retry those.
"""
import hashlib
import logging
from datetime import timedelta

from django.db import IntegrityError, transaction
from django.http import HttpResponse, JsonResponse
from django.utils import timezone

from .models import IdempotencyRecord

logger = logging.getLogger(__name__)

HEADER = 'HTTP_IDEMPOTENCY_KEY'
METHODS = frozenset({'POST', 'PUT', 'PATCH', 'DELETE'})
IDEMPOTENCY_RETENTION = timedelta(days=7)
IN_FLIGHT_TIMEOUT = timedelta(minutes=5)
MAX_KEY_LENGTH = 128


def _authenticate(request):
    """The JWT user for this request, or None (view will 401 as usual)."""
    from core.authentication import RevocableJWTAuthentication
    try:
        result = RevocableJWTAuthentication().authenticate(request)
    except Exception:  # noqa: BLE001 — any auth failure → not ours to handle
        return None
    return result[0] if result else None


def request_fingerprint(request):
    """sha256 of method + path + body.

    Multipart uploads are fingerprinted by method + path only: the browser
    mints a new boundary on every attempt (so the raw body and even its
    length differ between a timed-out first try and its replay), and the
    body may exceed the in-memory limit anyway. The key itself is a random
    UUID per logical request, so this is still a guard against accidental
    key reuse, just a coarser one for file uploads."""
    h = hashlib.sha256()
    h.update(request.method.encode())
    h.update(b'\n')
    h.update(request.get_full_path().encode())
    h.update(b'\n')
    ctype = request.META.get('CONTENT_TYPE', '') or ''
    if ctype.startswith('multipart/'):
        h.update(b'multipart')
    else:
        try:
            h.update(request.body)
        except Exception:  # noqa: BLE001 — body already consumed / too big
            h.update(str(request.META.get('CONTENT_LENGTH', '')).encode())
    return h.hexdigest()


def _replay(rec):
    resp = HttpResponse(
        rec.response_body.encode('utf-8'),
        status=rec.status_code,
        content_type=rec.content_type or 'application/json',
    )
    resp['Idempotent-Replayed'] = 'true'
    return resp


class IdempotencyMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        key = request.META.get(HEADER)
        if not key or request.method not in METHODS or not request.path.startswith('/api/'):
            return self.get_response(request)

        user = _authenticate(request)
        if user is None:
            return self.get_response(request)

        key = key.strip()[:MAX_KEY_LENGTH]
        fingerprint = request_fingerprint(request)
        now = timezone.now()

        # Cheap housekeeping on the write path: forget keys older than the
        # retention window (indexed delete, usually nothing to do).
        IdempotencyRecord.objects.filter(created_at__lt=now - IDEMPOTENCY_RETENTION).delete()

        rec, created = self._claim(user, key, request, fingerprint)
        if not created:
            if rec.request_hash != fingerprint:
                return JsonResponse({
                    'error': 'This Idempotency-Key was already used for a different request.',
                    'code': 'idempotency_mismatch',
                    'status_code': 422,
                }, status=422)
            if rec.status_code is None:
                if now - rec.created_at <= IN_FLIGHT_TIMEOUT:
                    return JsonResponse({
                        'error': 'This request is still being processed. Try again shortly.',
                        'code': 'idempotency_in_progress',
                        'status_code': 409,
                    }, status=409)
                # The first attempt died without finishing — take over.
                rec.delete()
                rec, _ = self._claim(user, key, request, fingerprint)
            else:
                return _replay(rec)

        return self._process(request, rec)

    @staticmethod
    def _claim(user, key, request, fingerprint):
        try:
            with transaction.atomic():
                rec = IdempotencyRecord.objects.create(
                    user=user, key=key, method=request.method,
                    path=request.path[:512], request_hash=fingerprint,
                )
            return rec, True
        except IntegrityError:
            return IdempotencyRecord.objects.get(user=user, key=key), False

    def _process(self, request, rec):
        response = self.get_response(request)
        storable = (
            200 <= response.status_code < 500
            and not getattr(response, 'streaming', False)
        )
        if storable:
            try:
                body = response.content.decode('utf-8')
            except Exception:  # noqa: BLE001 — binary body: store nothing but the status
                body = ''
            rec.status_code = response.status_code
            rec.response_body = body
            rec.content_type = (response.get('Content-Type') or 'application/json')[:120]
            rec.save(update_fields=['status_code', 'response_body', 'content_type'])
        else:
            # Server error: let the client retry this key afresh.
            rec.delete()
        return response
