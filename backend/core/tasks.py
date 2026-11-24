from celery import shared_task
from django.conf import settings
from django.core.mail import send_mail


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
