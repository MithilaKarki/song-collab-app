from django.conf import settings
from rest_framework import serializers
from .models import Invitation, Part, Song, SongMembership, User


class UserSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ["id", "email", "full_name", "avatar_url"]


class DevLoginSerializer(serializers.Serializer):
    email = serializers.EmailField()
    full_name = serializers.CharField(max_length=255, required=False, allow_blank=True)


class SongMembershipSerializer(serializers.ModelSerializer):
    user = UserSerializer(read_only=True)

    class Meta:
        model = SongMembership
        fields = ["id", "user", "role", "joined_at"]


class PartSerializer(serializers.ModelSerializer):
    assigned_to = UserSerializer(read_only=True)
    assigned_to_id = serializers.UUIDField(write_only=True, required=False, allow_null=True)

    class Meta:
        model = Part
        fields = ["id", "name", "position", "assigned_to", "assigned_to_id", "created_at"]
        read_only_fields = ["id", "position", "created_at"]

    def validate_assigned_to_id(self, value):
        if value is None:
            return None
        song = self.context.get("song")
        if not SongMembership.objects.filter(song=song, user_id=value).exists():
            raise serializers.ValidationError("Assigned user must be a member of this song.")
        return value


class PartReorderSerializer(serializers.Serializer):
    part_ids = serializers.ListField(child=serializers.UUIDField(), allow_empty=False)


class InvitationSerializer(serializers.ModelSerializer):
    invited_by = UserSerializer(read_only=True)
    is_expired = serializers.BooleanField(read_only=True)

    class Meta:
        model = Invitation
        fields = [
            "id",
            "email",
            "role",
            "token",
            "status",
            "is_expired",
            "expires_at",
            "invited_by",
            "created_at",
        ]
        read_only_fields = ["id", "token", "status", "expires_at", "invited_by", "created_at"]

    def validate_email(self, value):
        return value.strip().lower()


class SongListSerializer(serializers.ModelSerializer):
    owner = UserSerializer(read_only=True)
    parts_count = serializers.IntegerField(read_only=True)
    members_count = serializers.IntegerField(read_only=True)

    class Meta:
        model = Song
        fields = [
            "id",
            "title",
            "tempo",
            "time_signature",
            "musical_key",
            "owner",
            "parts_count",
            "members_count",
            "created_at",
            "updated_at",
        ]


class SongCreateUpdateSerializer(serializers.ModelSerializer):
    class Meta:
        model = Song
        fields = ["id", "title", "tempo", "time_signature", "musical_key"]

    def validate_tempo(self, value):
        bpm_min = settings.SONGSYNC_CONFIG["BPM_MIN"]
        bpm_max = settings.SONGSYNC_CONFIG["BPM_MAX"]
        if value < bpm_min or value > bpm_max:
            raise serializers.ValidationError(
                f"Tempo must be between {bpm_min} and {bpm_max} BPM."
            )
        return value
