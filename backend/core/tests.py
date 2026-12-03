from datetime import timedelta
from django.test import TestCase
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient
from .models import Invitation, Song, SongMembership, User
from unittest.mock import patch
from .models import Part, SongVersion, Take

class InviteSafetyAndSongTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.owner = User.objects.create(email="owner@example.com", full_name="Song Owner")
        self.invited_user = User.objects.create(email="bandmate@example.com", full_name="Band Mate")
        self.wrong_user = User.objects.create(email="stranger@example.com", full_name="Wrong User")

        self.song = Song.objects.create(
            title="Midnight Groove",
            tempo=120,
            time_signature="4/4",
            musical_key="C",
            owner=self.owner,
        )
        SongMembership.objects.create(
            song=self.song,
            user=self.owner,
            role=SongMembership.Role.OWNER,
        )
        self.invite = Invitation.objects.create(
            song=self.song,
            invited_by=self.owner,
            email="bandmate@example.com",
            role=Invitation.InviteRole.COLLABORATOR,
        )

    def test_wrong_email_cannot_accept_invite(self):
        self.client.force_authenticate(user=self.wrong_user)
        url = reverse("invite-inspect-accept", kwargs={"token": self.invite.token})
        res = self.client.post(url)
        self.assertEqual(res.status_code, 403)
        self.assertFalse(
            SongMembership.objects.filter(song=self.song, user=self.wrong_user).exists()
        )

    def test_matching_email_can_accept_invite(self):
        self.client.force_authenticate(user=self.invited_user)
        url = reverse("invite-inspect-accept", kwargs={"token": self.invite.token})
        res = self.client.post(url)
        self.assertEqual(res.status_code, 200)
        self.assertTrue(
            SongMembership.objects.filter(song=self.song, user=self.invited_user).exists()
        )

    def test_expired_invite_is_rejected(self):
        self.invite.expires_at = timezone.now() - timedelta(hours=1)
        self.invite.save(update_fields=["expires_at"])

        self.client.force_authenticate(user=self.invited_user)
        url = reverse("invite-inspect-accept", kwargs={"token": self.invite.token})
        res = self.client.post(url)
        self.assertEqual(res.status_code, 400)

    def test_non_member_cannot_view_song(self):
        self.client.force_authenticate(user=self.wrong_user)
        url = reverse("song-detail", kwargs={"song_id": self.song.id})
        res = self.client.get(url)
        self.assertEqual(res.status_code, 404)
class TakeAndVersionLifecycleTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.owner = User.objects.create(email="producer@example.com", full_name="Producer")
        self.collab = User.objects.create(email="guitarist@example.com", full_name="Guitarist")
        self.listener = User.objects.create(email="fan@example.com", full_name="Listener")
        self.stranger = User.objects.create(email="outsider@example.com", full_name="Outsider")

        self.song = Song.objects.create(
            title="Monsoon Letters",
            tempo=92,
            time_signature="4/4",
            musical_key="D_MINOR",
            owner=self.owner,
        )
        SongMembership.objects.create(song=self.song, user=self.owner, role=SongMembership.Role.OWNER)
        SongMembership.objects.create(song=self.song, user=self.collab, role=SongMembership.Role.COLLABORATOR)
        SongMembership.objects.create(song=self.song, user=self.listener, role=SongMembership.Role.LISTENER)

        self.guitar_part = Part.objects.create(
            song=self.song,
            name="Lead Guitar",
            position=0,
            assigned_to=self.collab,
        )
        self.drums_part = Part.objects.create(
            song=self.song,
            name="Drums",
            position=1,
            assigned_to=self.owner,
        )

    @patch("core.views._generate_presigned_put", return_value="http://localhost:9000/fake-put")
    @patch("core.views._generate_presigned_get", return_value="http://localhost:9000/fake-get")
    def test_upload_init_creates_processing_take_for_assigned_collaborator(self, _mock_get, _mock_put):
        self.client.force_authenticate(user=self.collab)
        url = reverse(
            "take-upload-init",
            kwargs={"song_id": self.song.id, "part_id": self.guitar_part.id},
        )
        res = self.client.post(
            url,
            {
                "filename": "guitar_verse.wav",
                "content_type": "audio/wav",
                "file_size_bytes": 5 * 1024 * 1024,
                "start_bar": 3,
            },
            format="json",
        )
        self.assertEqual(res.status_code, 201)
        self.assertEqual(res.data["upload_url"], "http://localhost:9000/fake-put")
        self.assertEqual(res.data["take"]["status"], Take.Status.PROCESSING)
        self.assertEqual(res.data["take"]["start_bar"], 3)

    def test_upload_over_100mb_is_refused(self):
        self.client.force_authenticate(user=self.collab)
        url = reverse(
            "take-upload-init",
            kwargs={"song_id": self.song.id, "part_id": self.guitar_part.id},
        )
        res = self.client.post(
            url,
            {
                "filename": "huge_session.wav",
                "content_type": "audio/wav",
                "file_size_bytes": 105 * 1024 * 1024,
                "start_bar": 1,
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400)

    def test_collaborator_cannot_upload_to_unassigned_part_and_listener_cannot_upload(self):
        self.client.force_authenticate(user=self.collab)
        drums_url = reverse(
            "take-upload-init",
            kwargs={"song_id": self.song.id, "part_id": self.drums_part.id},
        )
        res_collab = self.client.post(
            drums_url,
            {"filename": "drums.wav", "content_type": "audio/wav", "file_size_bytes": 1024},
            format="json",
        )
        self.assertEqual(res_collab.status_code, 403)

        self.client.force_authenticate(user=self.listener)
        guitar_url = reverse(
            "take-upload-init",
            kwargs={"song_id": self.song.id, "part_id": self.guitar_part.id},
        )
        res_listener = self.client.post(
            guitar_url,
            {"filename": "guitar.wav", "content_type": "audio/wav", "file_size_bytes": 1024},
            format="json",
        )
        self.assertEqual(res_listener.status_code, 403)

    @patch("core.views.process_take_audio.delay")
    @patch("core.views._generate_presigned_get", return_value="http://localhost:9000/fake-get")
    def test_upload_complete_dispatches_celery_task(self, _mock_get, mock_delay):
        take = Take.objects.create(
            song=self.song,
            part=self.guitar_part,
            author=self.collab,
            status=Take.Status.PROCESSING,
            raw_s3_key="songs/test/raw.wav",
        )
        self.client.force_authenticate(user=self.collab)
        url = reverse("take-upload-complete", kwargs={"song_id": self.song.id, "take_id": take.id})
        res = self.client.post(url)
        self.assertEqual(res.status_code, 202)
        mock_delay.assert_called_once_with(str(take.id))

    @patch("core.views._generate_presigned_get", return_value="http://localhost:9000/fake-get")
    def test_propose_accept_creates_version_and_supersedes_previous_take(self, _mock_get):
        take1 = Take.objects.create(
            song=self.song,
            part=self.guitar_part,
            author=self.collab,
            status=Take.Status.RECORDED,
            duration_seconds=12.5,
            processed_s3_key="songs/test/t1.m4a",
            waveform_peaks=[0.2, 0.5, 0.8],
        )
        # Collaborator proposes take1
        self.client.force_authenticate(user=self.collab)
        propose_url = reverse("take-propose", kwargs={"song_id": self.song.id, "take_id": take1.id})
        res_prop = self.client.post(propose_url, {"proposal_note": "Clean chorus riff"}, format="json")
        self.assertEqual(res_prop.status_code, 200)
        self.assertEqual(res_prop.data["take"]["status"], Take.Status.PROPOSED)

        # Collaborator cannot accept their own take
        accept_url = reverse("take-accept", kwargs={"song_id": self.song.id, "take_id": take1.id})
        res_forbidden = self.client.post(accept_url)
        self.assertEqual(res_forbidden.status_code, 403)

        # Owner accepts take1 -> creates Version 1
        self.client.force_authenticate(user=self.owner)
        res_acc1 = self.client.post(accept_url)
        self.assertEqual(res_acc1.status_code, 200)
        self.assertEqual(res_acc1.data["version"]["version_number"], 1)
        self.assertEqual(
            res_acc1.data["version"]["part_takes"][str(self.guitar_part.id)],
            str(take1.id),
        )

        # Second take supersedes take1 -> creates Version 2 without mutating Version 1
        take2 = Take.objects.create(
            song=self.song,
            part=self.guitar_part,
            author=self.collab,
            status=Take.Status.PROPOSED,
            duration_seconds=13.0,
            processed_s3_key="songs/test/t2.m4a",
        )
        res_acc2 = self.client.post(
            reverse("take-accept", kwargs={"song_id": self.song.id, "take_id": take2.id})
        )
        self.assertEqual(res_acc2.status_code, 200)
        self.assertEqual(res_acc2.data["version"]["version_number"], 2)

        take1.refresh_from_db()
        self.assertEqual(take1.status, Take.Status.RECORDED)
        v1 = SongVersion.objects.get(song=self.song, version_number=1)
        self.assertEqual(v1.part_takes[str(self.guitar_part.id)], str(take1.id))

    @patch("core.views._generate_presigned_get", return_value="http://localhost:9000/fake-get")
    def test_reject_requires_reason_and_owner_can_accept_own_recorded_take(self, _mock_get):
        proposed = Take.objects.create(
            song=self.song,
            part=self.guitar_part,
            author=self.collab,
            status=Take.Status.PROPOSED,
            processed_s3_key="songs/test/p.m4a",
        )
        self.client.force_authenticate(user=self.owner)
        reject_url = reverse("take-reject", kwargs={"song_id": self.song.id, "take_id": proposed.id})

        # Missing reason -> 400
        res_bad = self.client.post(reject_url, {"rejection_reason": ""}, format="json")
        self.assertEqual(res_bad.status_code, 400)

        # Valid reason -> 200
        res_ok = self.client.post(reject_url, {"rejection_reason": "Rushing bar 5"}, format="json")
        self.assertEqual(res_ok.status_code, 200)
        self.assertEqual(res_ok.data["take"]["status"], Take.Status.REJECTED)
        self.assertEqual(res_ok.data["take"]["rejection_reason"], "Rushing bar 5")

        # Owner solo workflow: accepts own RECORDED take directly without proposing
        owner_take = Take.objects.create(
            song=self.song,
            part=self.drums_part,
            author=self.owner,
            status=Take.Status.RECORDED,
            processed_s3_key="songs/test/drums.m4a",
        )
        res_owner_acc = self.client.post(
            reverse("take-accept", kwargs={"song_id": self.song.id, "take_id": owner_take.id})
        )
        self.assertEqual(res_owner_acc.status_code, 200)
        self.assertEqual(res_owner_acc.data["take"]["status"], Take.Status.ACCEPTED)

        # Stranger cannot list takes
        self.client.force_authenticate(user=self.stranger)
        res_stranger = self.client.get(reverse("song-takes-list", kwargs={"song_id": self.song.id}))
        self.assertEqual(res_stranger.status_code, 404)
