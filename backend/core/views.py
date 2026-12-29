import os
from core.models import GuideMixRender
from django.conf import settings
from django.contrib.auth import login, logout
from django.db import transaction
from django.db.models import Count, Q
from django.http import Http404
from django.middleware.csrf import get_token
from django.shortcuts import get_object_or_404
from django.utils import timezone
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import Invitation, Part, Song, SongMembership, User
from .permissions import IsSongOwner, IsSongOwnerOrReadOnly
from .serializers import (
    DevLoginSerializer,
    InvitationSerializer,
    PartReorderSerializer,
    PartSerializer,
    SongCreateUpdateSerializer,
    SongListSerializer,
    SongMembershipSerializer,
    UserSerializer,
)
from .tasks import send_invitation_email_task



import os
import uuid
import boto3
from botocore.client import Config as BotoConfig
from django.db import transaction
from django.db.models import Max
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import Invitation, Part, Song, SongMembership, SongVersion, Take, User
from .permissions import IsSongMember, IsSongOwner
from .serializers import (
    SongVersionSerializer,
    TakeProposeSerializer,
    TakeRejectSerializer,
    TakeSerializer,
    TakeUploadInitSerializer,
)
from .tasks import process_take_audio

class ConfigView(APIView):
    permission_classes = [AllowAny]

    def get(self, request):
        csrf_token = get_token(request)
        return Response(
            {
                "csrf_token": csrf_token,
                "max_parts_per_song": settings.SONGSYNC_CONFIG["MAX_PARTS_PER_SONG"],
                "invite_expiry_days": settings.SONGSYNC_CONFIG["INVITE_EXPIRY_DAYS"],
                "bpm_min": settings.SONGSYNC_CONFIG["BPM_MIN"],
                "bpm_max": settings.SONGSYNC_CONFIG["BPM_MAX"],
                "test_recording_max_seconds": settings.SONGSYNC_CONFIG[
                    "TEST_RECORDING_MAX_SECONDS"
                ],
                "time_signatures": [
                    {"value": val, "label": label}
                    for val, label in Song.TimeSignature.choices
                ],
                "musical_keys": [
                    {"value": val, "label": label}
                    for val, label in Song.MusicalKey.choices
                ],
            }
        )


class DevLoginView(APIView):
    permission_classes = [AllowAny]

    def post(self, request):
        if not settings.DEBUG:
            raise PermissionDenied("Dev login is disabled in production.")

        serializer = DevLoginSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        email = serializer.validated_data["email"].strip().lower()
        full_name = serializer.validated_data.get("full_name", "").strip()
        if not full_name:
            full_name = email.split("@")[0].replace(".", " ").title()

        user, created = User.objects.get_or_create(
            email=email,
            defaults={"full_name": full_name},
        )
        if not created and serializer.validated_data.get("full_name"):
            user.full_name = full_name
            user.save(update_fields=["full_name"])

        login(request, user, backend="django.contrib.auth.backends.ModelBackend")
        get_token(request)
        return Response({"user": UserSerializer(user).data})


@api_view(["POST"])
@permission_classes([AllowAny])
def google_login(request):
    credential = (request.data.get("credential") or "").strip()
    if not credential:
        return Response(
            {"detail": "Google credential token is required."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    client_id = settings.GOOGLE_CLIENT_ID
    if not client_id:
        return Response(
            {"detail": "GOOGLE_CLIENT_ID is not configured on the server."},
            status=status.HTTP_500_INTERNAL_SERVER_ERROR,
        )

    try:
        idinfo = id_token.verify_oauth2_token(
            credential,
            google_requests.Request(),
            client_id,
        )
    except ValueError:
        return Response(
            {"detail": "Invalid or expired Google token."},
            status=status.HTTP_401_UNAUTHORIZED,
        )

    email = (idinfo.get("email") or "").strip().lower()
    if not email or not idinfo.get("email_verified"):
        return Response(
            {"detail": "Google account email is not verified."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    name = (idinfo.get("name") or email.split("@")[0]).strip()
    picture = (idinfo.get("picture") or "").strip()
    sub = (idinfo.get("sub") or "").strip() or None

    user, created = User.objects.get_or_create(
        email=email,
        defaults={
            "full_name": name,
            "avatar_url": picture,
            "google_sub": sub,
        },
    )
    if not created:
        updated_fields = []
        if name and not user.full_name:
            user.full_name = name
            updated_fields.append("full_name")
        if picture and user.avatar_url != picture:
            user.avatar_url = picture
            updated_fields.append("avatar_url")
        if sub and not user.google_sub:
            user.google_sub = sub
            updated_fields.append("google_sub")
        if updated_fields:
            user.save(update_fields=updated_fields)

    login(request, user, backend="django.contrib.auth.backends.ModelBackend")
    get_token(request)
    return Response({"user": UserSerializer(user).data})


class LogoutView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        logout(request)
        return Response({"detail": "Logged out."})


class MeView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        get_token(request)
        return Response({"user": UserSerializer(request.user).data})


class SongListCreateView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        songs = (
            Song.objects.filter(memberships__user=request.user)
            .select_related("owner")
            .annotate(
                parts_count=Count(
                    "parts", filter=Q(parts__deleted_at__isnull=True), distinct=True
                ),
                members_count=Count("memberships", distinct=True),
            )
            .order_by("-updated_at")
        )

        owned = [s for s in songs if s.owner_id == request.user.id]
        collaborating = [s for s in songs if s.owner_id != request.user.id]

        pending_invites = (
            Invitation.objects.filter(
                email__iexact=request.user.email.strip(),
                status=Invitation.Status.PENDING,
                expires_at__gt=timezone.now(),
            )
            .select_related("song", "invited_by")
            .order_by("-created_at")
        )
        pending_invitations_data = [
            {
                "id": str(inv.id),
                "token": str(inv.token),
                "song_id": str(inv.song_id),
                "song_title": inv.song.title,
                "role": inv.role,
                "invited_by_name": inv.invited_by.full_name or inv.invited_by.email,
                "expires_at": inv.expires_at,
            }
            for inv in pending_invites
        ]

        return Response(
            {
                "owned": SongListSerializer(owned, many=True).data,
                "collaborating": SongListSerializer(collaborating, many=True).data,
                "pending_invitations": pending_invitations_data,
            }
        )

    @transaction.atomic
    def post(self, request):
        serializer = SongCreateUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        song = serializer.save(owner=request.user)
        SongMembership.objects.create(
            song=song,
            user=request.user,
            role=SongMembership.Role.OWNER,
        )
        return Response(
            SongCreateUpdateSerializer(song).data,
            status=status.HTTP_201_CREATED,
        )
class SongDetailView(APIView):
    permission_classes = [IsAuthenticated, IsSongOwnerOrReadOnly]

    def get(self, request, song_id):
        membership = request.song_membership
        song = membership.song

        parts = song.parts.filter(deleted_at__isnull=True).select_related("assigned_to")
        memberships = song.memberships.select_related("user").order_by("joined_at")

        invitations_data = []
        if membership.role == SongMembership.Role.OWNER:
            pending_invites = song.invitations.filter(
                status=Invitation.Status.PENDING
            ).select_related("invited_by")
            invitations_data = InvitationSerializer(pending_invites, many=True).data

        return Response(
            {
                "id": str(song.id),
                "title": song.title,
                "tempo": song.tempo,
                "time_signature": song.time_signature,
                "musical_key": song.musical_key,
                "owner": UserSerializer(song.owner).data,
                "current_user_role": membership.role,
                "parts": PartSerializer(parts, many=True).data,
                "members": SongMembershipSerializer(memberships, many=True).data,
                "invitations": invitations_data,
                "created_at": song.created_at,
                "updated_at": song.updated_at,
            }
        )

    def patch(self, request, song_id):
        song = request.song_membership.song
        serializer = SongCreateUpdateSerializer(song, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)

    def delete(self, request, song_id):
        song = request.song_membership.song
        song.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class PartCreateView(APIView):
    permission_classes = [IsAuthenticated, IsSongOwner]

    @transaction.atomic
    def post(self, request, song_id):
        song = Song.objects.select_for_update().get(id=request.song_membership.song.id)
        max_parts = settings.SONGSYNC_CONFIG["MAX_PARTS_PER_SONG"]

        active_count = song.parts.filter(deleted_at__isnull=True).count()
        if active_count >= max_parts:
            raise ValidationError(
                {"detail": f"A song cannot have more than {max_parts} active parts."}
            )

        serializer = PartSerializer(data=request.data, context={"song": song})
        serializer.is_valid(raise_exception=True)

        assigned_to_id = serializer.validated_data.pop("assigned_to_id", None)
        part = Part.objects.create(
            song=song,
            name=serializer.validated_data["name"],
            position=active_count,
            assigned_to_id=assigned_to_id,
        )
        return Response(PartSerializer(part).data, status=status.HTTP_201_CREATED)


class PartDetailView(APIView):
    permission_classes = [IsAuthenticated, IsSongOwner]

    def patch(self, request, song_id, part_id):
        song = request.song_membership.song
        part = get_object_or_404(Part, id=part_id, song=song, deleted_at__isnull=True)

        serializer = PartSerializer(
            part, data=request.data, partial=True, context={"song": song}
        )
        serializer.is_valid(raise_exception=True)

        if "name" in serializer.validated_data:
            part.name = serializer.validated_data["name"]
        if "assigned_to_id" in serializer.validated_data:
            part.assigned_to_id = serializer.validated_data["assigned_to_id"]
        part.save()

        return Response(PartSerializer(part).data)

    @transaction.atomic
    def delete(self, request, song_id, part_id):
        song = Song.objects.select_for_update().get(id=request.song_membership.song.id)
        part = get_object_or_404(Part, id=part_id, song=song, deleted_at__isnull=True)

        part.deleted_at = timezone.now()
        part.save(update_fields=["deleted_at"])

        remaining = list(song.parts.filter(deleted_at__isnull=True).order_by("position"))
        parts_to_update = []
        for idx, item in enumerate(remaining):
            if item.position != idx:
                item.position = idx
                parts_to_update.append(item)

        if parts_to_update:
            Part.objects.bulk_update(parts_to_update, ["position"])

        return Response(status=status.HTTP_204_NO_CONTENT)


class PartReorderView(APIView):
    permission_classes = [IsAuthenticated, IsSongOwner]

    @transaction.atomic
    def post(self, request, song_id):
        song = Song.objects.select_for_update().get(id=request.song_membership.song.id)
        serializer = PartReorderSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        part_ids = serializer.validated_data["part_ids"]
        active_parts = {p.id: p for p in song.parts.filter(deleted_at__isnull=True)}

        if set(part_ids) != set(active_parts.keys()) or len(part_ids) != len(
            active_parts
        ):
            raise ValidationError(
                {"part_ids": "Must provide all active part IDs in the new order."}
            )

        parts_to_update = []
        for idx, pid in enumerate(part_ids):
            part = active_parts[pid]
            if part.position != idx:
                part.position = idx
                parts_to_update.append(part)

        if parts_to_update:
            Part.objects.bulk_update(parts_to_update, ["position"])

        ordered = song.parts.filter(deleted_at__isnull=True).order_by("position")
        return Response(PartSerializer(ordered, many=True).data)


class InvitationCreateView(APIView):
    permission_classes = [IsAuthenticated, IsSongOwner]

    @transaction.atomic
    def post(self, request, song_id):
        song = request.song_membership.song
        serializer = InvitationSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        email = serializer.validated_data["email"].strip().lower()
        role = serializer.validated_data.get("role", Invitation.InviteRole.COLLABORATOR)

        if email == request.user.email.strip().lower():
            raise ValidationError({"email": "You are already the owner of this song."})

        if SongMembership.objects.filter(song=song, user__email=email).exists():
            raise ValidationError({"email": "This user is already a member of the song."})

        song.invitations.filter(
            email=email, status=Invitation.Status.PENDING
        ).update(status=Invitation.Status.REVOKED)

        invite = Invitation.objects.create(
            song=song,
            invited_by=request.user,
            email=email,
            role=role,
        )

        inviter_name = request.user.full_name or request.user.email
        transaction.on_commit(
            lambda: send_invitation_email_task.delay(
                recipient_email=invite.email,
                song_title=song.title,
                inviter_name=inviter_name,
                role=invite.role,
                token=str(invite.token),
            )
        )

        return Response(
            InvitationSerializer(invite).data,
            status=status.HTTP_201_CREATED,
        )


class InvitationRevokeView(APIView):
    permission_classes = [IsAuthenticated, IsSongOwner]

    def post(self, request, song_id, invite_id):
        song = request.song_membership.song
        invite = get_object_or_404(Invitation, id=invite_id, song=song)

        if invite.status != Invitation.Status.PENDING:
            raise ValidationError({"detail": "Only pending invitations can be revoked."})

        invite.status = Invitation.Status.REVOKED
        invite.save(update_fields=["status"])
        return Response(InvitationSerializer(invite).data)


class MemberRemoveView(APIView):
    permission_classes = [IsAuthenticated, IsSongOwner]

    def delete(self, request, song_id, membership_id):
        song = request.song_membership.song
        target = get_object_or_404(SongMembership, id=membership_id, song=song)
        if target.role == SongMembership.Role.OWNER or target.user_id == request.user.id:
            raise ValidationError({"detail": "The song owner cannot be removed."})
        song.parts.filter(assigned_to=target.user).update(assigned_to=None)
        target.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class InvitationInspectAcceptView(APIView):
    permission_classes = [IsAuthenticated]

    def _get_invite(self, token):
        invite = (
            Invitation.objects.select_related("song", "invited_by")
            .filter(token=token)
            .first()
        )
        if not invite:
            raise Http404("Invitation not found.")
        return invite

    def get(self, request, token):
        invite = self._get_invite(token)
        email_matches = (
            request.user.email.strip().lower() == invite.email.strip().lower()
        )
        return Response(
            {
                "id": str(invite.id),
                "song_id": str(invite.song_id),
                "song_title": invite.song.title,
                "invited_by": UserSerializer(invite.invited_by).data,
                "invited_email": invite.email,
                "current_user_email": request.user.email,
                "email_matches": email_matches,
                "role": invite.role,
                "status": invite.status,
                "is_expired": invite.is_expired,
                "expires_at": invite.expires_at,
            }
        )

    @transaction.atomic
    def post(self, request, token):
        invite = self._get_invite(token)

        if invite.status != Invitation.Status.PENDING:
            raise ValidationError(
                {"detail": f"This invitation is {invite.status.lower()}."}
            )

        if invite.is_expired:
            raise ValidationError({"detail": "This invitation link has expired."})

        if request.user.email.strip().lower() != invite.email.strip().lower():
            raise PermissionDenied(
                f"This invite was sent to {invite.email}. Please sign in with that email address."
            )

        SongMembership.objects.get_or_create(
            song=invite.song,
            user=request.user,
            defaults={"role": invite.role},
        )
        invite.status = Invitation.Status.ACCEPTED
        invite.save(update_fields=["status"])

        return Response(
            {
                "detail": "Invitation accepted!",
                "song_id": str(invite.song_id),
            }
        )

# ==============================================================================
# S3 / MinIO Presigned URL Helpers
# ==============================================================================

def _get_public_s3_client():
    """
    S3 client configured with AWS_S3_PUBLIC_URL so presigned URLs are reachable
    directly by the user's browser (not an internal Docker hostname).
    """
    public_url = getattr(settings, "AWS_S3_PUBLIC_URL", settings.AWS_S3_ENDPOINT_URL)
    return boto3.client(
        "s3",
        endpoint_url=public_url,
        aws_access_key_id=settings.AWS_ACCESS_KEY_ID,
        aws_secret_access_key=settings.AWS_SECRET_ACCESS_KEY,
        config=BotoConfig(signature_version="s3v4", s3={"addressing_style": "path"}),
        region_name=getattr(settings, "AWS_S3_REGION_NAME", "us-east-1"),
    )


def _generate_presigned_get(s3_key: str, expires_in: int = 3600) -> str:
    from .storage import generate_presigned_download_url
    return generate_presigned_download_url(s3_key, expires_in=expires_in)


def _generate_presigned_put(s3_key: str, content_type: str, expires_in: int = 900) -> str:
    from .storage import generate_presigned_upload_url
    return generate_presigned_upload_url(s3_key, content_type, expires_in=expires_in)


def _assert_can_record_on_part(membership: SongMembership, part: Part):
    """
    Listeners cannot upload/record.
    Owners can record on any part.
    Collaborators can only record on parts assigned to them.
    """
    if membership.role == SongMembership.Role.OWNER:
        return None
    if membership.role == SongMembership.Role.COLLABORATOR and part.assigned_to_id == membership.user_id:
        return None
    return Response(
        {"detail": "You do not have permission to record or upload takes on this part."},
        status=status.HTTP_403_FORBIDDEN,
    )


def _serialize_take(take: Take) -> dict:
    return TakeSerializer(take, context={"presign_get": _generate_presigned_get}).data


# ==============================================================================
# Take Upload, Processing, Lifecycle & SongVersion Views
# ==============================================================================

class TakeUploadInitView(APIView):
    """
    POST /api/songs/<song_id>/parts/<part_id>/takes/upload-init/
    Validates file extension & size (<= 100 MB), creates a PROCESSING Take,
    and returns a presigned S3 PUT URL for direct upload to MinIO.
    """
    permission_classes = [IsAuthenticated, IsSongMember]

    def post(self, request, song_id, part_id):
        membership = request.song_membership
        part = get_object_or_404(Part, id=part_id, song_id=song_id, deleted_at__isnull=True)

        denied = _assert_can_record_on_part(membership, part)
        if denied:
            return denied

        serializer = TakeUploadInitSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        take_id = uuid.uuid4()
        ext = os.path.splitext(data["filename"])[1].lower()
        raw_s3_key = f"songs/{song_id}/parts/{part.id}/takes/{take_id}/raw{ext}"

        take = Take.objects.create(
            id=take_id,
            song_id=song_id,
            part=part,
            author=request.user,
            status=Take.Status.PROCESSING,
            start_bar=data["start_bar"],
            start_offset_ms=data.get("start_offset_ms", 0),
            file_size_bytes=data["file_size_bytes"],
            raw_s3_key=raw_s3_key,
        )

        upload_url = _generate_presigned_put(
            s3_key=raw_s3_key,
            content_type=data["content_type"],
        )

        return Response(
            {
                "take": _serialize_take(take),
                "upload_url": upload_url,
                "required_headers": {"Content-Type": data["content_type"]},
            },
            status=status.HTTP_201_CREATED,
        )


class TakeUploadProxyView(APIView):
    """
    POST /api/songs/<song_id>/takes/<take_id>/upload-proxy/
    Relays multipart audio upload through Django -> S3 so browser CORS on S3
    never blocks recordings or file uploads.
    """
    permission_classes = [IsAuthenticated, IsSongMember]

    def post(self, request, song_id, take_id):
        take = get_object_or_404(Take, id=take_id, song_id=song_id)
        if take.author_id != request.user.id:
            return Response(
                {"detail": "Only the take author can upload audio for this take."},
                status=status.HTTP_403_FORBIDDEN,
            )
        uploaded = request.FILES.get("file")
        if not uploaded:
            return Response({"detail": "No audio file provided."}, status=status.HTTP_400_BAD_REQUEST)

        from .storage import put_object_bytes
        try:
            put_object_bytes(
                object_key=take.raw_s3_key,
                data=uploaded.read(),
                content_type=uploaded.content_type or "application/octet-stream",
            )
        except Exception as exc:
            return Response({"detail": f"Audio storage upload failed: {exc}"}, status=status.HTTP_502_BAD_GATEWAY)
        return Response({"status": "uploaded"}, status=status.HTTP_200_OK)


class TakeUploadCompleteView(APIView):
    """
    POST /api/songs/<song_id>/takes/<take_id>/upload-complete/
    Called by frontend after direct S3 PUT succeeds; dispatches Celery task
    to verify <= 10 min duration, transcode to 48kHz stereo AAC, extract waveform
    peaks, and delete the raw upload.
    """
    permission_classes = [IsAuthenticated, IsSongMember]

    def post(self, request, song_id, take_id):
        take = get_object_or_404(Take, id=take_id, song_id=song_id)
        if take.author_id != request.user.id:
            return Response(
                {"detail": "Only the take author can finalize this upload."},
                status=status.HTTP_403_FORBIDDEN,
            )

        if take.status != Take.Status.PROCESSING:
            return Response(
                {"detail": f"Take is already in {take.status} state."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            broker = getattr(settings, "CELERY_BROKER_URL", "") or ""
            if "localhost" in broker or "127.0.0.1" in broker or not broker:
                process_take_audio(str(take.id))
            else:
                process_take_audio.delay(str(take.id))
        except Exception:
            process_take_audio(str(take.id))
        take.refresh_from_db()
        return Response({"take": _serialize_take(take)}, status=status.HTTP_202_ACCEPTED)


class SongTakesListView(APIView):
    """
    GET /api/songs/<song_id>/takes/
    Returns all active/relevant takes for the studio workspace:
    - Current ACCEPTED takes per part
    - All PROPOSED takes (oldest first for owner review queue)
    - Current user's own RECORDED / PROCESSING / PROCESSING_FAILED / REJECTED takes
    """
    permission_classes = [IsAuthenticated, IsSongMember]

    def get(self, request, song_id):
        membership = request.song_membership
        takes_qs = (
            Take.objects.select_related("author", "part")
            .filter(song_id=song_id, part__deleted_at__isnull=True)
            .order_by("created_at")
        )

        # Listeners only need accepted takes for playback; members see proposed + their own drafts
        if membership.role == SongMembership.Role.LISTENER:
            takes = [t for t in takes_qs if t.status == Take.Status.ACCEPTED]
        else:
            takes = [
                t
                for t in takes_qs
                if t.status in {Take.Status.ACCEPTED, Take.Status.PROPOSED}
                or t.author_id == request.user.id
            ]

        return Response(
            {
                "takes": TakeSerializer(
                    takes, many=True, context={"presign_get": _generate_presigned_get}
                ).data
            }
        )


class TakeDetailView(APIView):
    """
    GET /api/songs/<song_id>/takes/<take_id>/ (poll processing status / fresh presigned URL)
    DELETE /api/songs/<song_id>/takes/<take_id>/ (discard own unaccepted take)
    """
    permission_classes = [IsAuthenticated, IsSongMember]

    def get(self, request, song_id, take_id):
        take = get_object_or_404(Take.objects.select_related("author", "part"), id=take_id, song_id=song_id)
        if (
            take.status not in {Take.Status.ACCEPTED, Take.Status.PROPOSED}
            and take.author_id != request.user.id
        ):
            return Response({"detail": "Take not found."}, status=status.HTTP_404_NOT_FOUND)
        return Response({"take": _serialize_take(take)})

    def patch(self, request, song_id, take_id):
        take = get_object_or_404(Take.objects.select_related("author", "part"), id=take_id, song_id=song_id)
        if take.author_id != request.user.id:
            return Response({"detail": "You can only adjust your own takes."}, status=status.HTTP_403_FORBIDDEN)
        if take.status == Take.Status.ACCEPTED:
            return Response({"detail": "Accepted takes cannot be modified."}, status=status.HTTP_400_BAD_REQUEST)
        update_fields = ["updated_at"]
        if "start_bar" in request.data:
            try:
                sb = int(request.data["start_bar"])
                if sb < 1:
                    raise ValueError()
                take.start_bar = sb
                update_fields.append("start_bar")
            except (TypeError, ValueError):
                return Response({"detail": "start_bar must be >= 1."}, status=status.HTTP_400_BAD_REQUEST)
        if "start_offset_ms" in request.data:
            try:
                om = int(request.data["start_offset_ms"])
                if om < -5000 or om > 5000 or om % 10 != 0:
                    raise ValueError()
                take.start_offset_ms = om
                update_fields.append("start_offset_ms")
            except (TypeError, ValueError):
                return Response({"detail": "start_offset_ms must be a 10ms step between -5000 and 5000."}, status=status.HTTP_400_BAD_REQUEST)
        take.save(update_fields=update_fields)
        return Response({"take": _serialize_take(take)})

    def delete(self, request, song_id, take_id):
        take = get_object_or_404(Take, id=take_id, song_id=song_id)
        if take.author_id != request.user.id:
            return Response(
                {"detail": "You can only delete your own takes."},
                status=status.HTTP_403_FORBIDDEN,
            )
        if take.status == Take.Status.ACCEPTED:
            return Response(
                {"detail": "Accepted takes cannot be deleted directly."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        take.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

class TakeProposeView(APIView):
    """
    POST /api/songs/<song_id>/takes/<take_id>/propose/
    Submits a RECORDED take to the song owner's review queue (PROPOSED).
    """
    permission_classes = [IsAuthenticated, IsSongMember]

    def post(self, request, song_id, take_id):
        membership = request.song_membership
        take = get_object_or_404(
            Take.objects.select_related("author", "part"),
            id=take_id,
            song_id=song_id,
            part__deleted_at__isnull=True,
        )

        if take.author_id != request.user.id:
            return Response(
                {"detail": "Only the take author can propose this take."},
                status=status.HTTP_403_FORBIDDEN,
            )

        denied = _assert_can_record_on_part(membership, take.part)
        if denied:
            return denied

        if take.status != Take.Status.RECORDED:
            return Response(
                {"detail": f"Only RECORDED takes can be proposed (current: {take.status})."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        serializer = TakeProposeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        take.status = Take.Status.PROPOSED
        take.proposal_note = serializer.validated_data.get("proposal_note", "")
        take.save(update_fields=["status", "proposal_note", "updated_at"])

        return Response({"take": _serialize_take(take)})


class TakeAcceptView(APIView):
    """
    POST /api/songs/<song_id>/takes/<take_id>/accept/
    Owner-only action:
    - Accepts a PROPOSED take (or owner's own RECORDED take directly)
    - Supersedes any previously ACCEPTED take on that part back to RECORDED
    - Creates an immutable numbered SongVersion snapshot
    """
    permission_classes = [IsAuthenticated, IsSongOwner]

    def post(self, request, song_id, take_id):
        take = get_object_or_404(
            Take.objects.select_related("author", "part", "song"),
            id=take_id,
            song_id=song_id,
            part__deleted_at__isnull=True,
        )

        allowed_statuses = {Take.Status.PROPOSED}
        if take.author_id == request.user.id:
            allowed_statuses.add(Take.Status.RECORDED)

        if take.status not in allowed_statuses:
            return Response(
                {"detail": f"Cannot accept a take in {take.status} state."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        with transaction.atomic():
            # Demote prior accepted take on this part (if any) back to RECORDED
            Take.objects.filter(
                song_id=song_id,
                part_id=take.part_id,
                status=Take.Status.ACCEPTED,
            ).exclude(id=take.id).update(status=Take.Status.RECORDED)

            take.status = Take.Status.ACCEPTED
            take.rejection_reason = ""
            take.save(update_fields=["status", "rejection_reason", "updated_at"])

            # Build full snapshot of active accepted takes across all non-deleted parts
            accepted_takes = Take.objects.filter(
                song_id=song_id,
                part__deleted_at__isnull=True,
                status=Take.Status.ACCEPTED,
            ).values_list("part_id", "id")
            part_takes_map = {str(p_id): str(t_id) for p_id, t_id in accepted_takes}

            last_num = (
                SongVersion.objects.filter(song_id=song_id).aggregate(Max("version_number"))[
                    "version_number__max"
                ]
                or 0
            )
            version = SongVersion.objects.create(
                song_id=song_id,
                version_number=last_num + 1,
                created_by=request.user,
                accepted_take=take,
                part_takes=part_takes_map,
            )

        return Response(
            {
                "take": _serialize_take(take),
                "version": SongVersionSerializer(version).data,
            }
        )


class TakeRejectView(APIView):
    """
    POST /api/songs/<song_id>/takes/<take_id>/reject/
    Owner-only action: rejects a PROPOSED take with a mandatory rejection_reason.
    """
    permission_classes = [IsAuthenticated, IsSongOwner]

    def post(self, request, song_id, take_id):
        take = get_object_or_404(
            Take.objects.select_related("author", "part"),
            id=take_id,
            song_id=song_id,
        )

        if take.status not in (Take.Status.PROPOSED, Take.Status.UNDER_REVIEW):
            return Response(
                {"detail": f"Only PROPOSED takes can be rejected (current: {take.status})."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        serializer = TakeRejectSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        take.status = Take.Status.REJECTED
        take.rejection_reason = serializer.validated_data["rejection_reason"]
        take.save(update_fields=["status", "rejection_reason", "updated_at"])

        return Response({"take": _serialize_take(take)})


class SongVersionListView(APIView):
    """
    GET /api/songs/<song_id>/versions/
    Returns immutable version history and current version number for any song member.
    """
    permission_classes = [IsAuthenticated, IsSongMember]

    def get(self, request, song_id):
        versions = SongVersion.objects.select_related("created_by").filter(song_id=song_id)
        latest = versions.first()
        return Response(
            {
                "current_version_number": latest.version_number if latest else 0,
                "versions": SongVersionSerializer(versions, many=True).data,
            }
        )


def _notify_user(recipient, actor, song, kind, title, body="", take=None):
    from .models import Notification
    from .tasks import send_notification_email_task
    if not recipient or (actor and recipient.id == actor.id):
        return
    Notification.objects.create(
        recipient=recipient, actor=actor, song=song, take=take,
        kind=kind, title=title, body=body,
    )
    if getattr(recipient, "email_notifications_enabled", True) and recipient.email:
        frontend_url = getattr(settings, "FRONTEND_URL", "http://localhost:5173").rstrip("/")
        song_link = f"{frontend_url}/songs/{song.id}" if song else frontend_url
        send_notification_email_task.delay(
            recipient.email, f"[SongSync] {title}", f"{title}\n\n{body}\n\nOpen in SongSync: {song_link}",
        )


class TakeUnderReviewView(APIView):
    permission_classes = [IsAuthenticated, IsSongOwner]

    def post(self, request, song_id, take_id):
        from .models import Notification
        take = get_object_or_404(Take.objects.select_related("author", "part", "song"), id=take_id, song_id=song_id)
        if take.status != Take.Status.PROPOSED:
            return Response({"detail": f"Only PROPOSED takes can be marked under review (current: {take.status})."}, status=status.HTTP_400_BAD_REQUEST)
        take.status = Take.Status.UNDER_REVIEW
        take.save(update_fields=["status", "updated_at"])
        actor_name = request.user.full_name or request.user.email
        _notify_user(
            recipient=take.author, actor=request.user, song=take.song, take=take,
            kind=Notification.Kind.TAKE_UNDER_REVIEW,
            title=f"{actor_name} started reviewing your {take.part.name} take",
            body=f"Your take on '{take.song.title}' ({take.part.name}) is now Under Review.",
        )
        return Response({"take": _serialize_take(take)})


class SongVersionRestoreView(APIView):
    permission_classes = [IsAuthenticated, IsSongOwner]

    def post(self, request, song_id, version_id):
        from django.db import transaction
        from django.db.models import Max
        from .models import Notification, Song, SongMembership, SongVersion
        from .serializers import SongVersionSerializer
        song = get_object_or_404(Song, id=song_id)
        target_version = get_object_or_404(SongVersion, id=version_id, song=song)
        snapshot_map = target_version.part_takes or {}
        with transaction.atomic():
            Take.objects.filter(song=song, status=Take.Status.ACCEPTED).update(status=Take.Status.RECORDED)
            restored_map = {}
            for part_id_str, take_id_str in snapshot_map.items():
                take = Take.objects.filter(id=take_id_str, song=song, part_id=part_id_str, part__deleted_at__isnull=True).first()
                if take and take.status != Take.Status.PROCESSING_FAILED:
                    take.status = Take.Status.ACCEPTED
                    take.rejection_reason = ""
                    take.save(update_fields=["status", "rejection_reason", "updated_at"])
                    restored_map[part_id_str] = str(take.id)
            last_num = SongVersion.objects.filter(song=song).aggregate(Max("version_number"))["version_number__max"] or 0
            new_version = SongVersion.objects.create(
                song=song, version_number=last_num + 1, created_by=request.user,
                restored_from=target_version, part_takes=restored_map,
            )
        actor_name = request.user.full_name or request.user.email
        for m in SongMembership.objects.filter(song=song).select_related("user"):
            _notify_user(
                recipient=m.user, actor=request.user, song=song,
                kind=Notification.Kind.VERSION_RESTORED,
                title=f"Restored v{target_version.version_number} on '{song.title}'",
                body=f"{actor_name} restored snapshot v{target_version.version_number} as v{new_version.version_number}.",
            )
        return Response({"version": SongVersionSerializer(new_version).data, "current_version_number": new_version.version_number})


class TakeCommentListCreateView(APIView):
    permission_classes = [IsAuthenticated, IsSongMember]

    def get(self, request, song_id, take_id):
        from .models import TakeComment
        from .serializers import TakeCommentSerializer
        take = get_object_or_404(Take, id=take_id, song_id=song_id)
        comments = TakeComment.objects.filter(take=take).select_related("author", "resolved_by").prefetch_related("replies__author")
        return Response({"comments": TakeCommentSerializer(comments, many=True).data})

    def post(self, request, song_id, take_id):
        from .models import Notification, TakeComment
        from .serializers import TakeCommentCreateSerializer, TakeCommentSerializer
        take = get_object_or_404(Take.objects.select_related("author", "part", "song"), id=take_id, song_id=song_id)
        serializer = TakeCommentCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        comment = TakeComment.objects.create(
            song=take.song, take=take, author=request.user,
            timestamp_ms=serializer.validated_data["timestamp_ms"],
            body=serializer.validated_data["body"].strip(),
        )
        actor_name = request.user.full_name or request.user.email
        _notify_user(
            recipient=take.author, actor=request.user, song=take.song, take=take,
            kind=Notification.Kind.COMMENT_ADDED,
            title=f"{actor_name} commented at {comment.timestamp_ms / 1000.0:.1f}s on {take.part.name}",
            body=comment.body,
        )
        return Response({"comment": TakeCommentSerializer(comment).data}, status=status.HTTP_201_CREATED)


class TakeCommentReplyCreateView(APIView):
    permission_classes = [IsAuthenticated, IsSongMember]

    def post(self, request, song_id, take_id, comment_id):
        from .models import Notification, TakeComment, TakeCommentReply
        from .serializers import TakeCommentReplyCreateSerializer, TakeCommentReplySerializer
        comment = get_object_or_404(TakeComment.objects.select_related("author", "take__author", "take__part", "song"), id=comment_id, take_id=take_id, song_id=song_id)
        serializer = TakeCommentReplyCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        reply = TakeCommentReply.objects.create(comment=comment, author=request.user, body=serializer.validated_data["body"].strip())
        actor_name = request.user.full_name or request.user.email
        for recipient in {comment.author, comment.take.author}:
            _notify_user(
                recipient=recipient, actor=request.user, song=comment.song, take=comment.take,
                kind=Notification.Kind.COMMENT_REPLY,
                title=f"{actor_name} replied on {comment.take.part.name}",
                body=reply.body,
            )
        return Response({"reply": TakeCommentReplySerializer(reply).data}, status=status.HTTP_201_CREATED)


class TakeCommentResolveView(APIView):
    permission_classes = [IsAuthenticated, IsSongMember]

    def post(self, request, song_id, take_id, comment_id):
        from django.utils import timezone
        from .models import TakeComment
        from .serializers import TakeCommentSerializer
        comment = get_object_or_404(TakeComment.objects.select_related("author", "take__author", "song"), id=comment_id, take_id=take_id, song_id=song_id)
        if request.user.id not in {comment.author_id, comment.take.author_id, comment.song.owner_id}:
            return Response({"detail": "Not allowed to resolve this thread."}, status=status.HTTP_403_FORBIDDEN)
        comment.is_resolved = not comment.is_resolved
        comment.resolved_by = request.user if comment.is_resolved else None
        comment.resolved_at = timezone.now() if comment.is_resolved else None
        comment.save(update_fields=["is_resolved", "resolved_by", "resolved_at"])
        return Response({"comment": TakeCommentSerializer(comment).data})


class NotificationListView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        from .models import Notification
        from .serializers import NotificationSerializer
        pending_invites = (
            Invitation.objects.filter(
                email__iexact=request.user.email.strip(),
                status=Invitation.Status.PENDING,
                expires_at__gt=timezone.now(),
            )
            .select_related("song", "invited_by")
            .order_by("-created_at")
        )
        invite_items = [
            {
                "id": f"invite-{inv.id}",
                "kind": "INVITATION_RECEIVED",
                "title": f"Studio Invite: {inv.song.title}",
                "body": f"{inv.invited_by.full_name or inv.invited_by.email} invited you as {inv.role}.",
                "song_id": str(inv.song_id),
                "invite_token": str(inv.token),
                "take_id": None,
                "is_read": False,
                "created_at": inv.created_at,
            }
            for inv in pending_invites
        ]
        qs = Notification.objects.filter(recipient=request.user).select_related("actor", "song")
        serialized = NotificationSerializer(qs[:40], many=True).data
        return Response(
            {
                "unread_count": qs.filter(is_read=False).count() + len(invite_items),
                "notifications": invite_items + serialized,
            }
        )


class NotificationMarkReadView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        from .models import Notification
        notif_id = request.data.get("notification_id")
        qs = Notification.objects.filter(recipient=request.user, is_read=False)
        if notif_id:
            qs = qs.filter(id=notif_id)
        updated = qs.update(is_read=True)
        return Response({"marked_read": updated, "unread_count": Notification.objects.filter(recipient=request.user, is_read=False).count()})


class UserPreferencesView(APIView):
    permission_classes = [IsAuthenticated]

    def patch(self, request):
        from .serializers import UserPreferencesSerializer, UserSerializer
        serializer = UserPreferencesSerializer(request.user, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response({"user": UserSerializer(request.user).data})


class GuideMixListCreateView(APIView):
    permission_classes = [IsAuthenticated, IsSongMember]

    def get(self, request, song_id):
        from .models import GuideMixRender
        from .serializers import GuideMixRenderSerializer
        latest = GuideMixRender.objects.filter(song_id=song_id).select_related("requested_by").first()
        return Response({"guide_mix": GuideMixRenderSerializer(latest).data if latest else None})

    def post(self, request, song_id):
        from django.db.models import Max
        from .models import GuideMixRender, Song, SongVersion
        from .serializers import GuideMixRenderSerializer
        from .tasks import render_guide_mix_task
        song = get_object_or_404(Song, id=song_id)
        in_flight = GuideMixRender.objects.filter(song=song, status=GuideMixRender.Status.PROCESSING).first()
        if in_flight:
            return Response({"guide_mix": GuideMixRenderSerializer(in_flight).data}, status=status.HTTP_202_ACCEPTED)
        current_ver = SongVersion.objects.filter(song=song).aggregate(Max("version_number"))["version_number__max"] or 0
        render = GuideMixRender.objects.create(song=song, requested_by=request.user, version_number=current_ver, status=GuideMixRender.Status.PROCESSING)
        render_guide_mix_task.delay(str(render.id))
        return Response({"guide_mix": GuideMixRenderSerializer(render).data}, status=status.HTTP_202_ACCEPTED)


class TakeTrimView(APIView):
    permission_classes = [IsAuthenticated, IsSongMember]

    def patch(self, request, song_id, take_id):
        take = get_object_or_404(Take, id=take_id, song_id=song_id)
        if request.song_membership.role != SongMembership.Role.OWNER and take.author_id != request.user.id:
            return Response({"detail": "Not permitted to edit this take."}, status=status.HTTP_403_FORBIDDEN)
        max_ms = int(round((take.duration_seconds or 0) * 1000))
        t_start = max(0, int(request.data.get("trim_start_ms", take.trim_start_ms or 0)))
        raw_end = request.data.get("trim_end_ms", take.trim_end_ms)
        t_end = int(raw_end) if raw_end is not None else None
        if t_end is not None:
            t_end = min(max_ms, t_end) if max_ms > 0 else t_end
            if t_end <= t_start + 100:
                return Response({"detail": "Trim end must be at least 100ms after trim start."}, status=status.HTTP_400_BAD_REQUEST)
        take.trim_start_ms = t_start
        take.trim_end_ms = t_end
        if "start_bar" in request.data:
            take.start_bar = max(1, int(request.data["start_bar"]))
        if "start_offset_ms" in request.data:
            take.start_offset_ms = int(request.data["start_offset_ms"])
        take.save(update_fields=["trim_start_ms", "trim_end_ms", "start_bar", "start_offset_ms", "updated_at"])
        return Response({"take": _serialize_take(take)})


class TakeSplitView(APIView):
    permission_classes = [IsAuthenticated, IsSongMember]

    def post(self, request, song_id, take_id):
        take = get_object_or_404(Take, id=take_id, song_id=song_id)
        if request.song_membership.role != SongMembership.Role.OWNER and take.author_id != request.user.id:
            return Response({"detail": "Not permitted to split this take."}, status=status.HTTP_403_FORBIDDEN)
        max_ms = int(round((take.duration_seconds or 0) * 1000))
        cur_start = int(take.trim_start_ms or 0)
        cur_end = int(take.trim_end_ms) if take.trim_end_ms is not None else max_ms
        split_ms = int(request.data.get("split_at_ms", 0))
        if split_ms <= cur_start + 150 or split_ms >= cur_end - 150:
            return Response({"detail": "Place the playhead inside the clip (at least 0.15s from edges) to split."}, status=status.HTTP_400_BAD_REQUEST)
        second_offset_ms = int(take.start_offset_ms or 0) + (split_ms - cur_start)
        second_take = Take.objects.create(
            song=take.song, part=take.part, author=take.author, status=Take.Status.RECORDED,
            start_bar=take.start_bar, start_offset_ms=second_offset_ms,
            trim_start_ms=split_ms, trim_end_ms=take.trim_end_ms,
            duration_seconds=take.duration_seconds, file_size_bytes=take.file_size_bytes,
            raw_s3_key=take.raw_s3_key, processed_s3_key=take.processed_s3_key,
            waveform_peaks=take.waveform_peaks, proposal_note=f"Split clip ({split_ms / 1000:.1f}s–{cur_end / 1000:.1f}s)",
        )
        take.trim_end_ms = split_ms
        take.save(update_fields=["trim_end_ms", "updated_at"])
        return Response({"first_take": _serialize_take(take), "second_take": _serialize_take(second_take)}, status=status.HTTP_201_CREATED)


# === SPRINT 4 VIEWS ===
from django.utils.text import slugify
from .models import PartJoinRequest, SectionMarker, SongRelease
from .serializers import OpenPartSerializer, PartJoinRequestSerializer, SectionMarkerSerializer, SongReleaseSerializer


class SongSaveMixVersionView(APIView):
    permission_classes = [IsAuthenticated, IsSongOwner]

    def post(self, request, song_id):
        song = get_object_or_404(Song, id=song_id)
        part_mix = request.data.get("part_mix")
        if not isinstance(part_mix, dict):
            return Response({"detail": "part_mix must be a JSON object."}, status=status.HTTP_400_BAD_REQUEST)
        latest = SongVersion.objects.filter(song=song).order_by("-version_number").first()
        next_num = (latest.version_number if latest else 0) + 1
        version = SongVersion.objects.create(
            song=song,
            version_number=next_num,
            created_by=request.user,
            part_takes=dict(latest.part_takes) if latest else {},
            part_mix=part_mix,
        )
        return Response({"version": SongVersionSerializer(version).data}, status=status.HTTP_201_CREATED)


class SectionMarkerListCreateView(APIView):
    permission_classes = [IsAuthenticated, IsSongMember]

    def get(self, request, song_id):
        markers = SectionMarker.objects.filter(song_id=song_id)
        return Response({"sections": SectionMarkerSerializer(markers, many=True).data})

    def post(self, request, song_id):
        if request.song_membership.role != SongMembership.Role.OWNER:
            return Response({"detail": "Only the song owner can add section markers."}, status=status.HTTP_403_FORBIDDEN)
        song = get_object_or_404(Song, id=song_id)
        ser = SectionMarkerSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        start_bar = ser.validated_data.get("start_bar", 1)
        end_bar = max(start_bar, ser.validated_data.get("end_bar", start_bar + 3))
        marker = SectionMarker.objects.create(song=song, label=ser.validated_data["label"].strip(), start_bar=start_bar, end_bar=end_bar)
        return Response({"section": SectionMarkerSerializer(marker).data}, status=status.HTTP_201_CREATED)


class SectionMarkerDetailView(APIView):
    permission_classes = [IsAuthenticated, IsSongOwner]

    def patch(self, request, song_id, section_id):
        marker = get_object_or_404(SectionMarker, id=section_id, song_id=song_id)
        if "label" in request.data:
            marker.label = str(request.data["label"]).strip() or marker.label
        if "start_bar" in request.data:
            marker.start_bar = max(1, int(request.data["start_bar"]))
        if "end_bar" in request.data:
            marker.end_bar = max(marker.start_bar, int(request.data["end_bar"]))
        marker.save()
        return Response({"section": SectionMarkerSerializer(marker).data})

    def delete(self, request, song_id, section_id):
        get_object_or_404(SectionMarker, id=section_id, song_id=song_id).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class OpenPartsBoardView(APIView):
    permission_classes = [AllowAny]

    def get(self, request):
        qs = Part.objects.select_related("song", "song__owner").filter(is_open=True, deleted_at__isnull=True)
        instrument = request.query_params.get("instrument", "").strip()
        if instrument:
            qs = qs.filter(Q(name__icontains=instrument) | Q(brief__icontains=instrument))
        return Response({"open_parts": OpenPartSerializer(qs, many=True).data})


class PartJoinRequestCreateView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request, part_id):
        part = get_object_or_404(Part, id=part_id, is_open=True, deleted_at__isnull=True)
        if SongMembership.objects.filter(song=part.song, user=request.user).exists():
            return Response({"detail": "You are already a member of this song."}, status=status.HTTP_400_BAD_REQUEST)
        if PartJoinRequest.objects.filter(part=part, applicant=request.user, status=PartJoinRequest.Status.PENDING).exists():
            return Response({"detail": "You already have a pending request for this part."}, status=status.HTTP_400_BAD_REQUEST)
        note = str(request.data.get("note", "")).strip()[:500]
        req = PartJoinRequest.objects.create(part=part, applicant=request.user, note=note)
        return Response({"request": PartJoinRequestSerializer(req).data}, status=status.HTTP_201_CREATED)


class SongJoinRequestListView(APIView):
    permission_classes = [IsAuthenticated, IsSongOwner]

    def get(self, request, song_id):
        qs = PartJoinRequest.objects.select_related("part", "applicant").filter(part__song_id=song_id)
        return Response({"requests": PartJoinRequestSerializer(qs, many=True).data})


class PartJoinRequestDecideView(APIView):
    permission_classes = [IsAuthenticated, IsSongOwner]

    @transaction.atomic
    def post(self, request, song_id, request_id):
        join_req = get_object_or_404(PartJoinRequest, id=request_id, part__song_id=song_id)
        decision = str(request.data.get("decision", "")).upper()
        if decision not in {"APPROVED", "DECLINED"}:
            return Response({"detail": "Decision must be APPROVED or DECLINED."}, status=status.HTTP_400_BAD_REQUEST)
        join_req.status = decision
        join_req.decided_by = request.user
        join_req.decided_at = timezone.now()
        join_req.save(update_fields=["status", "decided_by", "decided_at"])
        if decision == "APPROVED":
            SongMembership.objects.get_or_create(song=join_req.part.song, user=join_req.applicant, defaults={"role": SongMembership.Role.COLLABORATOR})
            if not join_req.part.assigned_to_id:
                join_req.part.assigned_to = join_req.applicant
                join_req.part.is_open = False
                join_req.part.save(update_fields=["assigned_to", "is_open"])
        return Response({"request": PartJoinRequestSerializer(join_req).data})


class SongReleaseListCreateView(APIView):
    permission_classes = [IsAuthenticated, IsSongMember]

    def get(self, request, song_id):
        qs = SongRelease.objects.select_related("version", "mixdown").filter(song_id=song_id)
        return Response({"releases": SongReleaseSerializer(qs, many=True).data})

    def post(self, request, song_id):
        if request.song_membership.role != SongMembership.Role.OWNER:
            return Response({"detail": "Only the song owner can publish a release."}, status=status.HTTP_403_FORBIDDEN)
        song = get_object_or_404(Song, id=song_id)
        mixdown = get_object_or_404(GuideMixRender, id=request.data.get("mixdown_id"), song=song, status=GuideMixRender.Status.READY)
        version = SongVersion.objects.filter(song=song, version_number=mixdown.version_number).first() or SongVersion.objects.filter(song=song).first()
        if not version:
            return Response({"detail": "Save at least one song version before publishing."}, status=status.HTTP_400_BAD_REQUEST)
        title = str(request.data.get("title") or song.title).strip()[:150]
        credits = request.data.get("credits")
        if not isinstance(credits, list):
            credits = [{"name": (p.assigned_to.full_name or p.assigned_to.email) if p.assigned_to else (song.owner.full_name or song.owner.email), "part": p.name} for p in song.parts.filter(deleted_at__isnull=True)]
        slug = f"{slugify(title) or 'songsync-release'}-v{version.version_number}-{uuid.uuid4().hex[:6]}"
        release = SongRelease.objects.create(song=song, version=version, mixdown=mixdown, published_by=request.user, slug=slug, title=title, credits=credits, allow_download=bool(request.data.get("allow_download", False)))
        return Response({"release": SongReleaseSerializer(release).data}, status=status.HTTP_201_CREATED)


class SongReleaseDetailView(APIView):
    permission_classes = [IsAuthenticated, IsSongOwner]

    def patch(self, request, song_id, release_id):
        release = get_object_or_404(SongRelease, id=release_id, song_id=song_id)
        for field in ["title", "credits", "allow_download", "is_published"]:
            if field in request.data:
                setattr(release, field, request.data[field])
        release.save()
        return Response({"release": SongReleaseSerializer(release).data})

    def delete(self, request, song_id, release_id):
        get_object_or_404(SongRelease, id=release_id, song_id=song_id).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class PublicReleaseDetailView(APIView):
    permission_classes = [AllowAny]

    def get(self, request, slug):
        release = get_object_or_404(SongRelease.objects.select_related("song", "version", "mixdown"), slug=slug, is_published=True)
        data = SongReleaseSerializer(release).data
        data.update({"tempo": release.song.tempo, "time_signature": release.song.time_signature, "musical_key": release.song.musical_key, "download_allowed": bool(release.allow_download)})
        return Response({"release": data})


class LocalMediaServeView(APIView):
    permission_classes = [AllowAny]

    def get(self, request, object_key):
        from django.http import FileResponse, Http404
        from .storage import LOCAL_MEDIA_DIR
        safe_path = os.path.normpath(os.path.join(LOCAL_MEDIA_DIR, object_key))
        if not safe_path.startswith(os.path.abspath(LOCAL_MEDIA_DIR)) or not os.path.isfile(safe_path):
            raise Http404("Audio file not found.")
        return FileResponse(open(safe_path, "rb"))
