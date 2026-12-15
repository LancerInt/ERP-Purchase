#!/bin/bash
# Azure App Service startup script for Django backend

# Run migrations (SQLite — safe on single instance)
python manage.py migrate --noinput

# Create admin user if none exists (admin / Admin@123)
python manage.py seed_superuser

# Collect static files for WhiteNoise
python manage.py collectstatic --noinput

# Start Gunicorn (1 worker for F1's 1 GB RAM)
gunicorn config.wsgi:application \
  --bind 0.0.0.0:8000 \
  --workers 1 \
  --threads 2 \
  --timeout 120 \
  --access-logfile - \
  --error-logfile -
