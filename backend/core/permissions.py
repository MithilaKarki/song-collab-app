from django.http import Http404
from rest_framework.permissions import SAFE_METHODS, BasePermission

from .models import SongMembership


def get_membership_or_404(user, song_id):
    """
    Returns the user's SongMembership if they belong to the song.
    Raises 404 (not 403) for non-members so private song IDs cannot be enumerated.
    """
    membership = (
        SongMembership.objects.select_related("song", "song__owner")
        .filter(song_id=song_id, user=user)
        .first()
    )
    if not membership:
        raise Http404("Song not found.")
    return membership


class IsSongMember(BasePermission):
    message = "You must be a member of this song."

    def has_permission(self, request, view):
        song_id = view.kwargs.get("song_id")
        membership = get_membership_or_404(request.user, song_id)
        request.song_membership = membership
        return True


class IsSongOwner(IsSongMember):
    message = "Only the song owner can perform this action."

    def has_permission(self, request, view):
        super().has_permission(request, view)
        return request.song_membership.role == SongMembership.Role.OWNER


class IsSongOwnerOrReadOnly(IsSongMember):
    message = "Only the song owner can modify this song."

    def has_permission(self, request, view):
        super().has_permission(request, view)
        if request.method in SAFE_METHODS:
            return True
        return request.song_membership.role == SongMembership.Role.OWNER
