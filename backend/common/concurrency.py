"""Stale-update check for offline replays.

A device that edited a record offline replays the PUT/PATCH with
`X-If-Updated-At: <the record's updated_at it last saw>`. If somebody else
changed the record in the meantime, the server answers 409 instead of
silently overwriting their work; the outbox shows the row as a conflict for
the user to review.

Online edits do not send the header and are completely unaffected.

Hooked on APIView.initial() — which runs before every handler and is not
overridden by the app's viewsets — because several of them override update()
/ partial_update() / perform_update() themselves.
"""
from datetime import timedelta, timezone as dt_timezone

from django.utils.dateparse import parse_datetime
from rest_framework import status
from rest_framework.exceptions import APIException

HEADER = 'HTTP_X_IF_UPDATED_AT'
TOLERANCE = timedelta(milliseconds=1)


class Conflict(APIException):
    status_code = status.HTTP_409_CONFLICT
    default_detail = 'This record was changed by someone else since you loaded it. Reload and apply your change again.'
    default_code = 'conflict'


def check_not_stale(request, obj):
    """Raise Conflict when `X-If-Updated-At` is present and older than obj.updated_at."""
    seen = request.META.get(HEADER)
    if not seen:
        return
    current = getattr(obj, 'updated_at', None)
    if current is None:
        return
    seen_dt = parse_datetime(seen.strip())
    if seen_dt is None:
        raise Conflict('X-If-Updated-At is not a valid ISO-8601 timestamp.')
    if seen_dt.tzinfo is None:
        seen_dt = seen_dt.replace(tzinfo=dt_timezone.utc)
    if abs(current - seen_dt) > TOLERANCE:
        exc = Conflict()
        exc.server_updated_at = current.isoformat()
        raise exc


class StaleUpdateCheckMixin:
    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        if request.method not in ('PUT', 'PATCH'):
            return
        if not request.META.get(HEADER):
            return
        lookup = self.lookup_url_kwarg or self.lookup_field
        if lookup not in self.kwargs:
            return
        check_not_stale(request, self.get_object())
