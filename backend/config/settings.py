"""Standalone settings for the Master + Users/RBAC + Login + Staff app.

Single settings module. SQLite by default. Decoupled from the full ERP.
"""
import os
import sys
from pathlib import Path
from datetime import timedelta

BASE_DIR = Path(__file__).resolve().parent.parent

# --- Load backend/.env into os.environ (no extra dependency) ---
# Put secrets like GEMINI_API_KEY here (one KEY=value per line). Anything
# already set in the real environment wins over the file.
_env_file = BASE_DIR / '.env'
if _env_file.exists():
    for _line in _env_file.read_text(encoding='utf-8').splitlines():
        _line = _line.strip()
        if not _line or _line.startswith('#') or '=' not in _line:
            continue
        _k, _, _v = _line.partition('=')
        _k, _v = _k.strip(), _v.strip().strip('"').strip("'")
        os.environ.setdefault(_k, _v)

# Apps are imported by bare name (e.g. `import core`) — mirror the ERP's
# layout where backend/apps is on sys.path.
APPS_DIR = BASE_DIR / 'apps'
if str(APPS_DIR) not in sys.path:
    sys.path.insert(0, str(APPS_DIR))

SECRET_KEY = os.environ.get(
    'SECRET_KEY',
    'dev-standalone-insecure-key-change-me-0123456789abcdef',
)
DEBUG = os.environ.get('DEBUG', 'True').lower() in ('1', 'true', 'yes')
ALLOWED_HOSTS = ['*']

INSTALLED_APPS = [
    'django.contrib.admin',
    'django.contrib.auth',
    'django.contrib.contenttypes',
    'django.contrib.sessions',
    'django.contrib.messages',
    'django.contrib.staticfiles',

    # Third-party
    'rest_framework',
    'rest_framework_simplejwt',
    'rest_framework_simplejwt.token_blacklist',
    'corsheaders',
    'django_filters',
    'drf_spectacular',

    # Local
    'common',
    'core',
    'master',
    'rbac',
    'mfa',
    'hr',
    # Purchase + its minimal dependency stubs (no Tally/Zoho)
    'notifications',
    'sales',
    'bank',
    'inventory',
    'ai_parser',
    'finance',
    'purchase',
    'communications',
]

MIDDLEWARE = [
    'corsheaders.middleware.CorsMiddleware',
    'django.middleware.security.SecurityMiddleware',
    'whitenoise.middleware.WhiteNoiseMiddleware',
    'django.contrib.sessions.middleware.SessionMiddleware',
    'django.middleware.common.CommonMiddleware',
    'django.middleware.csrf.CsrfViewMiddleware',
    'django.contrib.auth.middleware.AuthenticationMiddleware',
    'django.contrib.messages.middleware.MessageMiddleware',
    'django.middleware.clickjacking.XFrameOptionsMiddleware',
    # Stashes the current request on a thread-local so signal-based audit
    # handlers (register_audited_model post_save/post_delete) can capture
    # the actor + IP. Without this, every signal-driven AuditLog row logs
    # as "System" instead of the user who made the change.
    'common.audit.AuditRequestMiddleware',
    # Offline PWA replays: a write re-sent with the same Idempotency-Key gets
    # its stored answer back instead of creating a second record.
    'common.idempotency.IdempotencyMiddleware',
]

ROOT_URLCONF = 'config.urls'

TEMPLATES = [
    {
        'BACKEND': 'django.template.backends.django.DjangoTemplates',
        'DIRS': [BASE_DIR / 'templates'],
        'APP_DIRS': True,
        'OPTIONS': {
            'context_processors': [
                'django.template.context_processors.debug',
                'django.template.context_processors.request',
                'django.contrib.auth.context_processors.auth',
                'django.contrib.messages.context_processors.messages',
            ],
        },
    },
]

WSGI_APPLICATION = 'config.wsgi.application'

# --- Database: SQLite by default (set DB_ENGINE=postgresql to switch) ---
DB_ENGINE = os.environ.get('DB_ENGINE', 'sqlite3')
if DB_ENGINE == 'sqlite3':
    _sqlite_path = os.environ.get('SQLITE_PATH')
    DATABASES = {
        'default': {
            'ENGINE': 'django.db.backends.sqlite3',
            'NAME': _sqlite_path if _sqlite_path else BASE_DIR / 'db.sqlite3',
            'OPTIONS': {'timeout': 60},
        }
    }
else:
    _db_options = {}
    if os.environ.get('DB_SSLMODE'):
        _db_options['sslmode'] = os.environ['DB_SSLMODE']
    DATABASES = {
        'default': {
            'ENGINE': 'django.db.backends.postgresql',
            'NAME': os.environ.get('DB_NAME', 'master_standalone'),
            'USER': os.environ.get('DB_USER', 'postgres'),
            'PASSWORD': os.environ.get('DB_PASSWORD', 'postgres'),
            'HOST': os.environ.get('DB_HOST', 'localhost'),
            'PORT': os.environ.get('DB_PORT', '5432'),
            'OPTIONS': _db_options,
            'CONN_MAX_AGE': 600,
            'CONN_HEALTH_CHECKS': True,
        }
    }

AUTH_PASSWORD_VALIDATORS = [
    {'NAME': 'django.contrib.auth.password_validation.UserAttributeSimilarityValidator'},
    {'NAME': 'django.contrib.auth.password_validation.MinimumLengthValidator'},
    {'NAME': 'django.contrib.auth.password_validation.CommonPasswordValidator'},
    {'NAME': 'django.contrib.auth.password_validation.NumericPasswordValidator'},
]

LANGUAGE_CODE = 'en-us'
TIME_ZONE = 'Asia/Kolkata'
USE_I18N = True
USE_TZ = True

STATIC_URL = 'static/'
STATIC_ROOT = BASE_DIR / 'staticfiles'
MEDIA_URL = 'media/'
MEDIA_ROOT = BASE_DIR / 'media'

# Frontend is deployed separately on Vercel — no longer served from here
WHITENOISE_ROOT = None
STATICFILES_DIRS = []

# --- Cloudflare R2 file storage (S3-compatible) ---
_R2_ACCOUNT_ID = os.environ.get('R2_ACCOUNT_ID', '')
_R2_ACCESS_KEY = os.environ.get('R2_ACCESS_KEY_ID', '')
_R2_SECRET_KEY = os.environ.get('R2_SECRET_ACCESS_KEY', '')
_R2_BUCKET = os.environ.get('R2_BUCKET_NAME', 'erp-purchase-files')

if _R2_ACCESS_KEY and _R2_SECRET_KEY:
    STORAGES = {
        "default": {
            "BACKEND": "storages.backends.s3boto3.S3Boto3Storage",
            "OPTIONS": {
                "access_key": _R2_ACCESS_KEY,
                "secret_key": _R2_SECRET_KEY,
                "bucket_name": _R2_BUCKET,
                "endpoint_url": f"https://{_R2_ACCOUNT_ID}.r2.cloudflarestorage.com",
                "default_acl": None,
                "signature_version": "s3v4",
                "querystring_auth": True,
                "file_overwrite": False,
                "location": "",
            },
        },
        "staticfiles": {
            "BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage",
        },
    }
    MEDIA_URL = f"https://{_R2_ACCOUNT_ID}.r2.cloudflarestorage.com/{_R2_BUCKET}/"
else:
    STORAGES = {
        "default": {
            "BACKEND": "django.core.files.storage.FileSystemStorage",
        },
        "staticfiles": {
            "BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage",
        },
    }

DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'

# --- DRF ---
REST_FRAMEWORK = {
    'DEFAULT_AUTHENTICATION_CLASSES': [
        'core.authentication.RevocableJWTAuthentication',
    ],
    'DEFAULT_PERMISSION_CLASSES': [
        'rest_framework.permissions.IsAuthenticated',
    ],
    'DEFAULT_PAGINATION_CLASS': 'common.pagination.StandardResultsSetPagination',
    'PAGE_SIZE': 100,
    'DEFAULT_FILTER_BACKENDS': [
        'django_filters.rest_framework.DjangoFilterBackend',
        'rest_framework.filters.SearchFilter',
        'rest_framework.filters.OrderingFilter',
    ],
    'DEFAULT_SCHEMA_CLASS': 'drf_spectacular.openapi.AutoSchema',
    'EXCEPTION_HANDLER': 'common.exceptions.custom_exception_handler',
    'DEFAULT_RENDERER_CLASSES': [
        'rest_framework.renderers.JSONRenderer',
    ],
    'DEFAULT_THROTTLE_CLASSES': [
        'core.throttling.ResilientScopedRateThrottle',
    ],
    'DEFAULT_THROTTLE_RATES': {
        'inbox_poll': '10/hour',
        'login': '20/min',
    },
}

SIMPLE_JWT = {
    'ACCESS_TOKEN_LIFETIME': timedelta(hours=1),
    'REFRESH_TOKEN_LIFETIME': timedelta(days=7),
    'ROTATE_REFRESH_TOKENS': True,
    'BLACKLIST_AFTER_ROTATION': True,
    'UPDATE_LAST_LOGIN': True,
    'ALGORITHM': 'HS256',
    'SIGNING_KEY': SECRET_KEY,
    'AUTH_TOKEN_CLASSES': ('rest_framework_simplejwt.tokens.AccessToken',),
    'USER_ID_FIELD': 'id',
    'USER_ID_CLAIM': 'user_id',
}

SPECTACULAR_SETTINGS = {
    'TITLE': 'Master / Users / Staff API',
    'VERSION': '1.0.0',
}

# --- CORS (frontend dev server) ---
CORS_ALLOW_ALL_ORIGINS = True
CORS_ALLOW_CREDENTIALS = True
# The frontend lives on another origin (Vercel). A browser sends a custom
# request header cross-origin ONLY if the preflight lists it — so the three
# headers the offline PWA uses must be allowed here, or every request that
# carries them dies in the browser as a "network error" and gets retried:
#   Idempotency-Key   — common/idempotency.py (replay-safe writes)
#   X-Offline-Replay  — marks a replay from the outbox
#   X-If-Updated-At   — common/concurrency.py (stale-edit check → 409)
from corsheaders.defaults import default_headers as _cors_default_headers  # noqa: E402
CORS_ALLOW_HEADERS = (*_cors_default_headers, 'idempotency-key', 'x-offline-replay', 'x-if-updated-at')
# Let the app read the "this was a replayed answer" marker.
CORS_EXPOSE_HEADERS = ['Idempotent-Replayed']

CSRF_TRUSTED_ORIGINS = [
    'https://lancererp.azurewebsites.net',
    'https://victorious-meadow-0e2e50800.4.azurestaticapps.net',
]

# Cache (LocMem — ResilientScopedRateThrottle fails open if absent).
CACHES = {
    'default': {
        'BACKEND': 'django.core.cache.backends.locmem.LocMemCache',
    }
}

LOGGING = {
    'version': 1,
    'disable_existing_loggers': False,
    'handlers': {
        'console': {'class': 'logging.StreamHandler'},
    },
    'root': {
        'handlers': ['console'],
        'level': 'WARNING',
    },
    'loggers': {
        'django': {
            'handlers': ['console'],
            'level': 'INFO',
            'propagate': False,
        },
    },
}

# --- Email (SMTP via Google Workspace) ---
EMAIL_BACKEND = 'django.core.mail.backends.smtp.EmailBackend'
EMAIL_HOST = 'smtp.gmail.com'
EMAIL_PORT = 587
EMAIL_USE_TLS = True
EMAIL_HOST_USER = os.environ.get('EMAIL_HOST_USER', '')
EMAIL_HOST_PASSWORD = os.environ.get('EMAIL_HOST_PASSWORD', '')
DEFAULT_FROM_EMAIL = os.environ.get('DEFAULT_FROM_EMAIL', EMAIL_HOST_USER)

# Per-company and generic email credentials loaded from env vars.
# Company-prefixed: UAI_PURCHASE_EMAIL_HOST_USER, UAI_PURCHASE_FROM_EMAIL, …
# Generic (fallback): PURCHASE_EMAIL_HOST_USER, PURCHASE_FROM_EMAIL, …
_EMAIL_SUFFIXES = ('_EMAIL_HOST_USER', '_EMAIL_HOST_PASSWORD', '_EMAIL_HOST', '_EMAIL_PORT', '_FROM_EMAIL')
for _env_key, _env_val in os.environ.items():
    if 'PURCHASE' not in _env_key and 'SALES' not in _env_key:
        continue
    for _sfx in _EMAIL_SUFFIXES:
        if _env_key.endswith(_sfx):
            globals()[_env_key] = _env_val
            break

# --- WebAuthn (passkey / biometric login) ---
WEBAUTHN_RP_ID = os.environ.get('WEBAUTHN_RP_ID', 'localhost')
WEBAUTHN_RP_NAME = os.environ.get('WEBAUTHN_RP_NAME', 'ERP Master')
WEBAUTHN_ORIGIN = os.environ.get('WEBAUTHN_ORIGIN', 'http://localhost:5273')
