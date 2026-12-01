from celery import shared_task
from django.conf import settings
from django.core.mail import send_mail
import array
import json
import math
import os
import subprocess
import tempfile
from celery import shared_task
from django.conf import settings
from .models import Take
from .storage import get_s3_client

@shared_task
def send_invitation_email_task(recipient_email, song_title, inviter_name, role, token):
    invite_url = f"http://localhost:5173/invite/{token}"
    subject = f"{inviter_name} invited you to collaborate on '{song_title}'"
    body = (
        f"Hi,\n\n"
        f"{inviter_name} invited you to join '{song_title}' on SongSync as a {role}.\n\n"
        f"Click the link below to accept your invitation (valid for "
        f"{settings.SONGSYNC_CONFIG['INVITE_EXPIRY_DAYS']} days):\n"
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

def _extract_waveform_peaks(raw_pcm_path: str, num_peaks: int = 200) -> list[float]:
    file_size = os.path.getsize(raw_pcm_path)
    total_samples = file_size // 2  # 16-bit signed PCM = 2 bytes per sample
    if total_samples <= 0:
        return [0.0] * num_peaks

    chunk_samples = max(1, total_samples // num_peaks)
    peaks = []
    with open(raw_pcm_path, 'rb') as f:
        for _ in range(num_peaks):
            raw_bytes = f.read(chunk_samples * 2)
            if not raw_bytes:
                peaks.append(0.0)
                continue
            samples = array.array('h')
            samples.frombytes(raw_bytes[: len(raw_bytes) - (len(raw_bytes) % 2)])
            if not samples:
                peaks.append(0.0)
                continue
            sum_sq = sum(s * s for s in samples)
            rms = math.sqrt(sum_sq / len(samples)) / 32768.0
            peaks.append(round(min(1.0, rms * 1.8), 4))
    return peaks


@shared_task
def process_take_audio(take_id: str):
    take = Take.objects.filter(id=take_id).first()
    if not take:
        return

    s3 = get_s3_client()
    bucket = settings.AWS_STORAGE_BUCKET_NAME

    try:
        with tempfile.TemporaryDirectory() as tmpdir:
            raw_ext = os.path.splitext(take.raw_s3_key)[1] or '.bin'
            raw_path = os.path.join(tmpdir, f'input{raw_ext}')
            out_m4a_path = os.path.join(tmpdir, 'processed.m4a')
            pcm_path = os.path.join(tmpdir, 'peaks.pcm')

            # 1. Download original upload from MinIO
            s3.download_file(bucket, take.raw_s3_key, raw_path)

            # 2. Probe duration via ffprobe
            probe_cmd = [
                'ffprobe', '-v', 'error',
                '-show_entries', 'format=duration',
                '-of', 'json', raw_path,
            ]
            probe_out = subprocess.check_output(probe_cmd, stderr=subprocess.STDOUT)
            duration = float(json.loads(probe_out).get('format', {}).get('duration', 0.0))

            if duration <= 0:
                raise ValueError('Uploaded file contains no valid audio stream.')
            if duration > settings.MAX_TAKE_SECONDS:
                raise ValueError('Audio exceeds the 10-minute maximum duration.')

            # 3. Convert to universal AAC (.m4a) at 48kHz stereo 192kbps
            convert_cmd = [
                'ffmpeg', '-y', '-i', raw_path,
                '-vn', '-ac', '2', '-ar', '48000',
                '-c:a', 'aac', '-b:a', '192k',
                '-movflags', '+faststart',
                out_m4a_path,
            ]
            subprocess.run(convert_cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)

            # 4. Extract mono 8kHz 16-bit PCM to compute lightweight waveform peaks
            pcm_cmd = [
                'ffmpeg', '-y', '-i', out_m4a_path,
                '-ac', '1', '-ar', '8000', '-f', 's16le',
                pcm_path,
            ]
            subprocess.run(pcm_cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            peaks = _extract_waveform_peaks(pcm_path, num_peaks=200)

            # 5. Upload processed .m4a to MinIO
            processed_key = f"songs/{take.song_id}/parts/{take.part_id}/takes/{take.id}/processed.m4a"
            s3.upload_file(
                out_m4a_path,
                bucket,
                processed_key,
                ExtraArgs={'ContentType': 'audio/mp4'},
            )

            # 6. Delete original upload per client storage rule
            if take.raw_s3_key:
                s3.delete_object(Bucket=bucket, Key=take.raw_s3_key)

            take.processed_s3_key = processed_key
            take.duration_seconds = round(duration, 3)
            take.waveform_peaks = peaks
            take.status = Take.Status.RECORDED
            take.failure_reason = ''
            take.save(update_fields=[
                'processed_s3_key', 'duration_seconds', 'waveform_peaks',
                'status', 'failure_reason', 'updated_at',
            ])

    except Exception as exc:
        take.status = Take.Status.PROCESSING_FAILED
        take.failure_reason = str(exc)[:500]
        take.save(update_fields=['status', 'failure_reason', 'updated_at'])