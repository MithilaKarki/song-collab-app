import os
import shutil
import boto3
from botocore.client import Config
from django.conf import settings

LOCAL_MEDIA_DIR = os.path.join(os.getenv("TMPDIR", "/tmp"), "songsync-media")


def is_local_storage() -> bool:
    ep = getattr(settings, "AWS_S3_ENDPOINT_URL", "") or ""
    return (not ep) or ("localhost" in ep) or ("127.0.0.1" in ep)


def get_s3_client(endpoint_url=None):
    return boto3.client(
        "s3",
        endpoint_url=endpoint_url or settings.AWS_S3_ENDPOINT_URL,
        aws_access_key_id=settings.AWS_ACCESS_KEY_ID,
        aws_secret_access_key=settings.AWS_SECRET_ACCESS_KEY,
        config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
        region_name=getattr(settings, "AWS_S3_REGION_NAME", "us-east-1"),
    )


def ensure_bucket_exists():
    if is_local_storage():
        os.makedirs(LOCAL_MEDIA_DIR, exist_ok=True)
        return
    s3 = get_s3_client()
    bucket = settings.AWS_STORAGE_BUCKET_NAME
    existing = [b["Name"] for b in s3.list_buckets().get("Buckets", [])]
    if bucket not in existing:
        s3.create_bucket(Bucket=bucket)


def put_object_bytes(object_key: str, data: bytes, content_type: str = "application/octet-stream"):
    if is_local_storage():
        dest = os.path.join(LOCAL_MEDIA_DIR, object_key)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        with open(dest, "wb") as f:
            f.write(data)
        return
    s3 = get_s3_client()
    s3.put_object(
        Bucket=settings.AWS_STORAGE_BUCKET_NAME,
        Key=object_key,
        Body=data,
        ContentType=content_type,
    )


def download_object_to_file(object_key: str, dest_path: str):
    if is_local_storage():
        src = os.path.join(LOCAL_MEDIA_DIR, object_key)
        if not os.path.exists(src):
            raise FileNotFoundError(f"Local media file missing: {object_key}")
        shutil.copyfile(src, dest_path)
        return
    s3 = get_s3_client()
    s3.download_file(settings.AWS_STORAGE_BUCKET_NAME, object_key, dest_path)


def upload_file_to_object(src_path: str, object_key: str, content_type: str = "audio/mp4"):
    if is_local_storage():
        dest = os.path.join(LOCAL_MEDIA_DIR, object_key)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        shutil.copyfile(src_path, dest)
        return
    s3 = get_s3_client()
    s3.upload_file(
        src_path,
        settings.AWS_STORAGE_BUCKET_NAME,
        object_key,
        ExtraArgs={"ContentType": content_type},
    )


def delete_object_safe(object_key: str):
    if not object_key:
        return
    if is_local_storage():
        dest = os.path.join(LOCAL_MEDIA_DIR, object_key)
        if os.path.exists(dest):
            os.remove(dest)
        return
    try:
        get_s3_client().delete_object(Bucket=settings.AWS_STORAGE_BUCKET_NAME, Key=object_key)
    except Exception:
        pass


def generate_presigned_upload_url(object_key: str, content_type: str, expires_in: int = 900) -> str:
    if is_local_storage():
        backend_base = os.getenv("BACKEND_PUBLIC_URL", "https://onrender.com").rstrip("/")
        return f"{backend_base}/api/v1/media/{object_key}"
    ensure_bucket_exists()
    s3 = get_s3_client(endpoint_url=settings.AWS_S3_PUBLIC_URL)
    return s3.generate_presigned_url(
        "put_object",
        Params={
            "Bucket": settings.AWS_STORAGE_BUCKET_NAME,
            "Key": object_key,
            "ContentType": content_type,
        },
        ExpiresIn=expires_in,
    )


def generate_presigned_download_url(object_key: str, expires_in: int = 3600) -> str:
    if is_local_storage():
        backend_base = os.getenv("BACKEND_PUBLIC_URL", "https://" + "song-collab-app" + ".onrender.com").rstrip("/")
        return f"{backend_base}/api/v1/media/{object_key}"
    s3 = get_s3_client(endpoint_url=settings.AWS_S3_PUBLIC_URL)
    return s3.generate_presigned_url(
        "get_object",
        Params={
            "Bucket": settings.AWS_STORAGE_BUCKET_NAME,
            "Key": object_key,
        },
        ExpiresIn=expires_in,
    )
