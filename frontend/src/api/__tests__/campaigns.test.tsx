import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider, QueryClient } from '@tanstack/react-query';
import React from 'react';
import {
  useCampaigns,
  useCampaign,
  useCampaignStats,
  useCampaignStepStats,
  useCampaignLeads,
  useCreateCampaign,
  useUpdateCampaign,
  useDeleteCampaign,
  useLaunchCampaign,
  usePauseCampaign,
  useResumeCampaign,
  useCampaignOperations,
  useCampaignSchedule,
  useCampaignEnrollments,
  useCampaignsSummary,
  usePauseEnrollment,
  useResumeEnrollment,
  useAddLeadsToCampaign,
  useRetryLeadOutreachStep,
  useAutomationPreview,
} from '../campaigns';
import { apiClient } from '../client';

vi.mock('../client', () => ({
  apiClient: {
    get: vi.fn().mockResolvedValue({ data: { success: true, data: {} } }),
    post: vi.fn().mockResolvedValue({ data: { success: true, data: {} } }),
    put: vi.fn().mockResolvedValue({ data: { success: true, data: {} } }),
    delete: vi.fn().mockResolvedValue({ data: { success: true } }),
    patch: vi.fn().mockResolvedValue({ data: { success: true, data: {} } }),
  },
}));

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

beforeEach(() => {
  vi.mocked(apiClient.get).mockReset();
  vi.mocked(apiClient.post).mockReset();
  vi.mocked(apiClient.put).mockReset();
  vi.mocked(apiClient.delete).mockReset();
  queryClient.clear();
});

describe('campaigns API hooks', () => {
  // ── Queries ─────────────────────────────────────────────────────────────

  it('useCampaigns fetches from /campaigns', async () => {
    const campaigns = [{ id: 'c1', name: 'Test' }];
    vi.mocked(apiClient.get).mockResolvedValue({ data: { success: true, data: campaigns } });

    const { result } = renderHook(() => useCampaigns(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(apiClient.get).toHaveBeenCalledWith('/campaigns', { params: undefined });
    expect(result.current.data).toEqual(campaigns);
  });

  it('useCampaigns passes pipeline_id param', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: { success: true, data: [] } });

    renderHook(() => useCampaigns({ pipeline_id: 'pipe-1' }), { wrapper });

    await waitFor(() => expect(apiClient.get).toHaveBeenCalled());
    expect(apiClient.get).toHaveBeenCalledWith('/campaigns', { params: { pipeline_id: 'pipe-1' } });
  });

  it('useCampaign fetches a single campaign by id', async () => {
    const campaign = { id: 'c1', name: 'Q3 Push' };
    vi.mocked(apiClient.get).mockResolvedValue({ data: { success: true, data: campaign } });

    const { result } = renderHook(() => useCampaign('c1'), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(apiClient.get).toHaveBeenCalledWith('/campaigns/c1');
    expect(result.current.data).toEqual(campaign);
  });

  it('useCampaign does not fetch when id is empty', () => {
    const { result } = renderHook(() => useCampaign(''), { wrapper });

    expect(result.current.fetchStatus).toBe('idle');
    expect(apiClient.get).not.toHaveBeenCalled();
  });

  it('useCampaignStats fetches stats', async () => {
    const stats = { total_leads: 10, sent: 8, delivered: 7, opened: 5, replied: 2, failed: 1 };
    vi.mocked(apiClient.get).mockResolvedValue({ data: { success: true, data: stats } });

    const { result } = renderHook(() => useCampaignStats('c1'), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(apiClient.get).toHaveBeenCalledWith('/campaigns/c1/stats');
    expect(result.current.data).toEqual(stats);
  });

  it('useCampaignStepStats fetches step stats', async () => {
    const stepStats = [{ step_number: 1, sent: 5, delivered: 4, opened: 3, replied: 1, failed: 0 }];
    vi.mocked(apiClient.get).mockResolvedValue({ data: { success: true, data: stepStats } });

    const { result } = renderHook(() => useCampaignStepStats('c1'), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(apiClient.get).toHaveBeenCalledWith('/campaigns/c1/stats/steps');
    expect(result.current.data).toEqual(stepStats);
  });

  it('useCampaignStepStats defaults to empty array when data is null', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: { success: true, data: null } });

    const { result } = renderHook(() => useCampaignStepStats('c1'), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual([]);
  });

  it('useCampaignLeads fetches enrolled leads', async () => {
    const leads = [{ lead_id: 'l1', business_name: 'Acme', lead_status: 'active' }];
    vi.mocked(apiClient.get).mockResolvedValue({ data: { success: true, data: leads } });

    const { result } = renderHook(() => useCampaignLeads('c1'), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(apiClient.get).toHaveBeenCalledWith('/campaigns/c1/leads');
    expect(result.current.data).toEqual(leads);
  });

  it('useAutomationPreview fetches preview when enabled', async () => {
    const preview = { eligibleLeads: [], skippedLeads: [], expectedJobs: 0 };
    vi.mocked(apiClient.get).mockResolvedValue({ data: { success: true, data: preview } });

    const { result } = renderHook(() => useAutomationPreview('c1', true), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(apiClient.get).toHaveBeenCalledWith('/campaigns/c1/automation-preview');
    expect(result.current.data).toEqual(preview);
  });

  it('useAutomationPreview does not fetch when disabled', () => {
    const { result } = renderHook(() => useAutomationPreview('c1', false), { wrapper });

    expect(result.current.fetchStatus).toBe('idle');
    expect(apiClient.get).not.toHaveBeenCalled();
  });

  // ── Mutations ───────────────────────────────────────────────────────────

  it('useCreateCampaign POSTs to /campaigns', async () => {
    const created = { id: 'c1', name: 'New Campaign' };
    vi.mocked(apiClient.post).mockResolvedValue({ data: { success: true, data: created } });

    const { result } = renderHook(() => useCreateCampaign(), { wrapper });

    const res = await result.current.mutateAsync({ name: 'New Campaign', tone: 'formal' });

    expect(apiClient.post).toHaveBeenCalledWith('/campaigns', { name: 'New Campaign', tone: 'formal' });
    expect(res).toEqual(created);
  });

  it('useUpdateCampaign PUTs to /campaigns/:id', async () => {
    const updated = { id: 'c1', name: 'Updated' };
    vi.mocked(apiClient.put).mockResolvedValue({ data: { success: true, data: updated } });

    const { result } = renderHook(() => useUpdateCampaign(), { wrapper });

    const res = await result.current.mutateAsync({ id: 'c1', input: { name: 'Updated' } });

    expect(apiClient.put).toHaveBeenCalledWith('/campaigns/c1', { name: 'Updated' });
    expect(res).toEqual(updated);
  });

  it('useDeleteCampaign DELETEs /campaigns/:id', async () => {
    vi.mocked(apiClient.delete).mockResolvedValue({ data: { success: true } });

    const { result } = renderHook(() => useDeleteCampaign(), { wrapper });

    await result.current.mutateAsync('c1');

    expect(apiClient.delete).toHaveBeenCalledWith('/campaigns/c1');
  });

  it('useLaunchCampaign POSTs to /campaigns/:id/launch', async () => {
    const campaign = { id: 'c1', status: 'active' };
    vi.mocked(apiClient.post).mockResolvedValue({
      data: { success: true, data: campaign, meta: { automation: { enqueued: 5, skipped: 1, mockMode: false } } },
    });

    const { result } = renderHook(() => useLaunchCampaign(), { wrapper });

    const res = await result.current.mutateAsync('c1');

    expect(apiClient.post).toHaveBeenCalledWith('/campaigns/c1/launch');
    expect(res.campaign).toEqual(campaign);
    expect(res.automation).toEqual({ enqueued: 5, skipped: 1, mockMode: false });
  });

  it('usePauseCampaign POSTs to /campaigns/:id/pause', async () => {
    const campaign = { id: 'c1', status: 'paused' };
    const operations = { frozen: 1, inFlight: 0, cancelledJobs: 2, durable: false };
    vi.mocked(apiClient.post).mockResolvedValue({
      data: { success: true, data: campaign, meta: { operations } },
    });

    const { result } = renderHook(() => usePauseCampaign(), { wrapper });

    const res = await result.current.mutateAsync('c1');

    expect(apiClient.post).toHaveBeenCalledWith('/campaigns/c1/pause');
    expect(res).toEqual({ campaign, operations });
  });

  it('useResumeCampaign POSTs to /campaigns/:id/resume', async () => {
    const campaign = { id: 'c1', status: 'active' };
    const operations = { restored: 1, unknownTiming: 0, durable: false };
    vi.mocked(apiClient.post).mockResolvedValue({
      data: { success: true, data: campaign, meta: { operations } },
    });

    const { result } = renderHook(() => useResumeCampaign(), { wrapper });

    const res = await result.current.mutateAsync('c1');

    expect(apiClient.post).toHaveBeenCalledWith('/campaigns/c1/resume');
    expect(res).toEqual({ campaign, operations });
  });

  it('useAddLeadsToCampaign POSTs lead_ids to /campaigns/:id/leads', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: { success: true, data: { added: 3, enqueued: 0 } } });

    const { result } = renderHook(() => useAddLeadsToCampaign(), { wrapper });

    const res = await result.current.mutateAsync({ campaignId: 'c1', leadIds: ['l1', 'l2', 'l3'] });

    expect(apiClient.post).toHaveBeenCalledWith('/campaigns/c1/leads', { lead_ids: ['l1', 'l2', 'l3'] });
    expect(res).toEqual({ added: 3, enqueued: 0 });
  });

  it('useRetryLeadOutreachStep POSTs to /campaigns/:id/leads/:leadId/retry', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: { success: true, data: { enqueued: true } } });

    const { result } = renderHook(() => useRetryLeadOutreachStep(), { wrapper });

    const res = await result.current.mutateAsync({ campaignId: 'c1', leadId: 'l1' });

    expect(apiClient.post).toHaveBeenCalledWith('/campaigns/c1/leads/l1/retry');
    expect(res).toEqual({ enqueued: true });
  });
});

describe('campaign operations hooks', () => {
  beforeEach(() => {
    vi.mocked(apiClient.get).mockReset();
    vi.mocked(apiClient.post).mockReset();
  });

  it('useCampaignOperations GETs the operations overview', async () => {
    const overview = { campaignId: 'c1', nextActivity: null, scheduledCount: 0 };
    vi.mocked(apiClient.get).mockResolvedValue({ data: { success: true, data: overview } });

    const { result } = renderHook(() => useCampaignOperations('c1'), { wrapper });

    await waitFor(() => expect(result.current.data).toEqual(overview));
    expect(apiClient.get).toHaveBeenCalledWith('/campaigns/c1/operations');
  });

  it('useCampaignSchedule GETs committed and projected work', async () => {
    const schedule = { committed: [], projected: [], meta: { limit: 50 } };
    vi.mocked(apiClient.get).mockResolvedValue({ data: { success: true, data: schedule } });

    const { result } = renderHook(() => useCampaignSchedule('c1'), { wrapper });

    await waitFor(() => expect(result.current.data).toEqual(schedule));
    expect(apiClient.get).toHaveBeenCalledWith(
      '/campaigns/c1/schedule',
      expect.objectContaining({ params: expect.objectContaining({ limit: 50 }) }),
    );
  });

  it('useCampaignEnrollments GETs the paged enrollment list', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { success: true, data: [], meta: { hasMore: true, nextCursor: 'cursor-1' } },
    });

    const { result } = renderHook(() => useCampaignEnrollments('c1', { search: 'acme' }), { wrapper });

    await waitFor(() => expect(result.current.data?.hasMore).toBe(true));
    expect(apiClient.get).toHaveBeenCalledWith(
      '/campaigns/c1/enrollments',
      expect.objectContaining({ params: expect.objectContaining({ search: 'acme' }) }),
    );
  });

  it('useCampaignsSummary batches ids into a single request', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: { success: true, data: [] } });

    const { result } = renderHook(() => useCampaignsSummary(['c2', 'c1']), { wrapper });

    await waitFor(() => expect(result.current.data).toEqual([]));
    expect(apiClient.get).toHaveBeenCalledWith(
      '/campaigns/operations-summary',
      expect.objectContaining({ params: expect.objectContaining({ ids: 'c1,c2' }) }),
    );
  });

  it('usePauseEnrollment POSTs the optimistic version', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({
      data: { success: true, data: { enrollmentStatus: 'paused' } },
    });

    const { result } = renderHook(() => usePauseEnrollment(), { wrapper });

    const res = await result.current.mutateAsync({
      campaignId: 'c1',
      leadId: 'l1',
      expectedGeneration: 2,
    });

    expect(apiClient.post).toHaveBeenCalledWith(
      '/campaigns/c1/enrollments/l1/pause',
      expect.objectContaining({ expectedGeneration: 2 }),
    );
    expect(res).toEqual({ enrollmentStatus: 'paused' });
  });

  it('useResumeEnrollment POSTs an optional explicit schedule', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({
      data: { success: true, data: { status: 'active', nextDueAt: null } },
    });

    const { result } = renderHook(() => useResumeEnrollment(), { wrapper });

    const res = await result.current.mutateAsync({
      campaignId: 'c1',
      leadId: 'l1',
      expectedGeneration: 3,
      nextDueAt: '2026-10-20T09:00:00.000Z',
    });

    expect(apiClient.post).toHaveBeenCalledWith(
      '/campaigns/c1/enrollments/l1/resume',
      expect.objectContaining({ nextDueAt: '2026-10-20T09:00:00.000Z' }),
    );
    expect(res).toEqual({ status: 'active', nextDueAt: null });
  });
});


describe('large campaign summary lists', () => {
  it('combines all summaries from batches of at most 100 distinct IDs', async () => {
    const ids = Array.from({ length: 205 }, (_, i) => `campaign-${String(i).padStart(3, '0')}`);
    vi.mocked(apiClient.get).mockImplementation(async (_url, config) => ({
      data: { data: (config?.params.ids as string).split(',').map((campaignId) => ({
        campaignId, scheduled: 0, failed: 1, uncertain: 0, nextDueAt: null,
      })) },
    }));
    const { result } = renderHook(() => useCampaignsSummary([...ids, ids[0]]), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(apiClient.get).toHaveBeenCalledTimes(3);
    expect(vi.mocked(apiClient.get).mock.calls.map(([, config]) => config?.params.ids.split(',').length)).toEqual([100, 100, 5]);
    expect(result.current.data?.map((row) => row.campaignId)).toEqual(ids);
  });
});
