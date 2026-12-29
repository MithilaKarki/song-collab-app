from django.urls import path
from . import views

urlpatterns = [
    path("media/<path:object_key>", views.LocalMediaServeView.as_view(), name="local-media-serve"),
    path("config/", views.ConfigView.as_view(), name="config"),
    path("auth/dev-login/", views.DevLoginView.as_view(), name="dev-login"),
    path("auth/logout/", views.LogoutView.as_view(), name="logout"),
    path("auth/me/", views.MeView.as_view(), name="me"),
    path("auth/google/", views.google_login, name="google-login"),
    path("songs/", views.SongListCreateView.as_view(), name="song-list-create"),
    path("songs/<uuid:song_id>/", views.SongDetailView.as_view(), name="song-detail"),
    path("songs/<uuid:song_id>/parts/", views.PartCreateView.as_view(), name="part-create"),
    path("songs/<uuid:song_id>/parts/reorder/", views.PartReorderView.as_view(), name="part-reorder"),
    path("songs/<uuid:song_id>/parts/<uuid:part_id>/", views.PartDetailView.as_view(), name="part-detail"),
    path("songs/<uuid:song_id>/invitations/", views.InvitationCreateView.as_view(), name="invite-create"),
    path("songs/<uuid:song_id>/invitations/<uuid:invite_id>/revoke/", views.InvitationRevokeView.as_view(), name="invite-revoke"),
    path("songs/<uuid:song_id>/members/<uuid:membership_id>/", views.MemberRemoveView.as_view(), name="member-remove"),
    path("invitations/<uuid:token>/", views.InvitationInspectAcceptView.as_view(), name="invite-inspect-accept"),

    # Takes & Versions
    path("songs/<uuid:song_id>/takes/", views.SongTakesListView.as_view(), name="song-takes-list"),
    path(
        "songs/<uuid:song_id>/parts/<uuid:part_id>/takes/upload-init/",
        views.TakeUploadInitView.as_view(),
        name="take-upload-init",
    ),
    path(
        "songs/<uuid:song_id>/takes/<uuid:take_id>/upload-proxy/",
        views.TakeUploadProxyView.as_view(),
        name="take-upload-proxy",
    ),
    path(
        "songs/<uuid:song_id>/takes/<uuid:take_id>/upload-complete/",
        views.TakeUploadCompleteView.as_view(),
        name="take-upload-complete",
    ),
    path("songs/<uuid:song_id>/takes/<uuid:take_id>/", views.TakeDetailView.as_view(), name="take-detail"),
    path("songs/<uuid:song_id>/takes/<uuid:take_id>/propose/", views.TakeProposeView.as_view(), name="take-propose"),
    path("songs/<uuid:song_id>/takes/<uuid:take_id>/accept/", views.TakeAcceptView.as_view(), name="take-accept"),
    path("songs/<uuid:song_id>/takes/<uuid:take_id>/reject/", views.TakeRejectView.as_view(), name="take-reject"),
    path("songs/<uuid:song_id>/versions/", views.SongVersionListView.as_view(), name="song-versions"),

    path("auth/preferences/", views.UserPreferencesView.as_view(), name="user-preferences"),
    path("notifications/", views.NotificationListView.as_view(), name="notifications-list"),
    path("notifications/mark-read/", views.NotificationMarkReadView.as_view(), name="notifications-mark-read"),
    path("songs/<uuid:song_id>/takes/<uuid:take_id>/under-review/", views.TakeUnderReviewView.as_view(), name="take-under-review"),
    path("songs/<uuid:song_id>/takes/<uuid:take_id>/comments/", views.TakeCommentListCreateView.as_view(), name="take-comments"),
    path("songs/<uuid:song_id>/takes/<uuid:take_id>/comments/<uuid:comment_id>/replies/", views.TakeCommentReplyCreateView.as_view(), name="take-comment-replies"),
    path("songs/<uuid:song_id>/takes/<uuid:take_id>/comments/<uuid:comment_id>/resolve/", views.TakeCommentResolveView.as_view(), name="take-comment-resolve"),
    path("songs/<uuid:song_id>/versions/<uuid:version_id>/restore/", views.SongVersionRestoreView.as_view(), name="song-version-restore"),
    path("songs/<uuid:song_id>/guide-mix/", views.GuideMixListCreateView.as_view(), name="song-guide-mix"),
    path("songs/<uuid:song_id>/takes/<uuid:take_id>/trim/", views.TakeTrimView.as_view(), name="take-trim"),
    path("songs/<uuid:song_id>/takes/<uuid:take_id>/split/", views.TakeSplitView.as_view(), name="take-split"),

    # Sprint 4: Saved Mixes, Section Markers, Open Parts Board, Releases
    path("songs/<uuid:song_id>/versions/save-mix/", views.SongSaveMixVersionView.as_view(), name="song-save-mix"),
    path("songs/<uuid:song_id>/sections/", views.SectionMarkerListCreateView.as_view(), name="song-sections"),
    path("songs/<uuid:song_id>/sections/<uuid:section_id>/", views.SectionMarkerDetailView.as_view(), name="song-section-detail"),
    path("open-parts/", views.OpenPartsBoardView.as_view(), name="open-parts-board"),
    path("open-parts/<uuid:part_id>/apply/", views.PartJoinRequestCreateView.as_view(), name="open-part-apply"),
    path("songs/<uuid:song_id>/join-requests/", views.SongJoinRequestListView.as_view(), name="song-join-requests"),
    path("songs/<uuid:song_id>/join-requests/<uuid:request_id>/decide/", views.PartJoinRequestDecideView.as_view(), name="join-request-decide"),
    path("songs/<uuid:song_id>/releases/", views.SongReleaseListCreateView.as_view(), name="song-releases"),
    path("songs/<uuid:song_id>/releases/<uuid:release_id>/", views.SongReleaseDetailView.as_view(), name="song-release-detail"),
    path("releases/<slug:slug>/", views.PublicReleaseDetailView.as_view(), name="public-release-detail"),
]
