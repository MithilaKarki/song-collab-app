import uuid
from datetime import timedelta
from django.conf import settings
from django.contrib.auth.models import AbstractBaseUser, BaseUserManager, PermissionsMixin
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.utils import timezone


class UserManager(BaseUserManager):
    def create_user(self, email, full_name="", **extra_fields):
        if not email:
            raise ValueError("Users must have an email address")
        email = self.normalize_email(email).lower()
        user = self.model(email=email, full_name=full_name, **extra_fields)
        user.set_unusable_password()  # Passwordless by design
        user.save(using=self._db)
        return user

    def create_superuser(self, email, full_name="Admin", **extra_fields):
        extra_fields.setdefault("is_staff", True)
        extra_fields.setdefault("is_superuser", True)
        return self.create_user(email, full_name, **extra_fields)


class User(AbstractBaseUser, PermissionsMixin):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    email = models.EmailField(unique=True, db_index=True)
    full_name = models.CharField(max_length=255, blank=True)
    avatar_url = models.URLField(blank=True)
    google_sub = models.CharField(max_length=255, unique=True, null=True, blank=True)
    is_active = models.BooleanField(default=True)
    is_staff = models.BooleanField(default=False)
    email_notifications_enabled = models.BooleanField(default=True)
    instruments = models.JSONField(default=list, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    objects = UserManager()

    USERNAME_FIELD = "email"
    REQUIRED_FIELDS = ["full_name"]

    def __str__(self):
        return self.email


class Song(models.Model):
    class TimeSignature(models.TextChoices):
        FOUR_FOUR = "4/4", "4/4"
        THREE_FOUR = "3/4", "3/4"
        SIX_EIGHT = "6/8", "6/8"
        TWO_FOUR = "2/4", "2/4"
        FIVE_FOUR = "5/4", "5/4"
        SEVEN_EIGHT = "7/8", "7/8"
        TWELVE_EIGHT = "12/8", "12/8"

    class MusicalKey(models.TextChoices):
        UNSPECIFIED = "UNSPECIFIED", "Unspecified / None"
        C_MAJOR = "C Major", "C Major"
        A_MINOR = "A Minor", "A Minor"
        G_MAJOR = "G Major", "G Major"
        E_MINOR = "E Minor", "E Minor"
        D_MAJOR = "D Major", "D Major"
        B_MINOR = "B Minor", "B Minor"
        A_MAJOR = "A Major", "A Major"
        F_SHARP_MINOR = "F# Minor", "F# Minor"
        E_MAJOR = "E Major", "E Major"
        C_SHARP_MINOR = "C# Minor", "C# Minor"
        B_MAJOR = "B Major", "B Major"
        G_SHARP_MINOR = "G# Minor", "G# Minor"
        F_SHARP_MAJOR = "F# Major", "F# Major"
        D_SHARP_MINOR = "D# Minor", "D# Minor"
        F_MAJOR = "F Major", "F Major"
        D_MINOR = "D Minor", "D Minor"
        BB_MAJOR = "Bb Major", "Bb Major"
        G_MINOR = "G Minor", "G Minor"
        EB_MAJOR = "Eb Major", "Eb Major"
        C_MINOR = "C Minor", "C Minor"
        AB_MAJOR = "Ab Major", "Ab Major"
        F_MINOR = "F Minor", "F Minor"
        DB_MAJOR = "Db Major", "Db Major"
        BB_MINOR = "Bb Minor", "Bb Minor"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="owned_songs",
    )
    title = models.CharField(max_length=150)
    tempo = models.PositiveSmallIntegerField(
        default=120,
        validators=[
            MinValueValidator(settings.SONGSYNC_CONFIG["BPM_MIN"]),
            MaxValueValidator(settings.SONGSYNC_CONFIG["BPM_MAX"]),
        ],
    )
    time_signature = models.CharField(
        max_length=10,
        choices=TimeSignature.choices,
        default=TimeSignature.FOUR_FOUR,
    )
    musical_key = models.CharField(
        max_length=20,
        choices=MusicalKey.choices,
        default=MusicalKey.UNSPECIFIED,
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return self.title


class SongMembership(models.Model):
    class Role(models.TextChoices):
        OWNER = "OWNER", "Owner"
        COLLABORATOR = "COLLABORATOR", "Collaborator"
        LISTENER = "LISTENER", "Listener"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    song = models.ForeignKey(Song, on_delete=models.CASCADE, related_name="memberships")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="song_memberships",
    )
    role = models.CharField(max_length=20, choices=Role.choices)
    joined_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["song", "user"], name="unique_song_member")
        ]

    def __str__(self):
        return f"{self.user.email} - {self.song.title} ({self.role})"


class Part(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    song = models.ForeignKey(Song, on_delete=models.CASCADE, related_name="parts")
    name = models.CharField(max_length=100)
    position = models.PositiveSmallIntegerField(default=0)
    brief = models.TextField(blank=True, default='')
    is_open = models.BooleanField(default=False, db_index=True)
    assigned_to = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="assigned_parts",
    )
    deleted_at = models.DateTimeField(null=True, blank=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["position", "created_at"]

    def __str__(self):
        return f"{self.song.title} - {self.name}"


def default_invite_expiry():
    days = settings.SONGSYNC_CONFIG["INVITE_EXPIRY_DAYS"]
    return timezone.now() + timedelta(days=days)


class Invitation(models.Model):
    class InviteRole(models.TextChoices):
        COLLABORATOR = "COLLABORATOR", "Collaborator"
        LISTENER = "LISTENER", "Listener"

    class Status(models.TextChoices):
        PENDING = "PENDING", "Pending"
        ACCEPTED = "ACCEPTED", "Accepted"
        REVOKED = "REVOKED", "Revoked"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    song = models.ForeignKey(Song, on_delete=models.CASCADE, related_name="invitations")
    invited_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="sent_invitations",
    )
    email = models.EmailField()
    role = models.CharField(
        max_length=20,
        choices=InviteRole.choices,
        default=InviteRole.COLLABORATOR,
    )
    token = models.UUIDField(default=uuid.uuid4, unique=True, db_index=True, editable=False)
    status = models.CharField(
        max_length=20,
        choices=Status.choices,
        default=Status.PENDING,
    )
    expires_at = models.DateTimeField(default=default_invite_expiry)
    created_at = models.DateTimeField(auto_now_add=True)

    @property
    def is_expired(self):
        return timezone.now() >= self.expires_at

    def __str__(self):
        return f"Invite {self.email} -> {self.song.title} ({self.status})"


class Take(models.Model):
    class Status(models.TextChoices):
        PROCESSING = 'PROCESSING', 'Processing'
        RECORDED = 'RECORDED', 'Recorded'
        PROCESSING_FAILED = 'PROCESSING_FAILED', 'Processing Failed'
        PROPOSED = 'PROPOSED', 'Proposed'
        UNDER_REVIEW = 'UNDER_REVIEW', 'Under Review'
        ACCEPTED = 'ACCEPTED', 'Accepted'
        REJECTED = 'REJECTED', 'Rejected'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    song = models.ForeignKey(Song, on_delete=models.CASCADE, related_name='takes')
    part = models.ForeignKey(Part, on_delete=models.CASCADE, related_name='takes')
    author = models.ForeignKey(User, on_delete=models.CASCADE, related_name='takes')

    status = models.CharField(
        max_length=24,
        choices=Status.choices,
        default=Status.PROCESSING,
    )
    start_bar = models.PositiveIntegerField(default=1)
    start_offset_ms = models.IntegerField(default=0)
    trim_start_ms = models.PositiveIntegerField(default=0)
    trim_end_ms = models.PositiveIntegerField(null=True, blank=True)
    duration_seconds = models.FloatField(default=0.0)
    file_size_bytes = models.BigIntegerField(default=0)

    raw_s3_key = models.CharField(max_length=512, blank=True, default='')
    processed_s3_key = models.CharField(max_length=512, blank=True, default='')
    waveform_peaks = models.JSONField(default=list, blank=True)

    proposal_note = models.TextField(blank=True, default='')
    rejection_reason = models.TextField(blank=True, default='')
    failure_reason = models.TextField(blank=True, default='')

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['created_at']

    def __str__(self):
        return f"{self.part.name} take by {self.author.email} ({self.status})"


class SongVersion(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    song = models.ForeignKey(Song, on_delete=models.CASCADE, related_name='versions')
    version_number = models.PositiveIntegerField()
    created_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, related_name='created_versions')
    accepted_take = models.ForeignKey(Take, on_delete=models.SET_NULL, null=True, blank=True, related_name='versions_created')
    restored_from = models.ForeignKey('self', on_delete=models.SET_NULL, null=True, blank=True, related_name='restores')
    # Maps str(part.id) -> str(take.id) for every part filled at this snapshot
    part_takes = models.JSONField(default=dict)
    part_mix = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-version_number']
        unique_together = ('song', 'version_number')

    def __str__(self):
        return f"{self.song.title} v{self.version_number}"


class TakeComment(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    song = models.ForeignKey(Song, on_delete=models.CASCADE, related_name='take_comments')
    take = models.ForeignKey(Take, on_delete=models.CASCADE, related_name='comments')
    author = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='take_comments')
    timestamp_ms = models.PositiveIntegerField(default=0)
    body = models.TextField(max_length=1000)
    is_resolved = models.BooleanField(default=False)
    resolved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='resolved_take_comments',
    )
    resolved_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['timestamp_ms', 'created_at']


class TakeCommentReply(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    comment = models.ForeignKey(TakeComment, on_delete=models.CASCADE, related_name='replies')
    author = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='take_comment_replies')
    body = models.TextField(max_length=1000)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['created_at']


class Notification(models.Model):
    class Kind(models.TextChoices):
        TAKE_PROPOSED = 'TAKE_PROPOSED', 'Take Proposed'
        TAKE_UNDER_REVIEW = 'TAKE_UNDER_REVIEW', 'Take Under Review'
        TAKE_ACCEPTED = 'TAKE_ACCEPTED', 'Take Accepted'
        TAKE_REJECTED = 'TAKE_REJECTED', 'Take Rejected'
        COMMENT_ADDED = 'COMMENT_ADDED', 'Comment Added'
        COMMENT_REPLY = 'COMMENT_REPLY', 'Comment Reply'
        VERSION_RESTORED = 'VERSION_RESTORED', 'Version Restored'
        GUIDE_MIX_READY = 'GUIDE_MIX_READY', 'Guide Mix Ready'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    recipient = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='notifications')
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='triggered_notifications')
    song = models.ForeignKey(Song, on_delete=models.CASCADE, null=True, blank=True, related_name='notifications')
    take = models.ForeignKey(Take, on_delete=models.CASCADE, null=True, blank=True, related_name='notifications')
    kind = models.CharField(max_length=32, choices=Kind.choices)
    title = models.CharField(max_length=200)
    body = models.TextField(blank=True, default='')
    is_read = models.BooleanField(default=False, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at']


class GuideMixRender(models.Model):
    class Status(models.TextChoices):
        PROCESSING = 'PROCESSING', 'Processing'
        READY = 'READY', 'Ready'
        FAILED = 'FAILED', 'Failed'

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    song = models.ForeignKey(Song, on_delete=models.CASCADE, related_name='guide_mixes')
    requested_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name='requested_guide_mixes')
    version_number = models.PositiveIntegerField(default=0)
    output_format = models.CharField(max_length=10, default='mp3')
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PROCESSING)
    s3_key = models.CharField(max_length=512, blank=True, default='')
    duration_seconds = models.FloatField(default=0.0)
    file_size_bytes = models.BigIntegerField(default=0)
    failure_reason = models.TextField(blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)
    completed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['-created_at']


class SectionMarker(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    song = models.ForeignKey(Song, on_delete=models.CASCADE, related_name="section_markers")
    label = models.CharField(max_length=60)
    start_bar = models.PositiveIntegerField(default=1)
    end_bar = models.PositiveIntegerField(default=4)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["start_bar", "created_at"]


class PartJoinRequest(models.Model):
    class Status(models.TextChoices):
        PENDING = "PENDING", "Pending"
        APPROVED = "APPROVED", "Approved"
        DECLINED = "DECLINED", "Declined"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    part = models.ForeignKey(Part, on_delete=models.CASCADE, related_name="join_requests")
    applicant = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="part_join_requests")
    note = models.TextField(max_length=500, blank=True, default="")
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PENDING)
    decided_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="decided_join_requests")
    created_at = models.DateTimeField(auto_now_add=True)
    decided_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]


class SongRelease(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    song = models.ForeignKey(Song, on_delete=models.CASCADE, related_name="releases")
    version = models.ForeignKey(SongVersion, on_delete=models.PROTECT, related_name="releases")
    mixdown = models.ForeignKey(GuideMixRender, on_delete=models.PROTECT, related_name="releases")
    published_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="published_releases")
    slug = models.SlugField(max_length=120, unique=True, db_index=True)
    title = models.CharField(max_length=150)
    credits = models.JSONField(default=list, blank=True)
    allow_download = models.BooleanField(default=False)
    is_published = models.BooleanField(default=True, db_index=True)
    published_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-published_at"]
