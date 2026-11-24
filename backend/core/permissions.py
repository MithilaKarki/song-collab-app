from django.http import Http404
from rest_framework.permissions import BasePermission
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


class IsSongOwner(BasePermission):
    message = "Only the song owner can perform this action."

    def has_permission(self, request, view):
        song_id = view.kwargs.get("song_id")
        membership = get_membership_or_404(request.user, song_id)
        request.song_membership = membership
        return membership.role == SongMembership.Role.OWNER
