import array
import json
import logging
import math
import os
import subprocess
import tempfile

from celery import shared_task
from django.conf import settings
from django.core.mail import send_mail

from .models import Take
from .storage import get_s3_client

logger = logging.getLogger(__name__)


@shared_task(
    bind=True,
    autoretry_for=(Exception,),
    retry_backoff=True,
    retry_kwargs={"max_retries": 3},
)
def send_invitation_email_task(
    self, recipient_email, song_title, inviter_name, role, token
):
    frontend_url = getattr(settings, "FRONTEND_URL", "http://localhost:5173").rstrip(
        "/"
    )
    invite_url = f"{frontend_url}/invite/{token}"
    expiry_days = settings.SONGSYNC_CONFIG["INVITE_EXPIRY_DAYS"]

    subject = f"{inviter_name} invited you to collaborate on '{song_title}'"
    body = (
        f"Hi,\n\n"
        f"{inviter_name} invited you to join '{song_title}' on SongSync as a {role}.\n\n"
        f"Click the link below to accept your invitation (valid for {expiry_days} days):\n"
        f"{invite_url}\n\n"
        f"Note: You must sign in with {recipient_email} to accept this invite."
    )
    send_mail(
        subject=subject,
        message=body,
        from_email=settings.DEFAULT_FROM_EMAIL,
        recipient_list=[recipient_email],
        fail_silently=False,
    )


WAVEFORM_TIERS = (256, 1024, 4096)  # samples per bucket at 48kHz (~5.3ms, ~21.3ms, ~85.3ms)


def _extract_waveform_peaks(raw_pcm_path: str) -> dict[str, list[float]]:
    """
    Extracts 3-tier normalized peak envelopes (0.0 - 1.0) from 48kHz mono s16le PCM.
    Tiers correspond to 256, 1024, and 4096 samples per bucket.
    """
    file_size = os.path.getsize(raw_pcm_path)
    total_samples = file_size // 2
    if total_samples <= 0:
        return {str(tier): [0.0] for tier in WAVEFORM_TIERS}

    samples = array.array("h")
    with open(raw_pcm_path, "rb") as f:
        samples.frombytes(f.read(total_samples * 2))

    # Compute finest tier (256 samples/bucket) directly from PCM
    base_tier = WAVEFORM_TIERS[0]
    base_peaks: list[float] = []
    for start in range(0, len(samples), base_tier):
        chunk = samples[start : start + base_tier]
        if not chunk:
            continue
        peak = max(abs(min(chunk)), max(chunk)) / 32768.0
        base_peaks.append(round(min(1.0, peak), 4))

    if not base_peaks:
        base_peaks = [0.0]

    # Downsample coarser tiers (1024 = 4x256, 4096 = 16x256) by max-pooling
    tiers: dict[str, list[float]] = {str(base_tier): base_peaks}
    for tier in WAVEFORM_TIERS[1:]:
        factor = tier // base_tier
        pooled = [
            max(base_peaks[i : i + factor])
            for i in range(0, len(base_peaks), factor)
        ]
        tiers[str(tier)] = pooled or [0.0]

    return tiers
@shared_task(acks_late=True)
def process_take_audio(take_id: str):
    take = Take.objects.filter(id=take_id).first()
    if not take:
        logger.warning("process_take_audio called for missing Take id=%s", take_id)
        return

    if take.status != Take.Status.PROCESSING:
        logger.info(
            "Skipping process_take_audio for Take id=%s with status=%s",
            take_id,
            take.status,
        )
        return

    s3 = get_s3_client()
    bucket = settings.AWS_STORAGE_BUCKET_NAME
    raw_key_to_delete = take.raw_s3_key
    max_take_seconds = settings.SONGSYNC_CONFIG.get(
        "MAX_TAKE_SECONDS", getattr(settings, "MAX_TAKE_SECONDS", 600)
    )

    try:
        if not raw_key_to_delete:
            raise ValueError("Missing raw S3 object key for take.")

        with tempfile.TemporaryDirectory() as tmpdir:
            raw_ext = os.path.splitext(raw_key_to_delete)[1] or ".bin"
            raw_path = os.path.join(tmpdir, f"input{raw_ext}")
            out_m4a_path = os.path.join(tmpdir, "processed.m4a")
            pcm_path = os.path.join(tmpdir, "peaks.pcm")

            # 1. Download original upload from MinIO/S3
            s3.download_file(bucket, raw_key_to_delete, raw_path)

            # 2. Probe duration via ffprobe
            probe_cmd = [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "json",
                raw_path,
            ]
            probe_out = subprocess.check_output(
                probe_cmd, stderr=subprocess.PIPE, timeout=30
            )
            duration = float(
                json.loads(probe_out).get("format", {}).get("duration", 0.0)
            )

            if duration <= 0:
                raise ValueError("Uploaded file contains no valid audio stream.")
            if duration > max_take_seconds:
                max_mins = max_take_seconds // 60
                raise ValueError(
                    f"Audio exceeds the {max_mins}-minute maximum duration."
                )

            # 3. Convert to universal AAC (.m4a) at 48kHz stereo 192kbps
            convert_cmd = [
                "ffmpeg",
                "-y",
                "-i",
                raw_path,
                "-vn",
                "-ac",
                "2",
                "-ar",
                "48000",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-movflags",
                "+faststart",
                out_m4a_path,
            ]
            subprocess.run(
                convert_cmd,
                check=True,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=300,
            )

            # 4. Extract mono 8kHz 16-bit PCM to compute lightweight waveform peaks
            pcm_cmd = [
                "ffmpeg",
                "-y",
                "-i",
                out_m4a_path,
                "-ac",
                "1",
                "-ar",
                "48000",
                "-f",
                "s16le",
                pcm_path,
            ]
            subprocess.run(
                pcm_cmd,
                check=True,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=120,
            )
            peaks = _extract_waveform_peaks(pcm_path)

            # 5. Upload processed .m4a to MinIO/S3
            processed_key = (
                f"songs/{take.song_id}/parts/{take.part_id}/takes/{take.id}/processed.m4a"
            )
            s3.upload_file(
                out_m4a_path,
                bucket,
                processed_key,
                ExtraArgs={"ContentType": "audio/mp4"},
            )

            # 6. Persist database state BEFORE deleting the raw source file
            take.processed_s3_key = processed_key
            take.duration_seconds = round(duration, 3)
            take.waveform_peaks = peaks
            take.status = Take.Status.RECORDED
            take.failure_reason = ""
            take.save(
                update_fields=[
                    "processed_s3_key",
                    "duration_seconds",
                    "waveform_peaks",
                    "status",
                    "failure_reason",
                    "updated_at",
                ]
            )

            # 7. Delete original upload per client storage rule
            if raw_key_to_delete and raw_key_to_delete != processed_key:
                try:
                    s3.delete_object(Bucket=bucket, Key=raw_key_to_delete)
                except Exception:
                    logger.exception(
                        "Failed to delete raw S3 object %s for Take %s",
                        raw_key_to_delete,
                        take.id,
                    )

    except subprocess.TimeoutExpired:
        logger.exception("FFmpeg/FFprobe timed out for Take %s", take.id)
        take.status = Take.Status.PROCESSING_FAILED
        take.failure_reason = "Audio processing timed out."
        take.save(update_fields=["status", "failure_reason", "updated_at"])

    except subprocess.CalledProcessError as exc:
        stderr_msg = (
            exc.stderr.decode("utf-8", errors="replace").strip()
            if exc.stderr
            else str(exc)
        )
        logger.exception("FFmpeg/FFprobe failed for Take %s: %s", take.id, stderr_msg)
        take.status = Take.Status.PROCESSING_FAILED
        take.failure_reason = f"Audio processing error: {stderr_msg}"[:500]
        take.save(update_fields=["status", "failure_reason", "updated_at"])

    except Exception as exc:
        logger.exception("Unexpected error processing Take %s", take.id)
        take.status = Take.Status.PROCESSING_FAILED
        take.failure_reason = str(exc)[:500]
        take.save(update_fields=["status", "failure_reason", "updated_at"])
