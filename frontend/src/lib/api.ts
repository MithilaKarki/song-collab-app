const API_BASE = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8001/api/v1';

export class ApiError extends Error {
  code: string;
  fields: Record<string, string[]>;
  status: number;

  constructor(status: number, code: string, message: string, fields: Record<string, string[]> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

let memoryCsrfToken: string | null = null;

function getCookie(name: string): string | null {
  const match = document.cookie.match(new RegExp('(^| )' + name + '=([^;]+)'));
  return match ? decodeURIComponent(match[2]) : null;
}

export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const headers: Record<string, string> = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...(options.headers as Record<string, string>),
  };

  if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(method)) {
    if (!memoryCsrfToken && path !== '/config/') {
      const cfgRes = await fetch(`${API_BASE}/config/`, { credentials: 'include' });
      const cfgData = await cfgRes.json().catch(() => ({}));
      if (cfgData?.csrf_token) memoryCsrfToken = cfgData.csrf_token;
    }
    const csrfToken = memoryCsrfToken || getCookie('csrftoken');
    if (csrfToken) {
      headers['X-CSRFToken'] = csrfToken;
    }
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    credentials: 'include',
    headers,
  });

  if (response.status === 204) {
    return undefined as T;
  }

  const data = await response.json().catch(() => ({}));
  if (data && typeof data === 'object' && 'csrf_token' in data && typeof data.csrf_token === 'string') {
    memoryCsrfToken = data.csrf_token;
  }

  if (response.status === 403 && ['POST', 'PATCH', 'PUT', 'DELETE'].includes(method) && !(options as any)._retried) {
    const cfgRes = await fetch(`${API_BASE}/config/`, { credentials: 'include' });
    const cfgData = await cfgRes.json().catch(() => ({}));
    if (cfgData?.csrf_token) {
      memoryCsrfToken = cfgData.csrf_token;
      return apiFetch<T>(path, { ...options, _retried: true } as any);
    }
  }

  if (!response.ok) {
    const err = data?.error;
    throw new ApiError(
      response.status,
      err?.code || 'ERROR',
      err?.message || data?.detail || `HTTP ${response.status} error`,
      err?.fields || {}
    );
  }

  return data as T;
}


// === SPRINT 4 API HELPERS ===
export const sprint4Api = {
  saveMixVersion: (songId: string, partMix: Record<string, { volume: number; muted: boolean }>) =>
    apiFetch<{ version: any }>(`/songs/${songId}/versions/save-mix/`, {
      method: 'POST',
      body: JSON.stringify({ part_mix: partMix }),
    }),
  listSections: (songId: string) =>
    apiFetch<{ sections: any[] }>(`/songs/${songId}/sections/`),
  createSection: (songId: string, payload: { label: string; start_bar: number; end_bar: number }) =>
    apiFetch<{ section: any }>(`/songs/${songId}/sections/`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteSection: (songId: string, sectionId: string) =>
    apiFetch<void>(`/songs/${songId}/sections/${sectionId}/`, { method: 'DELETE' }),
  updatePart: (songId: string, partId: string, payload: { name?: string; brief?: string; is_open?: boolean }) =>
    apiFetch<any>(`/songs/${songId}/parts/${partId}/`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  listOpenParts: (instrument = '') =>
    apiFetch<{ open_parts: any[] }>(`/open-parts/${instrument ? `?instrument=${encodeURIComponent(instrument)}` : ''}`),
  applyToOpenPart: (partId: string, note: string) =>
    apiFetch<{ request: any }>(`/open-parts/${partId}/apply/`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    }),
  listJoinRequests: (songId: string) =>
    apiFetch<{ requests: any[] }>(`/songs/${songId}/join-requests/`),
  decideJoinRequest: (songId: string, requestId: string, decision: 'APPROVED' | 'DECLINED') =>
    apiFetch<{ request: any }>(`/songs/${songId}/join-requests/${requestId}/decide/`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    }),
  updatePreferences: (payload: { email_notifications_enabled?: boolean; instruments?: string[] }) =>
    apiFetch<any>('/auth/preferences/', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  listReleases: (songId: string) =>
    apiFetch<{ releases: any[] }>(`/songs/${songId}/releases/`),
  publishRelease: (songId: string, payload: { mixdown_id: string; title: string; credits: { name: string; part: string }[]; allow_download: boolean }) =>
    apiFetch<{ release: any }>(`/songs/${songId}/releases/`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateRelease: (songId: string, releaseId: string, payload: { allow_download?: boolean; is_published?: boolean }) =>
    apiFetch<{ release: any }>(`/songs/${songId}/releases/${releaseId}/`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  getPublicRelease: (slug: string) =>
    apiFetch<{ release: any }>(`/releases/${slug}/`),
};
