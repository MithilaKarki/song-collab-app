from django.urls import path
from . import views

urlpatterns = [
    path("config/", views.ConfigView.as_view(), name="config"),
    path("auth/dev-login/", views.DevLoginView.as_view(), name="dev-login"),
    path("auth/logout/", views.LogoutView.as_view(), name="logout"),
    path("auth/me/", views.MeView.as_view(), name="me"),
    path('auth/google/', views.google_login, name='google-login'),
    path("songs/", views.SongListCreateView.as_view(), name="song-list-create"),
    path("songs/<uuid:song_id>/", views.SongDetailView.as_view(), name="song-detail"),
    path("songs/<uuid:song_id>/parts/", views.PartCreateView.as_view(), name="part-create"),
    path("songs/<uuid:song_id>/parts/reorder/", views.PartReorderView.as_view(), name="part-reorder"),
    path("songs/<uuid:song_id>/parts/<uuid:part_id>/", views.PartDetailView.as_view(), name="part-detail"),
    path("songs/<uuid:song_id>/invitations/", views.InvitationCreateView.as_view(), name="invite-create"),
    path("songs/<uuid:song_id>/invitations/<uuid:invite_id>/revoke/", views.InvitationRevokeView.as_view(), name="invite-revoke"),
    path("invitations/<uuid:token>/", views.InvitationInspectAcceptView.as_view(), name="invite-inspect-accept"),
]
