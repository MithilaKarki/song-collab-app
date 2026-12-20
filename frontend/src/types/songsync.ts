export type Role = 'OWNER' | 'COLLABORATOR' | 'LISTENER';

export interface User {
  id: string;
  email: string;
  full_name: string;
  avatar_url: string;
  email_notifications_enabled?: boolean;
}

export interface SelectOption {
  value: string;
  label: string;
}

export interface AppConfig {
  max_parts_per_song: number;
  invite_expiry_days: number;
  bpm_min: number;
  bpm_max: number;
  test_recording_max_seconds: number;
  time_signatures: SelectOption[];
  musical_keys: SelectOption[];
}

export interface SongMembership {
  id: string;
  user: User;
  role: Role;
  joined_at: string;
}

export interface Part {
  id: string;
  name: string;
  brief?: string;
  position: number;
  assigned_to: User | null;
  created_at: string;
}

export interface Invitation {
  id: string;
  email: string;
  role: 'COLLABORATOR' | 'LISTENER';
  token: string;
  status: 'PENDING' | 'ACCEPTED' | 'REVOKED';
  is_expired: boolean;
  expires_at: string;
  invited_by: User;
  created_at: string;
}

export interface SongSummary {
  id: string;
  title: string;
  tempo: number;
  time_signature: string;
  musical_key: string;
  owner: User;
  parts_count: number;
  members_count: number;
  created_at: string;
  updated_at: string;
}

export interface SongDetail extends SongSummary {
  current_user_role: Role;
  members: SongMembership[];
  parts: Part[];
  invitations: Invitation[];
}

export type TakeStatus =
  | 'PROCESSING'
  | 'RECORDED'
  | 'PROCESSING_FAILED'
  | 'PROPOSED'
  | 'UNDER_REVIEW'
  | 'ACCEPTED'
  | 'REJECTED';


export interface WaveformPeakTiers {
  '256': number[];
  '1024': number[];
  '4096': number[];
}
export interface Take {
  id: string;
  song_id: string;
  part_id: string;
  part_name: string;
  author: User;
  status: TakeStatus;
  start_bar: number;
  start_offset_ms?: number;
  trim_start_ms?: number;
  trim_end_ms?: number | null;
  duration_seconds: number;
  file_size_bytes: number;
  waveform_peaks: WaveformPeakTiers | number[];
  proposal_note: string;
  rejection_reason: string;
  failure_reason: string;
  audio_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface TakeUploadInitResponse {
  take: Take;
  upload_url: string;
  required_headers: Record<string, string>;
}

export interface SongVersion {
  id: string;
  version_number: number;
  created_by: User | null;
  accepted_take_id: string | null;
  restored_from_version?: number | null;
  part_takes: Record<string, string>;
  created_at: string;
}

export interface SongVersionsResponse {
  current_version_number: number;
  versions: SongVersion[];
}


export interface TakeCommentReply {
  id: string;
  comment_id: string;
  author: User;
  body: string;
  created_at: string;
}

export interface TakeComment {
  id: string;
  song_id: string;
  take_id: string;
  author: User;
  timestamp_ms: number;
  body: string;
  is_resolved: boolean;
  resolved_by: User | null;
  resolved_at: string | null;
  replies: TakeCommentReply[];
  created_at: string;
}

export interface NotificationItem {
  id: string;
  kind: string;
  title: string;
  body: string;
  song_id: string | null;
  song_title: string | null;
  take_id: string | null;
  actor: User | null;
  is_read: boolean;
  created_at: string;
}

export interface GuideMixRender {
  id: string;
  song_id: string;
  version_number: number;
  status: 'PROCESSING' | 'READY' | 'FAILED';
  duration_seconds: number;
  file_size_bytes: number;
  failure_reason: string;
  audio_url: string | null;
  requested_by: User | null;
  created_at: string;
  completed_at: string | null;
}


export interface SectionMarker {
  id: string;
  song_id: string;
  label: string;
  start_bar: number;
  end_bar: number;
  created_at: string;
}

export interface OpenPartListing {
  id: string;
  name: string;
  brief: string;
  song_id: string;
  song_title: string;
  tempo: number;
  time_signature: string;
  musical_key: string;
  owner_name: string;
  created_at: string;
}

export interface PartJoinRequestItem {
  id: string;
  part_id: string;
  part_name: string;
  applicant: { id: string; email: string; full_name: string; avatar_url?: string; instruments?: string[] };
  note: string;
  status: 'PENDING' | 'APPROVED' | 'DECLINED';
  created_at: string;
  decided_at: string | null;
}

export interface SongRelease {
  id: string;
  song_id: string;
  version_id: string;
  version_number: number;
  mixdown_id: string;
  slug: string;
  title: string;
  credits: { name: string; part: string }[];
  allow_download: boolean;
  is_published: boolean;
  duration_seconds: number;
  audio_url: string | null;
  published_at: string;
  tempo?: number;
  time_signature?: string;
  musical_key?: string;
  download_allowed?: boolean;
}
