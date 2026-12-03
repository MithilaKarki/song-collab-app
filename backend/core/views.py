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
        get_token(request)
        return Response(
            {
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

        return Response(
            {
                "owned": SongListSerializer(owned, many=True).data,
                "collaborating": SongListSerializer(collaborating, many=True).data,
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
        config=BotoConfig(signature_version="s3v4"),
        region_name="us-east-1",
    )


def _generate_presigned_get(s3_key: str, expires_in: int = 3600) -> str:
    s3 = _get_public_s3_client()
    return s3.generate_presigned_url(
        "get_object",
        Params={"Bucket": settings.AWS_STORAGE_BUCKET_NAME, "Key": s3_key},
        ExpiresIn=expires_in,
    )


def _generate_presigned_put(s3_key: str, content_type: str, expires_in: int = 900) -> str:
    s3 = _get_public_s3_client()
    return s3.generate_presigned_url(
        "put_object",
        Params={
            "Bucket": settings.AWS_STORAGE_BUCKET_NAME,
            "Key": s3_key,
            "ContentType": content_type,
        },
        ExpiresIn=expires_in,
    )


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

        process_take_audio.delay(str(take.id))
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

        if take.status != Take.Status.PROPOSED:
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
