from google.oauth2 import id_token
from google.auth.transport import requests as google_requests
from rest_framework.decorators import api_view, permission_classes
from django.conf import settings
from django.contrib.auth import login, logout
from django.db import transaction
from django.db.models import Count, Q
from django.http import Http404
from django.middleware.csrf import get_token
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import status
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import Invitation, Part, Song, SongMembership, User
from .permissions import IsSongOwner, get_membership_or_404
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

@api_view(['POST'])
@permission_classes([AllowAny])
def google_login(request):
    credential = (request.data.get('credential') or '').strip()
    if not credential:
        return Response({'detail': 'Google credential token is required.'}, status=status.HTTP_400_BAD_REQUEST)

    client_id = settings.GOOGLE_CLIENT_ID
    if not client_id:
        return Response({'detail': 'GOOGLE_CLIENT_ID is not configured on the server.'}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

    try:
        idinfo = id_token.verify_oauth2_token(
            credential,
            google_requests.Request(),
            client_id,
        )
    except ValueError:
        return Response({'detail': 'Invalid or expired Google token.'}, status=status.HTTP_401_UNAUTHORIZED)

    email = (idinfo.get('email') or '').strip().lower()
    if not email or not idinfo.get('email_verified'):
        return Response({'detail': 'Google account email is not verified.'}, status=status.HTTP_400_BAD_REQUEST)

    name = (idinfo.get('name') or email.split('@')[0]).strip()
    picture = (idinfo.get('picture') or '').strip()
    sub = (idinfo.get('sub') or '').strip() or None

    user, created = User.objects.get_or_create(
        email=email,
        defaults={
            'full_name': name,
            'avatar_url': picture,
            'google_sub': sub,
        },
    )
    if not created:
        updated_fields = []
        if name and not user.full_name:
            user.full_name = name
            updated_fields.append('full_name')
        if picture and user.avatar_url != picture:
            user.avatar_url = picture
            updated_fields.append('avatar_url')
        if sub and not user.google_sub:
            user.google_sub = sub
            updated_fields.append('google_sub')
        if updated_fields:
            user.save(update_fields=updated_fields)

    login(request, user, backend='django.contrib.auth.backends.ModelBackend')
    return Response(UserSerializer(user).data)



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
                parts_count=Count("parts", filter=Q(parts__deleted_at__isnull=True), distinct=True),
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
    permission_classes = [IsAuthenticated]

    def get(self, request, song_id):
        membership = get_membership_or_404(request.user, song_id)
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
        membership = get_membership_or_404(request.user, song_id)
        if membership.role != SongMembership.Role.OWNER:
            raise PermissionDenied("Only the song owner can update song details.")

        serializer = SongCreateUpdateSerializer(
            membership.song, data=request.data, partial=True
        )
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)


class PartCreateView(APIView):
    permission_classes = [IsAuthenticated, IsSongOwner]

    def post(self, request, song_id):
        song = request.song_membership.song
        max_parts = settings.SONGSYNC_CONFIG["MAX_PARTS_PER_SONG"]

        active_parts = song.parts.filter(deleted_at__isnull=True)
        if active_parts.count() >= max_parts:
            raise ValidationError(
                {"detail": f"A song cannot have more than {max_parts} active parts."}
            )

        serializer = PartSerializer(data=request.data, context={"song": song})
        serializer.is_valid(raise_exception=True)

        assigned_to_id = serializer.validated_data.pop("assigned_to_id", None)
        part = Part.objects.create(
            song=song,
            name=serializer.validated_data["name"],
            position=active_parts.count(),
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
        song = request.song_membership.song
        part = get_object_or_404(Part, id=part_id, song=song, deleted_at__isnull=True)

        part.deleted_at = timezone.now()
        part.save(update_fields=["deleted_at"])

        remaining = list(song.parts.filter(deleted_at__isnull=True).order_by("position"))
        for idx, item in enumerate(remaining):
            if item.position != idx:
                item.position = idx
                item.save(update_fields=["position"])

        return Response(status=status.HTTP_204_NO_CONTENT)


class PartReorderView(APIView):
    permission_classes = [IsAuthenticated, IsSongOwner]

    @transaction.atomic
    def post(self, request, song_id):
        song = request.song_membership.song
        serializer = PartReorderSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        part_ids = serializer.validated_data["part_ids"]
        active_parts = {
            p.id: p for p in song.parts.filter(deleted_at__isnull=True)
        }

        if set(part_ids) != set(active_parts.keys()) or len(part_ids) != len(active_parts):
            raise ValidationError(
                {"part_ids": "Must provide all active part IDs in the new order."}
            )

        for idx, pid in enumerate(part_ids):
            part = active_parts[pid]
            if part.position != idx:
                part.position = idx
                part.save(update_fields=["position"])

        ordered = song.parts.filter(deleted_at__isnull=True).order_by("position")
        return Response(PartSerializer(ordered, many=True).data)


class InvitationCreateView(APIView):
    permission_classes = [IsAuthenticated, IsSongOwner]

    def post(self, request, song_id):
        song = request.song_membership.song
        serializer = InvitationSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        email = serializer.validated_data["email"]
        role = serializer.validated_data.get("role", Invitation.InviteRole.COLLABORATOR)

        if email == request.user.email:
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

        send_invitation_email_task.delay(
            recipient_email=invite.email,
            song_title=song.title,
            inviter_name=request.user.full_name or request.user.email,
            role=invite.role,
            token=str(invite.token),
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
        return Response(
            {
                "id": str(invite.id),
                "song_id": str(invite.song_id),
                "song_title": invite.song.title,
                "invited_by": UserSerializer(invite.invited_by).data,
                "invited_email": invite.email,
                "current_user_email": request.user.email,
                "email_matches": request.user.email == invite.email,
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
            raise ValidationError({"detail": f"This invitation is {invite.status.lower()}."})

        if invite.is_expired:
            raise ValidationError({"detail": "This invitation link has expired."})

        if request.user.email != invite.email:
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
