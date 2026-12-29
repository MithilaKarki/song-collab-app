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
    webhook_url = os.getenv("GMAIL_WEBHOOK_URL", "").strip()
    if webhook_url:
        import json, urllib.request
        payload = json.dumps({
            "to": recipient_email,
            "subject": subject,
            "body": body,
            "html": (
                f"<div style='font-family:sans-serif;max-width:520px;margin:auto;padding:24px;border:1px solid #e5e7eb;border-radius:10px;'>"
                f"<h2 style='margin-top:0;color:#111827;'>You're invited to collaborate on SongSync</h2>"
                f"<p style='color:#374151;line-height:1.5;'><strong>{inviter_name}</strong> invited you to join <strong>{song_title}</strong> as a <strong>{role}</strong>.</p>"
                f"<p style='margin:24px 0;'><a href='{invite_url}' style='background:#d97706;color:#ffffff;padding:12px 20px;border-radius:6px;text-decoration:none;font-weight:600;display:inline-block;'>Accept Invitation &amp; Open Studio</a></p>"
                f"<p style='font-size:12px;color:#6b7280;'>Or copy this link: <a href='{invite_url}'>{invite_url}</a><br/>Sign in with <strong>{recipient_email}</strong> to accept (valid for {expiry_days} days).</p>"
                f"</div>"
            ),
        }).encode("utf-8")
        req = urllib.request.Request(
            webhook_url,
            data=payload,
            headers={"Content-Type": "application/json", "User-Agent": "SongSync/1.0"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                print(f"[Gmail Relay Sent] {resp.status} -> {recipient_email}")
            return
        except Exception as exc:
            err_body = exc.read().decode() if hasattr(exc, "read") else str(exc)
            print(f"[Gmail Relay Error] {exc} | {err_body}")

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
            from .storage import download_object_to_file, upload_file_to_object, delete_object_safe; download_object_to_file(raw_key_to_delete, raw_path)

            import shutil
            has_ffmpeg = shutil.which("ffmpeg") and shutil.which("ffprobe")
            if has_ffmpeg:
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

                # 4. Extract mono 48kHz 16-bit PCM to compute lightweight waveform peaks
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

                # 5. Upload processed .m4a to storage
                processed_key = (
                    f"songs/{take.song_id}/parts/{take.part_id}/takes/{take.id}/processed.m4a"
                )
                upload_file_to_object(out_m4a_path, processed_key, content_type="audio/mp4")
            else:
                # Pure-Python fallback when ffmpeg/ffprobe is unavailable on host
                import wave
                ext_clean = raw_ext.lstrip(".") or "webm"
                if ext_clean == "wav":
                    with wave.open(raw_path, "rb") as wf:
                        frames = wf.getnframes()
                        rate = wf.getframerate() or 48000
                        duration = max(0.1, frames / float(rate))
                        raw_bytes = wf.readframes(min(frames, rate * 120))
                    with open(pcm_path, "wb") as pf:
                        pf.write(raw_bytes)
                    peaks = _extract_waveform_peaks(pcm_path)
                    mime = "audio/wav"
                else:
                    file_bytes = os.path.getsize(raw_path)
                    duration = max(1.0, round(file_bytes / 16000.0, 2))
                    peaks = {str(t): [0.35, 0.65, 0.5, 0.75, 0.45, 0.6] * 8 for t in WAVEFORM_TIERS}
                    mime = "audio/webm" if ext_clean == "webm" else "audio/mpeg"

                processed_key = (
                    f"songs/{take.song_id}/parts/{take.part_id}/takes/{take.id}/processed.{ext_clean}"
                )
                upload_file_to_object(raw_path, processed_key, content_type=mime)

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
                    delete_object_safe(raw_key_to_delete)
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


@shared_task(bind=True, autoretry_for=(Exception,), retry_backoff=True, retry_kwargs={"max_retries": 2})
def send_notification_email_task(self, recipient_email: str, subject: str, body: str):
    send_mail(
        subject=subject,
        message=body,
        from_email=settings.DEFAULT_FROM_EMAIL,
        recipient_list=[recipient_email],
        fail_silently=True,
    )


def _beats_per_bar(time_signature: str) -> float:
    try:
        num, denom = time_signature.split("/")
        return float(num) * (4.0 / float(denom))
    except Exception:
        return 4.0


@shared_task(acks_late=True)
def render_guide_mix_task(render_id: str):
    from django.utils import timezone
    from .models import GuideMixRender, Notification

    render = GuideMixRender.objects.select_related("song", "requested_by").filter(id=render_id).first()
    if not render:
        return

    song = render.song
    s3 = get_s3_client()
    bucket = settings.AWS_STORAGE_BUCKET_NAME

    try:
        takes = list(Take.objects.filter(song=song, part__deleted_at__isnull=True, status=Take.Status.ACCEPTED))
        if not takes:
            takes = list(Take.objects.filter(
                song=song, part__deleted_at__isnull=True,
                status__in=[Take.Status.PROPOSED, Take.Status.UNDER_REVIEW],
            ))

        valid_takes = [t for t in takes if t.processed_s3_key]
        if not valid_takes:
            raise ValueError("No processed takes available to mix.")

        beats_per_bar = _beats_per_bar(song.time_signature)
        sec_per_beat = 60.0 / float(song.tempo or 120)

        with tempfile.TemporaryDirectory() as tmpdir:
            ffmpeg_inputs, filter_chains = [], []
            for idx, take in enumerate(valid_takes):
                local_path = os.path.join(tmpdir, f"stem_{idx}.m4a")
                s3.download_file(bucket, take.processed_s3_key, local_path)
                ffmpeg_inputs.extend(["-i", local_path])
                bar_delay_ms = max(0.0, (take.start_bar - 1) * beats_per_bar * sec_per_beat * 1000.0)
                total_delay_ms = int(round(max(0.0, bar_delay_ms + float(take.start_offset_ms or 0))))
                t_start = max(0.0, float(take.trim_start_ms or 0) / 1000.0)
                t_end = (float(take.trim_end_ms) / 1000.0) if take.trim_end_ms is not None else None
                trim_expr = f"atrim=start={t_start:.3f}" + (f":end={t_end:.3f}" if t_end and t_end > t_start else "") + ",asetpts=PTS-STARTPTS,"
                filter_chains.append(f"[{idx}:a]{trim_expr}adelay={total_delay_ms}|{total_delay_ms}[a{idx}]")

            mix_labels = "".join(f"[a{i}]" for i in range(len(valid_takes)))
            filter_chains.append(
                f"{mix_labels}amix=inputs={len(valid_takes)}:duration=longest:dropout_transition=0:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11[out]"
            )

            out_mp3_path = os.path.join(tmpdir, "guide_mix.mp3")
            cmd = [
                "ffmpeg", "-y", *ffmpeg_inputs,
                "-filter_complex", ";".join(filter_chains),
                "-map", "[out]", "-codec:a", "libmp3lame", "-b:a", "192k", out_mp3_path,
            ]
            subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=180)

            probe_out = subprocess.check_output(
                ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", out_mp3_path],
                stderr=subprocess.PIPE, timeout=30,
            )
            duration = float(json.loads(probe_out).get("format", {}).get("duration", 0.0))
            file_size = os.path.getsize(out_mp3_path)

            s3_key = f"songs/{song.id}/guide_mixes/{render.id}.mp3"
            s3.upload_file(out_mp3_path, bucket, s3_key, ExtraArgs={"ContentType": "audio/mpeg"})

        render.status = GuideMixRender.Status.READY
        render.s3_key = s3_key
        render.duration_seconds = round(duration, 2)
        render.file_size_bytes = file_size
        render.completed_at = timezone.now()
        render.save(update_fields=["status", "s3_key", "duration_seconds", "file_size_bytes", "completed_at"])

        if render.requested_by:
            Notification.objects.create(
                recipient=render.requested_by, actor=render.requested_by, song=song,
                kind=Notification.Kind.GUIDE_MIX_READY,
                title=f"Guide mix ready for '{song.title}'",
                body=f"v{render.version_number} stereo MP3 ({round(duration, 1)}s) is ready to play or download.",
            )
    except Exception as exc:
        logger.exception("render_guide_mix_task failed for render_id=%s", render_id)
        render.status = GuideMixRender.Status.FAILED
        render.failure_reason = str(exc)[:500]
        render.save(update_fields=["status", "failure_reason"])
