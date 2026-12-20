import os
from django.conf import settings
from rest_framework import serializers
from .models import (
    GuideMixRender, Invitation, Notification, Part, PartJoinRequest, SectionMarker, Song,
    SongMembership, SongRelease, SongVersion, Take, TakeComment, TakeCommentReply, User,
)

ALLOWED_AUDIO_EXTENSIONS = {
    ".wav", ".wave", ".aif", ".aiff", ".flac",
    ".mp3", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".webm",
}


class UserSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ["id", "email", "full_name", "avatar_url", "email_notifications_enabled", "instruments"]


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
        fields = ["id", "name", "brief", "is_open", "position", "assigned_to", "assigned_to_id", "created_at"]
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


class TakeUploadInitSerializer(serializers.Serializer):
    filename = serializers.CharField(max_length=255)
    content_type = serializers.CharField(max_length=100, required=False, default="application/octet-stream")
    file_size_bytes = serializers.IntegerField(min_value=1)
    start_bar = serializers.IntegerField(min_value=1, default=1)
    start_offset_ms = serializers.IntegerField(min_value=-5000, max_value=5000, required=False, default=0)

    def validate_filename(self, value):
        ext = os.path.splitext(value.strip())[1].lower()
        if ext not in ALLOWED_AUDIO_EXTENSIONS:
            raise serializers.ValidationError(
                f"Unsupported audio format '{ext}'. Allowed: WAV, AIFF, FLAC, MP3, M4A/AAC, OGG, WebM."
            )
        return os.path.basename(value.strip())

    def validate_file_size_bytes(self, value):
        max_bytes = getattr(settings, "MAX_TAKE_BYTES", 100 * 1024 * 1024)
        if value > max_bytes:
            max_mb = max_bytes // (1024 * 1024)
            raise serializers.ValidationError(f"Audio file cannot exceed {max_mb} MB.")
        return value


class TakeProposeSerializer(serializers.Serializer):
    proposal_note = serializers.CharField(max_length=500, required=False, allow_blank=True, default="")


class TakeRejectSerializer(serializers.Serializer):
    rejection_reason = serializers.CharField(max_length=500, allow_blank=False)

    def validate_rejection_reason(self, value):
        cleaned = value.strip()
        if not cleaned:
            raise serializers.ValidationError("A rejection reason is required.")
        return cleaned


class TakeSerializer(serializers.ModelSerializer):
    author = UserSerializer(read_only=True)
    part_name = serializers.CharField(source="part.name", read_only=True)
    audio_url = serializers.SerializerMethodField()

    class Meta:
        model = Take
        fields = [
            "id",
            "song_id",
            "part_id",
            "part_name",
            "author",
            "status",
            "start_bar",
            "start_offset_ms",
            "trim_start_ms",
            "trim_end_ms",
            "duration_seconds",
            "file_size_bytes",
            "waveform_peaks",
            "proposal_note",
            "rejection_reason",
            "failure_reason",
            "audio_url",
            "created_at",
            "updated_at",
        ]

    def get_audio_url(self, obj):
        if not obj.processed_s3_key:
            return None
        if obj.status in {Take.Status.PROCESSING, Take.Status.PROCESSING_FAILED}:
            return None
        presign_fn = self.context.get("presign_get")
        if presign_fn:
            return presign_fn(obj.processed_s3_key)
        return None


class SongVersionSerializer(serializers.ModelSerializer):
    created_by = UserSerializer(read_only=True)

    class Meta:
        model = SongVersion
        fields = [
            "id",
            "version_number",
            "created_by",
            "accepted_take_id",
            "part_takes",
            "part_mix",
            "created_at",
        ]


class UserPreferencesSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ["email_notifications_enabled", "instruments"]


class TakeCommentReplySerializer(serializers.ModelSerializer):
    author = UserSerializer(read_only=True)

    class Meta:
        model = TakeCommentReply
        fields = ["id", "comment_id", "author", "body", "created_at"]


class TakeCommentReplyCreateSerializer(serializers.Serializer):
    body = serializers.CharField(max_length=1000, allow_blank=False)


class TakeCommentSerializer(serializers.ModelSerializer):
    author = UserSerializer(read_only=True)
    resolved_by = UserSerializer(read_only=True)
    replies = TakeCommentReplySerializer(many=True, read_only=True)

    class Meta:
        model = TakeComment
        fields = [
            "id", "song_id", "take_id", "author", "timestamp_ms", "body",
            "is_resolved", "resolved_by", "resolved_at", "replies", "created_at",
        ]


class TakeCommentCreateSerializer(serializers.Serializer):
    timestamp_ms = serializers.IntegerField(min_value=0, default=0)
    body = serializers.CharField(max_length=1000, allow_blank=False)


class NotificationSerializer(serializers.ModelSerializer):
    actor = UserSerializer(read_only=True)
    song_title = serializers.CharField(source="song.title", read_only=True, allow_null=True)

    class Meta:
        model = Notification
        fields = [
            "id", "kind", "title", "body", "song_id", "song_title",
            "take_id", "actor", "is_read", "created_at",
        ]


class GuideMixRenderSerializer(serializers.ModelSerializer):
    requested_by = UserSerializer(read_only=True)
    audio_url = serializers.SerializerMethodField()

    class Meta:
        model = GuideMixRender
        fields = [
            "id", "song_id", "version_number", "output_format", "status", "duration_seconds",
            "file_size_bytes", "failure_reason", "audio_url", "requested_by",
            "created_at", "completed_at",
        ]

    def get_audio_url(self, obj):
        if obj.status != GuideMixRender.Status.READY or not obj.s3_key:
            return None
        from .storage import generate_presigned_download_url
        return generate_presigned_download_url(obj.s3_key)


class SectionMarkerSerializer(serializers.ModelSerializer):
    class Meta:
        model = SectionMarker
        fields = ["id", "song_id", "label", "start_bar", "end_bar", "created_at"]
        read_only_fields = ["id", "song_id", "created_at"]


class OpenPartSerializer(serializers.ModelSerializer):
    song_id = serializers.UUIDField(source="song.id", read_only=True)
    song_title = serializers.CharField(source="song.title", read_only=True)
    tempo = serializers.IntegerField(source="song.tempo", read_only=True)
    time_signature = serializers.CharField(source="song.time_signature", read_only=True)
    musical_key = serializers.CharField(source="song.musical_key", read_only=True)
    owner_name = serializers.CharField(source="song.owner.full_name", read_only=True)

    class Meta:
        model = Part
        fields = ["id", "name", "brief", "song_id", "song_title", "tempo", "time_signature", "musical_key", "owner_name", "created_at"]


class PartJoinRequestSerializer(serializers.ModelSerializer):
    applicant = UserSerializer(read_only=True)
    part_name = serializers.CharField(source="part.name", read_only=True)
    part_id = serializers.UUIDField(source="part.id", read_only=True)

    class Meta:
        model = PartJoinRequest
        fields = ["id", "part_id", "part_name", "applicant", "note", "status", "created_at", "decided_at"]


class SongReleaseSerializer(serializers.ModelSerializer):
    version_number = serializers.IntegerField(source="version.version_number", read_only=True)
    audio_url = serializers.SerializerMethodField()
    duration_seconds = serializers.FloatField(source="mixdown.duration_seconds", read_only=True)

    class Meta:
        model = SongRelease
        fields = ["id", "song_id", "version_id", "version_number", "mixdown_id", "slug", "title", "credits", "allow_download", "is_published", "duration_seconds", "audio_url", "published_at"]

    def get_audio_url(self, obj):
        if not obj.mixdown or obj.mixdown.status != GuideMixRender.Status.READY or not obj.mixdown.s3_key:
            return None
        from .storage import generate_presigned_download_url
        return generate_presigned_download_url(obj.mixdown.s3_key)
