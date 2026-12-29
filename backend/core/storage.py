import boto3
from botocore.client import Config
from django.conf import settings


def get_s3_client(endpoint_url=None):
    return boto3.client(
        's3',
        endpoint_url=endpoint_url or settings.AWS_S3_ENDPOINT_URL,
        aws_access_key_id=settings.AWS_ACCESS_KEY_ID,
        aws_secret_access_key=settings.AWS_SECRET_ACCESS_KEY,
        config=Config(signature_version='s3v4', s3={'addressing_style': 'path'}),
        region_name=getattr(settings, 'AWS_S3_REGION_NAME', 'us-east-1'),
    )


def ensure_bucket_exists():
    s3 = get_s3_client()
    bucket = settings.AWS_STORAGE_BUCKET_NAME
    existing = [b['Name'] for b in s3.list_buckets().get('Buckets', [])]
    if bucket not in existing:
        s3.create_bucket(Bucket=bucket)


def generate_presigned_upload_url(object_key: str, content_type: str, expires_in: int = 900) -> str:
    ensure_bucket_exists()
    s3 = get_s3_client(endpoint_url=settings.AWS_S3_PUBLIC_URL)
    return s3.generate_presigned_url(
        'put_object',
        Params={
            'Bucket': settings.AWS_STORAGE_BUCKET_NAME,
            'Key': object_key,
            'ContentType': content_type,
        },
        ExpiresIn=expires_in,
    )


def generate_presigned_download_url(object_key: str, expires_in: int = 3600) -> str:
    s3 = get_s3_client(endpoint_url=settings.AWS_S3_PUBLIC_URL)
    return s3.generate_presigned_url(
        'get_object',
        Params={
            'Bucket': settings.AWS_STORAGE_BUCKET_NAME,
            'Key': object_key,
        },
        ExpiresIn=expires_in,
    )
