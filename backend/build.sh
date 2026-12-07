#!/usr/bin/env bash
# Render build script — API only (frontend is on Vercel)
set -o errexit

# 1. Install Python deps
pip install -r requirements.txt

# 2. Collect static files + run migrations
python manage.py collectstatic --no-input
python manage.py migrate
python manage.py seed_superuser
python manage.py assign_tvp_warehouses
