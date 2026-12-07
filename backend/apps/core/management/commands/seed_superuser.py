"""Create a superuser if none exists (for environments without shell access)."""
import os
from django.core.management.base import BaseCommand
from django.contrib.auth import get_user_model

User = get_user_model()


class Command(BaseCommand):
    help = 'Create default superuser if no superusers exist'

    def handle(self, *args, **options):
        if User.objects.filter(is_superuser=True).exists():
            self.stdout.write('Superuser already exists — skipping.')
            return

        username = os.environ.get('DJANGO_SU_NAME', 'admin')
        password = os.environ.get('DJANGO_SU_PASS', 'Admin@123')
        email = os.environ.get('DJANGO_SU_EMAIL', '')

        User.objects.create_superuser(username=username, email=email, password=password)
        self.stdout.write(self.style.SUCCESS(f'Superuser "{username}" created.'))
