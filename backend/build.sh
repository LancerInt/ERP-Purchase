#!/usr/bin/env bash
# Render build script — builds frontend + backend as a single service
set -o errexit

# 1. Build React frontend
cd ../frontend
npm install
npm run build
cd ../backend

# 2. Install Python deps
pip install -r requirements.txt

# 3. Collect static files + run migrations
python manage.py collectstatic --no-input
python manage.py migrate
python manage.py seed_superuser
