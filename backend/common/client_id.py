"""Accept a client-generated UUID `id` when a record is CREATED.

Every ERP row has a UUID primary key (common.models.BaseModel), so a device
working offline can mint the id itself and point its later queued requests
(add a line, attach a file, edit) at that id before the server has ever seen
the record. On replay the create carries `id`; the server keeps it.

Hooked on `run_validation` — which app serializers never override — so it
works whether or not a serializer defines its own create()/validate(). Only
on create (self.instance is None); updates ignore a body `id` as before.

An `id` that already exists is a duplicate create → 409 (DuplicateError), so
a lost-answer retry without an Idempotency-Key still cannot double a record.
"""
import uuid
from collections.abc import Mapping

from rest_framework import serializers
from rest_framework.fields import empty

from .exceptions import DuplicateError


class ClientIdMixin:
    def run_validation(self, data=empty):
        value = super().run_validation(data)
        if self.instance is not None or not isinstance(data, Mapping) or not isinstance(value, dict):
            return value
        raw = data.get('id')
        if raw in (None, ''):
            return value
        try:
            cid = uuid.UUID(str(raw))
        except (ValueError, AttributeError, TypeError):
            raise serializers.ValidationError({'id': ['Not a valid UUID.']})
        model = self.Meta.model
        if model._default_manager.filter(pk=cid).exists():
            raise DuplicateError(f'A record with id {cid} already exists.')
        value['id'] = cid
        return value
