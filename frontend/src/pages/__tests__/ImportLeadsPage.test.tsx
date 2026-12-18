import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { renderWithProviders } from '@/lib/test-utils';
import { ImportLeadsPage } from '../ImportLeadsPage';
import { apiClient } from '@/api/client';

vi.mock('@/api/client', () => {
  const genericData = Object.assign([
    {
      id: '1',
      name: 'Test',
      source_type: 'google_places',
      config: {},
      status: 'active',
      role: 'admin',
      created_at: new Date().toISOString(),
      email: 'test@test.com',
      stages: [],
      score: 100,
      lead_id: '1',
      score_value: 100,
      content: 'test',
      type: 'test',
      is_default: true,
      last_name: 'Test',
      first_name: 'Test',
      campaign_id: '1',
      user_id: '1',
      position: 1,
      is_active: true,
      target_industries: [],
      tags: [],
      custom_fields: {},
      rules: []
    }
  ], {
    items: [],
    meta: { limit: 10, hasMore: false, total: 0 },
    recentActivity: [{ date: '2023-01-01', leads: 5, outreach: 10 }, { date: '2023-01-02', leads: 6, outreach: 12 }],
    leadSources: [{ name: 'Test', value: 10 }],
    myPipelineStages: [{ name: 'Test', count: 5 }],
    pipelineConversion: 50,
    totalLeads: 100,
    qualifiedLeads: 20,
    totalCampaigns: 5,
    activeOutreach: 10,
    campaigns: [],
    metrics: {
      activeOutreach: 10,
      totalLeads: 100,
      conversionRate: 20,
      revenue: 50000,
      avgScore: 85
    },
    rules: [],
    users: [],
    pipelines: [],
    fields: [],
    stages: [],
    assignments: [],
    logs: [],
    content: ""
  });

  return {
    apiClient: {
      get: vi.fn().mockResolvedValue({ data: { success: true, data: genericData } }),
      post: vi.fn().mockResolvedValue({ data: { success: true, data: genericData } }),
      put: vi.fn().mockResolvedValue({ data: { success: true, data: genericData } }),
      delete: vi.fn().mockResolvedValue({ data: { success: true } }),
      patch: vi.fn().mockResolvedValue({ data: { success: true, data: genericData } })
    }
  };
});

describe('ImportLeadsPage', () => {
  it('shows linked cross-source candidates from a read-only import preview', async () => {
    vi.mocked(apiClient.post).mockResolvedValueOnce({
      data: { success: true, data: {
        total: 1, created: 1, updated: 0, failed: 0, errors: [],
        cross_source_matches: [{
          row: 2, lead_id: 'existing-lead', business_name: 'Acme', source_platform: 'website',
          channels: ['email', 'phone'], candidate_count: 2,
        }],
      } },
    });
    const { container } = renderWithProviders(<ImportLeadsPage />);
    const input = container.querySelector('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [new File(['business_name\nAcme'], 'leads.csv')] } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview import' }));

    const matches = await screen.findByRole('region', { name: 'Possible duplicates across sources' });
    expect(within(matches).getByRole('link', { name: 'Acme' })).toHaveAttribute('href', '/leads/existing-lead');
    expect(within(matches).getByText('email and phone')).toBeInTheDocument();
    expect(within(matches).getByText('+1 possible matches')).toBeInTheDocument();
    expect(vi.mocked(apiClient.post).mock.calls.at(-1)?.[1]?.get('preview')).toBe('true');
    expect(screen.getByRole('button', { name: 'Confirm import' })).toBeInTheDocument();
  });

  it.each([true, false])('submits stage automation on import when checked: %s', async (enabled) => {
    vi.mocked(apiClient.get).mockResolvedValueOnce({
      data: { success: true, data: [{
        id: 'pipeline',
        name: 'swaragh pipeline',
        stages: [{ id: 'stage', name: 'New Lead', is_terminal_won: false, is_terminal_lost: false }],
      }] },
    });
    const summary = { data: { success: true, data: { total: 1, created: 1, updated: 0, failed: 0, errors: [] } } };
    vi.mocked(apiClient.post).mockResolvedValueOnce(summary).mockResolvedValueOnce(summary);
    const { container } = renderWithProviders(<ImportLeadsPage />);
    await screen.findByRole('option', { name: 'New Lead' });
    fireEvent.change(screen.getByLabelText('Stage for new leads'), { target: { value: 'stage' } });

    const automation = screen.getByRole('checkbox', { name: /Run stage automation/ });
    expect(automation).toBeChecked();
    if (!enabled) fireEvent.click(automation);

    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [new File(['business_name\nAcme'], 'leads.csv')] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Preview import' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm import' }));
    await screen.findByText('Import summary');

    const submitted = vi.mocked(apiClient.post).mock.calls.at(-1)?.[1] as FormData;
    expect(submitted.get('pipeline_stage_id')).toBe('stage');
    expect(submitted.get('trigger_stage_automation')).toBe(enabled ? 'true' : 'false');
    expect(submitted.get('preview')).toBeNull();
  });

  it('renders successfully', async () => {
    const { container } = renderWithProviders(<ImportLeadsPage />);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(container).toBeTruthy();
  });
});
