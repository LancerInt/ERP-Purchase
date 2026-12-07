import uuid
from django.db import models
from django.conf import settings
from django.utils.translation import gettext_lazy as _


class BaseModel(models.Model):
    """
    Abstract base model for all ERP entities.
    Provides common fields for audit trail and soft deletion.
    """
    id = models.UUIDField(
        primary_key=True,
        default=uuid.uuid4,
        editable=False,
        help_text=_('Unique identifier')
    )
    created_at = models.DateTimeField(
        auto_now_add=True,
        help_text=_('Creation timestamp')
    )
    updated_at = models.DateTimeField(
        auto_now=True,
        help_text=_('Last modification timestamp')
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name='%(class)s_created_by',
        null=True,
        blank=True,
        help_text=_('User who created this record')
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name='%(class)s_updated_by',
        null=True,
        blank=True,
        help_text=_('User who last updated this record')
    )
    is_active = models.BooleanField(
        default=True,
        db_index=True,
        help_text=_('Soft delete flag')
    )

    class Meta:
        abstract = True
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['is_active', '-created_at']),
            models.Index(fields=['created_by']),
            models.Index(fields=['updated_by']),
        ]

    def __str__(self):
        if hasattr(self, 'name'):
            return self.name
        if hasattr(self, 'code'):
            return self.code
        return str(self.id)

    @classmethod
    def from_db(cls, db, field_names, values):
        instance = super().from_db(db, field_names, values)
        # Remember the persisted is_active so the Archive's post_save signal can
        # tell a soft-delete (True→False) from a restore (False→True).
        if 'is_active' in field_names:
            instance._loaded_is_active = values[field_names.index('is_active')]
        return instance

    def soft_delete(self):
        """Perform soft deletion."""
        self.is_active = False
        self.save(update_fields=['is_active', 'updated_at'])

    def restore(self):
        """Restore soft-deleted record."""
        self.is_active = True
        self.save(update_fields=['is_active', 'updated_at'])


class IdempotencyRecord(models.Model):
    """The stored answer to one (user, Idempotency-Key) write.

    The offline outbox replays a request with the same key until it gets an
    answer. If the first attempt reached us but its answer never reached the
    device, the retry is served THIS stored response instead of creating a
    second record. See common.idempotency.IdempotencyMiddleware.

    status_code is NULL while the first attempt is still being processed.
    Rows are purged after IDEMPOTENCY_RETENTION (7 days).
    """
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='idempotency_records',
    )
    key = models.CharField(max_length=128)
    method = models.CharField(max_length=10)
    path = models.CharField(max_length=512)
    request_hash = models.CharField(max_length=64)
    status_code = models.PositiveSmallIntegerField(null=True, blank=True)
    response_body = models.TextField(blank=True, default='')
    content_type = models.CharField(max_length=120, blank=True, default='application/json')
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        db_table = 'common_idempotency_record'
        constraints = [
            models.UniqueConstraint(fields=['user', 'key'], name='uniq_idempotency_user_key'),
        ]

    def __str__(self):
        return f'{self.method} {self.path} [{self.key[:8]}…] → {self.status_code}'
