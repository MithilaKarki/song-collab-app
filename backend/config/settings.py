import os
import environ
from pathlib import Path

# Build paths inside the project: backend/
BASE_DIR = Path(__file__).resolve().parent.parent
# Root repo folder: song-collab-app/ (where .env lives)
ROOT_DIR = BASE_DIR.parent

env = environ.Env(
    DEBUG=(bool, False),
)
# Read the shared .env file from the root folder
environ.Env.read_env(ROOT_DIR / ".env")

SECRET_KEY = env("SECRET_KEY", default=env("DJANGO_SECRET_KEY", default="dev-secret-key"))
DEBUG = env.bool("DEBUG", default=env.bool("DJANGO_DEBUG", default=False))
ALLOWED_HOSTS = env.list("ALLOWED_HOSTS", default=["localhost", "127.0.0.1"])

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    # Third-party apps
    "rest_framework",
    "corsheaders",
    # Local apps
    "core",
]

GOOGLE_CLIENT_ID = os.getenv('GOOGLE_CLIENT_ID', '')

MIDDLEWARE = [
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "config.wsgi.application"

# PostgreSQL Database (reads DATABASE_URL from .env)
DATABASES = {
    "default": env.db("DATABASE_URL", default="sqlite:///db.sqlite3"),
}

# Custom Passwordless User Model
AUTH_USER_MODEL = "core.User"

LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True

STATIC_URL = "static/"
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# CORS & Session Cookies (allows Vite at localhost:5173 to send HttpOnly cookies)
CORS_ALLOWED_ORIGINS = env.list("CORS_ALLOWED_ORIGINS", default=["http://localhost:5173", "http://localhost:5174", "http://localhost:5175", "https://song-collab-app.vercel.app"])
CORS_ALLOW_CREDENTIALS = True
CSRF_TRUSTED_ORIGINS = env.list("CSRF_TRUSTED_ORIGINS", default=["http://localhost:5173", "http://localhost:5174", "http://localhost:5175", "https://song-collab-app.vercel.app"])

SESSION_COOKIE_HTTPONLY = True
SESSION_COOKIE_SAMESITE = "None" if not DEBUG else "Lax"
SESSION_COOKIE_SECURE = not DEBUG
CSRF_COOKIE_SAMESITE = "None" if not DEBUG else "Lax"
CSRF_COOKIE_SECURE = not DEBUG

# Django REST Framework & Standardized Error Handler
REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [
        "rest_framework.authentication.SessionAuthentication",
    ],
    "DEFAULT_PERMISSION_CLASSES": [
        "rest_framework.permissions.IsAuthenticated",
    ],
    "EXCEPTION_HANDLER": "core.exceptions.custom_exception_handler",
}

# Production / Gmail SMTP Email Configuration
EMAIL_HOST_USER = env("EMAIL_HOST_USER", default="")
EMAIL_BACKEND = env("EMAIL_BACKEND", default=("django.core.mail.backends.smtp.EmailBackend" if EMAIL_HOST_USER else "django.core.mail.backends.console.EmailBackend"))
EMAIL_HOST = env("EMAIL_HOST", default="smtp.gmail.com")
EMAIL_PORT = env.int("EMAIL_PORT", default=587)
EMAIL_USE_TLS = env.bool("EMAIL_USE_TLS", default=True)
EMAIL_USE_SSL = env.bool("EMAIL_USE_SSL", default=False)
EMAIL_HOST_USER = env("EMAIL_HOST_USER", default="")
EMAIL_HOST_PASSWORD = env("EMAIL_HOST_PASSWORD", default="")
DEFAULT_FROM_EMAIL = env("DEFAULT_FROM_EMAIL", default=EMAIL_HOST_USER or "noreply@songsync.local")


# Celery + Redis
CELERY_BROKER_URL = env("REDIS_URL", default="redis://localhost:6379/0")
CELERY_RESULT_BACKEND = env("REDIS_URL", default="redis://localhost:6379/0")
CELERY_TASK_ALWAYS_EAGER = env.bool("CELERY_TASK_ALWAYS_EAGER", default=(not bool(os.getenv("REDIS_URL", "").strip())))

# SongSync Domain Limits (loaded from .env so nothing is hardcoded)
SONGSYNC_CONFIG = {
    "MAX_PARTS_PER_SONG": env.int("MAX_PARTS_PER_SONG", default=10),
    "INVITE_EXPIRY_DAYS": env.int("INVITE_EXPIRY_DAYS", default=7),
    "BPM_MIN": env.int("BPM_MIN", default=20),
    "BPM_MAX": env.int("BPM_MAX", default=300),
    "TEST_RECORDING_MAX_SECONDS": env.int("TEST_RECORDING_MAX_SECONDS", default=30),
}

# MinIO / S3 Audio Storage
AWS_S3_ENDPOINT_URL = os.getenv('AWS_S3_ENDPOINT_URL', 'http://localhost:9000')
AWS_S3_PUBLIC_URL = os.getenv('AWS_S3_PUBLIC_URL', 'http://localhost:9000')
AWS_ACCESS_KEY_ID = os.getenv('AWS_ACCESS_KEY_ID', 'minioadmin')
AWS_SECRET_ACCESS_KEY = os.getenv('AWS_SECRET_ACCESS_KEY', 'minioadmin')
AWS_STORAGE_BUCKET_NAME = os.getenv('AWS_STORAGE_BUCKET_NAME', 'songsync-audio')
AWS_S3_REGION_NAME = os.getenv("AWS_S3_REGION_NAME", "us-east-1")

MAX_TAKE_BYTES = 100 * 1024 * 1024  # 100 MB limit per client spec
MAX_TAKE_SECONDS = 600              # 10 minutes limit per client spec




# Ensure production Vercel domain is always permitted
if "https://song-collab-app.vercel.app" not in CORS_ALLOWED_ORIGINS:
    CORS_ALLOWED_ORIGINS.append("https://song-collab-app.vercel.app")
if "https://song-collab-app.vercel.app" not in CSRF_TRUSTED_ORIGINS:
    CSRF_TRUSTED_ORIGINS.append("https://song-collab-app.vercel.app")


# Ensure production Vercel domain is always permitted
if "https://song-collab-app.vercel.app" not in CORS_ALLOWED_ORIGINS:
    CORS_ALLOWED_ORIGINS.append("https://song-collab-app.vercel.app")
if "https://song-collab-app.vercel.app" not in CSRF_TRUSTED_ORIGINS:
    CSRF_TRUSTED_ORIGINS.append("https://song-collab-app.vercel.app")

FRONTEND_URL = env("FRONTEND_URL", default=("http://localhost:5175" if DEBUG else "https://song-collab-app." + "vercel.app"))

import sys
if "test" in sys.argv or env.bool("USE_SQLITE", default=False):
    CELERY_TASK_ALWAYS_EAGER = True
    CELERY_TASK_STORE_EAGER_RESULT = False
