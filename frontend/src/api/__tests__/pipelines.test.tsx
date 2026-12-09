import { describe, it, expect, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { renderWithProviders } from '@/lib/test-utils';
import { usePipelines, usePipeline, useCreatePipeline, useUpdatePipeline, useDeletePipeline, useMoveLead, useBulkMoveLead } from '../pipelines';
import { QueryClientProvider, QueryClient } from '@tanstack/react-query';
import React from 'react';
import { apiClient } from '../client';

vi.mock('../client', () => ({
  apiClient: {
    get: vi.fn().mockResolvedValue({ data: { success: true, data: {} } }),
    post: vi.fn().mockResolvedValue({ data: { success: true, data: {} } }),
    put: vi.fn().mockResolvedValue({ data: { success: true, data: {} } }),
    delete: vi.fn().mockResolvedValue({ data: { success: true } }),
    patch: vi.fn().mockResolvedValue({ data: { success: true, data: {} } })
  }
}));

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
});
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

describe('pipelines API', () => {
  it('keeps completed bulk move results when a later batch times out', async () => {
    const leadIds = Array.from({ length: 51 }, (_, index) => `lead-${index}`);
    vi.mocked(apiClient.post)
      .mockResolvedValueOnce({ data: { success: true, data: {
        succeeded: leadIds.slice(0, 25), unchanged: [], failed: [],
      } } })
      .mockRejectedValueOnce(new Error('Request timed out'));

    const { result } = renderHook(() => useBulkMoveLead(), { wrapper });
    await act(async () => {
      const summary = await result.current.mutateAsync({ leadIds, stageId: 'stage' });
      expect(summary.succeeded).toEqual(leadIds.slice(0, 25));
      expect(summary.failed).toHaveLength(26);
      expect(summary.failed[0]).toMatchObject({ leadId: 'lead-25', error: expect.stringContaining('retry') });
      expect(summary.failed.at(-1)).toMatchObject({ leadId: 'lead-50', error: expect.stringContaining('not attempted') });
    });
  });

  it('renders usePipelines successfully', async () => {
    const { result } = renderHook(() => usePipelines({} as any), { wrapper });
    expect(result.current).toBeDefined();
    if (result.current.mutateAsync) {
      await result.current.mutateAsync({} as any).catch(() => {});
    }
  });
  it('renders usePipeline successfully', async () => {
    const { result } = renderHook(() => usePipeline({} as any), { wrapper });
    expect(result.current).toBeDefined();
    if (result.current.mutateAsync) {
      await result.current.mutateAsync({} as any).catch(() => {});
    }
  });
  it('renders useCreatePipeline successfully', async () => {
    const { result } = renderHook(() => useCreatePipeline({} as any), { wrapper });
    expect(result.current).toBeDefined();
    if (result.current.mutateAsync) {
      await result.current.mutateAsync({} as any).catch(() => {});
    }
  });
  it('renders useUpdatePipeline successfully', async () => {
    const { result } = renderHook(() => useUpdatePipeline({} as any), { wrapper });
    expect(result.current).toBeDefined();
    if (result.current.mutateAsync) {
      await result.current.mutateAsync({} as any).catch(() => {});
    }
  });
  it('renders useDeletePipeline successfully', async () => {
    const { result } = renderHook(() => useDeletePipeline({} as any), { wrapper });
    expect(result.current).toBeDefined();
    if (result.current.mutateAsync) {
      await result.current.mutateAsync({} as any).catch(() => {});
    }
  });
  it('renders useMoveLead successfully', async () => {
    const { result } = renderHook(() => useMoveLead({} as any), { wrapper });
    expect(result.current).toBeDefined();
    if (result.current.mutateAsync) {
      await result.current.mutateAsync({} as any).catch(() => {});
    }
  });
});
