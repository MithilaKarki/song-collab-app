import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { StudioTimeline } from './StudioTimeline';
import * as api from '../lib/api';
import { uploadTakeFile } from '../lib/audioEngine';

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'user-1', email: 'artist@example.com', full_name: 'Artist' },
  }),
}));

describe('StudioTimeline playback & upload enhancements', () => {
  const mockSong = {
    id: 'song-1',
    title: 'Test Song',
    tempo: 120,
    time_signature: '4/4',
    owner: { id: 'user-1', email: 'artist@example.com', full_name: 'Artist' },
    collaborators: [],
    parts: [
      { id: 'part-1', name: 'Lead Vocal', assigned_to: null, order: 1 },
      { id: 'part-2', name: 'Bass', assigned_to: null, order: 2 },
    ],
  };

  const mockTakes = [
    {
      id: 'take-1',
      part_id: 'part-1',
      status: 'ACCEPTED',
      start_bar: 1,
      duration_seconds: 4,
      waveform_peaks: [0.2, 0.5, 0.8],
      audio_url: 'https://cdn.example',
      author: { id: 'user-1', email: 'artist@example.com', full_name: 'Artist' },
      created_at: new Date().toISOString(),
    },
    {
      id: 'take-2',
      part_id: 'part-2',
      status: 'PROPOSED',
      start_bar: 1,
      duration_seconds: 4,
      waveform_peaks: [0.3, 0.6, 0.4],
      audio_url: 'https://cdn.example',
      author: { id: 'user-1', email: 'artist@example.com', full_name: 'Artist' },
      created_at: new Date().toISOString(),
    },
  ];

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, 'apiFetch').mockImplementation(async (path: string) => {
      if (path.includes('/takes/')) return { takes: mockTakes } as any;
      if (path.includes('/versions/')) return { versions: [], current_version: null } as any;
      return {} as any;
    });
  });

  it('distinguishes Accepted vs Preview takes visually (FR-PB-08)', async () => {
    render(<StudioTimeline song={mockSong as any} />);

    expect(await screen.findByTestId('take-status-badge-part-1')).toHaveTextContent('Accepted');
    expect(await screen.findByTestId('take-status-badge-part-2')).toHaveTextContent('Preview');
  });

  it('adjusts per-track volume independently and reflects 0% when muted (FR-PB-05)', async () => {
    render(<StudioTimeline song={mockSong as any} />);

    const vocalSlider = (await screen.findByLabelText('Lead Vocal volume')) as HTMLInputElement;
    fireEvent.change(vocalSlider, { target: { value: '0.65' } });
    expect(screen.getByText('65%')).toBeInTheDocument();

    fireEvent.click(screen.getAllByTitle('Mute track')[0]);
    expect(screen.getByText('0%')).toBeInTheDocument();
  });

  it('retries upload once when presigned URL returns 403 (FR-UP-04)', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));

    vi.spyOn(api, 'apiFetch')
      .mockResolvedValueOnce({ upload_url: 'https://s3.example', take: { id: 't-1' }, required_headers: {} })
      .mockResolvedValueOnce({ upload_url: 'https://s3.example', take: { id: 't-1' }, required_headers: {} })
      .mockResolvedValueOnce({ take: { id: 't-1', status: 'DRAFT' } });

    const progressValues: number[] = [];
    const blob = new Blob(['audio'], { type: 'audio/webm' });
    const result = await uploadTakeFile('song-1', 'part-1', blob, 'vocal.webm', 1, (p) =>
      progressValues.push(p)
    );

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(progressValues).toContain(85);
    expect(result.id).toBe('t-1');
  });
});
