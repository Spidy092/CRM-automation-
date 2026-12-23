import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from './client';
import type { ApiResponse } from './client';

export type CampaignStatus = 'draft' | 'active' | 'paused' | 'completed' | 'archived';
export type OutreachTone = 'formal' | 'professional' | 'conversational';
export type AutonomyLevel = 'supervised' | 'guarded' | 'autopilot';

export interface Campaign {
  id: string;
  name: string;
  status: CampaignStatus;
  tone: OutreachTone;
  target_industries: string[];
  target_countries: string[];
  sequence_id: string | null;
  pipeline_id: string | null;
  trigger_stage_id: string | null;
  /** Lead source_platform values that auto-enroll a new lead into this campaign. */
  trigger_source: string[] | null;
  /** Lead tags that auto-enroll a new lead into this campaign (any-match). */
  trigger_tags: string[] | null;
  ai_personalization_enabled: boolean;
  autonomy_level: AutonomyLevel;
  ai_min_confidence: number;
  ab_test_enabled: boolean;
  ab_test_metric: string;
  ab_test_min_samples: number;
  ab_test_confidence: number;
  ab_test_auto_promote: boolean;
  send_window_enabled: boolean;
  /** Local hour (0–23), inclusive, in send_window_timezone. */
  send_window_start_hour: number;
  /** Local hour (1–24), exclusive, in send_window_timezone. */
  send_window_end_hour: number;
  /** Allowed ISO weekdays, 1 = Monday … 7 = Sunday. */
  send_window_days: number[];
  send_window_timezone: string;
  /** Max messages per campaign-local day; null = unlimited. */
  daily_send_limit: number | null;
  created_by: string;
  created_by_name?: string | null;
  launched_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CampaignStats {
  total_leads: number;
  sent: number;
  delivered: number;
  opened: number;
  replied: number;
  failed: number;
}

export interface AutomationPreview {
  campaignId: string;
  sequenceId: string | null;
  firstStep: {
    stepNumber: number;
    channel: 'whatsapp' | 'email' | 'sms' | 'phone_call';
    templateId: string;
    delayHours: number;
  } | null;
  eligibleLeads: Array<{ leadId: string; businessName: string; destination: string }>;
  skippedLeads: Array<{ leadId: string; businessName: string; reasons: string[] }>;
  templateIssues: string[];
  connectorIssues: string[];
  /** Timing policies that block launch (e.g. nonzero first-step delay). */
  schedulingIssues: string[];
  expectedJobs: number;
  mockMode: boolean;
}

export interface AutomationLaunchMeta {
  enqueued: number;
  skipped: number;
  mockMode: boolean;
  skippedLeads?: Array<{ leadId: string; businessName: string; reasons: string[] }>;
  schedulingFailures?: Array<{ leadId: string; error: string }>;
  durable?: boolean;
}

export interface CreateCampaignInput {
  name: string;
  tone?: OutreachTone;
  target_industries?: string[];
  target_countries?: string[];
  sequence_id?: string;
  pipeline_id?: string | null;
  trigger_stage_id?: string | null;
  trigger_source?: string[] | null;
  trigger_tags?: string[] | null;
  ai_personalization_enabled?: boolean;
  autonomy_level?: AutonomyLevel;
  ai_min_confidence?: number;
  ab_test_enabled?: boolean;
  ab_test_metric?: string;
  ab_test_min_samples?: number;
  ab_test_confidence?: number;
  ab_test_auto_promote?: boolean;
  send_window_enabled?: boolean;
  send_window_start_hour?: number;
  send_window_end_hour?: number;
  send_window_days?: number[];
  send_window_timezone?: string;
  daily_send_limit?: number | null;
}

export interface UpdateCampaignInput {
  name?: string;
  tone?: OutreachTone;
  target_industries?: string[];
  target_countries?: string[];
  sequence_id?: string;
  pipeline_id?: string | null;
  trigger_stage_id?: string | null;
  trigger_source?: string[] | null;
  trigger_tags?: string[] | null;
  ai_personalization_enabled?: boolean;
  autonomy_level?: AutonomyLevel;
  ai_min_confidence?: number;
  ab_test_enabled?: boolean;
  ab_test_metric?: string;
  ab_test_min_samples?: number;
  ab_test_confidence?: number;
  ab_test_auto_promote?: boolean;
  send_window_enabled?: boolean;
  send_window_start_hour?: number;
  send_window_end_hour?: number;
  send_window_days?: number[];
  send_window_timezone?: string;
  daily_send_limit?: number | null;
}

export function useCampaigns(params?: { pipeline_id?: string }, enabled = true) {
  return useQuery({
    enabled,
    queryKey: params?.pipeline_id ? ['campaigns', params] : ['campaigns'],
    queryFn: async () => {
      const response = await apiClient.get<ApiResponse<Campaign[]>>('/campaigns', { params });
      return response.data.data;
    },
  });
}

export function useCampaign(id: string) {
  return useQuery({
    queryKey: ['campaigns', id],
    queryFn: async () => {
      const response = await apiClient.get<ApiResponse<Campaign>>(`/campaigns/${id}`);
      return response.data.data;
    },
    enabled: !!id,
  });
}

export function useAutomationPreview(id: string, enabled = false) {
  return useQuery({
    queryKey: ['campaigns', id, 'automation-preview'],
    queryFn: async () => {
      const response = await apiClient.get<ApiResponse<AutomationPreview>>(
        `/campaigns/${id}/automation-preview`,
      );
      return response.data.data;
    },
    enabled: !!id && enabled,
  });
}

export function useCampaignStats(id: string) {
  return useQuery({
    queryKey: ['campaigns', id, 'stats'],
    queryFn: async () => {
      const response = await apiClient.get<ApiResponse<CampaignStats>>(`/campaigns/${id}/stats`);
      return response.data.data;
    },
    enabled: !!id,
    refetchInterval: 15_000,
  });
}

export interface CampaignStepStats {
  step_number: number;
  attempts: number;
  sent: number;
  delivered: number;
  opened: number;
  replied: number;
  failed: number;
}

export function useCampaignStepStats(id: string) {
  return useQuery({
    queryKey: ['campaigns', id, 'stats', 'steps'],
    queryFn: async () => {
      const response = await apiClient.get<ApiResponse<CampaignStepStats[]>>(
        `/campaigns/${id}/stats/steps`,
      );
      return response.data.data ?? [];
    },
    enabled: !!id,
    refetchInterval: 15_000,
  });
}

export interface CampaignLeadProgress {
  lead_id: string;
  business_name: string | null;
  contact_name: string | null;
  lead_status: string;
  latest_step: number | null;
  step_status: string | null;
  step_time: string | null;
  step_error: string | null;
}

export function useCampaignLeads(campaignId: string) {
  return useQuery({
    queryKey: ['campaigns', campaignId, 'leads'],
    queryFn: async () => {
      const response = await apiClient.get<ApiResponse<CampaignLeadProgress[]>>(`/campaigns/${campaignId}/leads`);
      return response.data.data;
    },
    enabled: Boolean(campaignId),
  });
}

export function useRetryLeadOutreachStep() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ campaignId, leadId }: { campaignId: string; leadId: string }) => {
      const response = await apiClient.post<ApiResponse<{ enqueued: boolean }>>(
        `/campaigns/${campaignId}/leads/${leadId}/retry`,
      );
      return response.data.data;
    },
    onSuccess: (_, { campaignId }) => {
      queryClient.invalidateQueries({ queryKey: ['campaigns', campaignId, 'leads'] });
      queryClient.invalidateQueries({ queryKey: ['campaigns', campaignId, 'stats'] });
    },
  });
}

export function useCreateCampaign() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: CreateCampaignInput) => {
      const response = await apiClient.post<ApiResponse<Campaign>>('/campaigns', input);
      return response.data.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
    },
  });
}

export function useUpdateCampaign() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, input }: { id: string; input: UpdateCampaignInput }) => {
      const response = await apiClient.put<ApiResponse<Campaign>>(`/campaigns/${id}`, input);
      return response.data.data;
    },
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      queryClient.invalidateQueries({ queryKey: ['campaigns', id] });
    },
  });
}

export function useDeleteCampaign() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: string) => {
      await apiClient.delete(`/campaigns/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
    },
  });
}

export function useLaunchCampaign() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: string) => {
      const response = await apiClient.post<ApiResponse<Campaign>>(`/campaigns/${id}/launch`);
      return {
        campaign: response.data.data,
        automation: response.data.meta?.automation as AutomationLaunchMeta | undefined,
      };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
    },
  });
}

export interface CampaignLaunchSchedule {
  launchAt: string;
  status: 'scheduled' | 'running' | 'completed' | 'failed';
  failureReason?: string;
}

export function useCampaignLaunchSchedule(id: string) {
  return useQuery({
    queryKey: ['campaigns', id, 'launch-schedule'],
    queryFn: async (): Promise<CampaignLaunchSchedule | null> => {
      const response = await apiClient.get<ApiResponse<CampaignLaunchSchedule | null>>(
        `/campaigns/${id}/launch-schedule`,
      );
      return response.data.data ?? null;
    },
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === 'scheduled' || status === 'running' ? 15_000 : false;
    },
  });
}

export function useChangeCampaignLaunchSchedule(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (launchAt: string | null): Promise<void> => {
      const path = `/campaigns/${id}/launch-schedule`;
      if (launchAt) await apiClient.post(path, { launchAt });
      else await apiClient.delete(path);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['campaigns', id] }),
  });
}

export interface PauseOperationsResult {
  frozen: number;
  inFlight: number | null;
  cancelledJobs: number;
  durable: boolean;
}

export interface ResumeOperationsResult {
  restored: number;
  unknownTiming: number;
  durable: boolean;
}

export function usePauseCampaign() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: string) => {
      const response = await apiClient.post<ApiResponse<Campaign>>(`/campaigns/${id}/pause`);
      return {
        campaign: response.data.data,
        operations: response.data.meta?.operations as PauseOperationsResult | undefined,
      };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
    },
  });
}

export function useResumeCampaign() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: string) => {
      const response = await apiClient.post<ApiResponse<Campaign>>(`/campaigns/${id}/resume`);
      return {
        campaign: response.data.data,
        operations: response.data.meta?.operations as ResumeOperationsResult | undefined,
      };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
    },
  });
}

export function useAddLeadsToCampaign() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ campaignId, leadIds }: {
      campaignId: string;
      leadIds: string[];
    }): Promise<{ added: number; enqueued: number; remainingLeadIds?: string[]; batchError?: unknown }> => {
      const totals = { added: 0, enqueued: 0 };
      const batchSize = 100;
      for (let offset = 0; offset < leadIds.length; offset += batchSize) {
        try {
          const response = await apiClient.post<ApiResponse<typeof totals>>(
            `/campaigns/${campaignId}/leads`,
            { lead_ids: leadIds.slice(offset, offset + batchSize) },
          );
          totals.added += response.data.data.added;
          totals.enqueued += response.data.data.enqueued;
        } catch (error) {
          if (offset === 0) throw error;
          return { ...totals, remainingLeadIds: leadIds.slice(offset), batchError: error };
        }
      }
      return totals;
    },
    onSuccess: (_, { campaignId }) => {
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      queryClient.invalidateQueries({ queryKey: ['campaigns', campaignId] });
      queryClient.invalidateQueries({ queryKey: ['campaigns', campaignId, 'stats'] });
      queryClient.invalidateQueries({ queryKey: ['campaigns', campaignId, 'leads'] });
    },
  });
}

export function useCampaignEnrollmentOptions(enabled: boolean) {
  return useQuery({
    queryKey: ['campaign-enrollment-options'],
    enabled,
    queryFn: async () => {
      const response = await apiClient.get<ApiResponse<{ sources: string[]; tags: string[] }>>('/campaigns/enrollment-options');
      return response.data.data;
    },
  });
}

// ── Campaign operations (phases 1–2) ─────────────────────────────────────────
// Bounded refresh: poll while the screen is visible, stop when hidden, and
// invalidate after mutations. Times shown always come from the backend.

/** Refresh cadence for operational panels while the campaign screen is visible. */
export const OPERATIONS_REFRESH_MS = 15_000;
export const CAMPAIGN_DETAILS_PAGE_SIZE = 10;

export type WaitingReason =
  | 'sequence_delay'
  | 'outside_sending_hours'
  | 'daily_limit'
  | 'campaign_paused'
  | 'enrollment_paused'
  | 'manual_task_pending'
  | 'retry_backoff'
  | 'sender_unavailable'
  | 'scheduling_unavailable'
  | 'review_required';

export interface OperationsNextActivity {
  kind: 'committed';
  leadId: string;
  businessName: string | null;
  stepNumber: number;
  channel: string;
  dueAt: string;
  dueLabel: string;
}

export interface CampaignOperations {
  campaignId: string;
  status: CampaignStatus;
  timezone: string;
  durable: boolean;
  scheduleAvailable?: boolean;
  nextActivity: OperationsNextActivity | null;
  scheduledCount: number;
  potentialRemaining: number;
  sentToday: number;
  dailyLimit: number | null;
  capacityRemaining: number | null;
  attempts: number;
  failedUnresolved: number;
  uncertain: number;
  executionsByState: Array<{ state: string; channel: string; count: number }>;
  waitingReasons: Array<{ reason: WaitingReason; count: number }>;
  attention: Array<{ kind: 'failed' | 'uncertain' | 'unknown_timing'; count: number; label: string }>;
  computedAt: string;
}

export function useCampaignOperations(id: string) {
  return useQuery({
    queryKey: ['campaigns', id, 'operations'],
    queryFn: async () => {
      const response = await apiClient.get<ApiResponse<CampaignOperations>>(
        `/campaigns/${id}/operations`,
      );
      return response.data.data;
    },
    enabled: !!id,
    staleTime: OPERATIONS_REFRESH_MS,
    refetchInterval: OPERATIONS_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
}

export interface ScheduleCommittedItem {
  leadId: string;
  businessName: string | null;
  stepNumber: number;
  channel: string;
  state: string;
  dueAt: string | null;
  dueLabel: string | null;
}

export interface ScheduleProjectedItem {
  leadId: string;
  stepNumber: number;
  channel: string;
  estimatedDueAt: string;
  estimatedDueLabel: string;
}

export interface CampaignSchedule {
  committed: ScheduleCommittedItem[];
  projected: ScheduleProjectedItem[];
  meta: { limit: number };
}

export function useCampaignSchedule(id: string) {
  return useQuery({
    queryKey: ['campaigns', id, 'schedule'],
    queryFn: async () => {
      const response = await apiClient.get<ApiResponse<CampaignSchedule>>(
        `/campaigns/${id}/schedule`,
        { params: { limit: 50 } },
      );
      return response.data.data;
    },
    enabled: !!id,
    refetchInterval: OPERATIONS_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
}

export interface ActivityItem {
  id: string;
  kind: string;
  leadId: string | null;
  stepNumber: number | null;
  channel: string | null;
  status: string | null;
  createdAt: string;
}

export function useCampaignActivity(id: string, page: { limit: number; cursor?: string }) {
  return useQuery({
    queryKey: ['campaigns', id, 'activity', page],
    queryFn: async () => {
      const response = await apiClient.get<ApiResponse<ActivityItem[]>>(
        `/campaigns/${id}/activity`,
        { params: page },
      );
      return {
        items: response.data.data ?? [],
        hasMore: (response.data.meta?.hasMore as boolean | undefined) ?? false,
        nextCursor: (response.data.meta?.nextCursor as string | undefined) ?? null,
      };
    },
    enabled: !!id,
    refetchInterval: page.cursor ? false : OPERATIONS_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
}

export interface EnrollmentProgressItem {
  leadId: string;
  businessName: string | null;
  contactName: string | null;
  leadStatus: string;
  enrollmentStatus: string;
  completedSteps: number;
  totalSteps: number | null;
  nextAction: {
    kind: 'committed' | 'projected';
    stepNumber: number;
    channel: string;
    dueAt: string | null;
    dueLabel: string | null;
  } | null;
  waitingReason: WaitingReason | null;
  waitingDetail: string | null;
  terminalReason: string | null;
  lastActivity: { at: string; status: string } | null;
  openTasks: number;
  schedulingGeneration: number;
  timingUnknown: boolean;
  actions: { pause: boolean; resume: boolean; retry: boolean; reschedule: boolean };
}

export function useCampaignEnrollments(
  campaignId: string,
  filters?: { search?: string; enrollmentStatus?: string; cursor?: string; limit?: number },
) {
  return useQuery({
    queryKey: ['campaigns', campaignId, 'enrollments', filters],
    queryFn: async () => {
      const response = await apiClient.get<ApiResponse<EnrollmentProgressItem[]>>(
        `/campaigns/${campaignId}/enrollments`,
        { params: { limit: 25, ...filters } },
      );
      return {
        items: response.data.data ?? [],
        hasMore: (response.data.meta?.hasMore as boolean | undefined) ?? false,
        nextCursor: (response.data.meta?.nextCursor as string | undefined) ?? null,
      };
    },
    enabled: Boolean(campaignId),
    refetchInterval: OPERATIONS_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
}

export function usePauseEnrollment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      campaignId,
      leadId,
      reason,
      expectedGeneration,
    }: {
      campaignId: string;
      leadId: string;
      reason?: string;
      expectedGeneration: number;
    }) => {
      const response = await apiClient.post<ApiResponse<{ enrollmentStatus: string }>>(
        `/campaigns/${campaignId}/enrollments/${leadId}/pause`,
        { reason, expectedGeneration },
      );
      return response.data.data;
    },
    onSuccess: (_, { campaignId }) => {
      queryClient.invalidateQueries({ queryKey: ['campaigns', campaignId, 'enrollments'] });
      queryClient.invalidateQueries({ queryKey: ['campaigns', campaignId, 'operations'] });
    },
  });
}

export function useResumeEnrollment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      campaignId,
      leadId,
      expectedGeneration,
      nextDueAt,
    }: {
      campaignId: string;
      leadId: string;
      expectedGeneration: number;
      nextDueAt?: string;
    }) => {
      const response = await apiClient.post<ApiResponse<{ status: string; nextDueAt: string | null }>>(
        `/campaigns/${campaignId}/enrollments/${leadId}/resume`,
        { expectedGeneration, nextDueAt },
      );
      return response.data.data;
    },
    onSuccess: (_, { campaignId }) => {
      queryClient.invalidateQueries({ queryKey: ['campaigns', campaignId, 'enrollments'] });
      queryClient.invalidateQueries({ queryKey: ['campaigns', campaignId, 'operations'] });
    },
  });
}

export interface CampaignSummaryRow {
  campaignId: string;
  scheduled: number;
  queued: number | null;
  nextDelayedAt: string | null;
  failed: number;
  uncertain: number;
  nextDueAt: string | null;
}

/**
 * Bulk requests of at most 100 IDs, combined for campaign-list filtering.
 * Disabled when there is nothing to summarize.
 */
export function useCampaignsSummary(campaignIds: string[]) {
  const ids = [...new Set(campaignIds)].sort();
  const key = ids.join(',');
  return useQuery({
    queryKey: ['campaigns', 'operations-summary', key],
    queryFn: async () => {
      const summaries: CampaignSummaryRow[] = [];
      // Sequential batches bound concurrent requests even for a large fleet.
      for (let offset = 0; offset < ids.length; offset += 100) {
        const response = await apiClient.get<ApiResponse<CampaignSummaryRow[]>>(
          '/campaigns/operations-summary',
          { params: { ids: ids.slice(offset, offset + 100).join(',') } },
        );
        summaries.push(...(response.data.data ?? []));
      }
      return summaries;
    },
    enabled: campaignIds.length > 0,
    refetchInterval: OPERATIONS_REFRESH_MS,
    refetchIntervalInBackground: false,
  });
}

export type InactivityTrigger = 'no-open' | 'no-reply';

export function useInactivityFollowUpPreview(
  id: string,
  trigger: InactivityTrigger | undefined,
  input: { channel?: 'email' | 'sms'; delayHours?: number; includePast?: boolean },
  enabled: boolean,
) {
  const delay = input.delayHours ?? 0;
  return useQuery({
    queryKey: ['inactivity-follow-up-preview', id, trigger, input],
    enabled: enabled && Boolean(trigger) && Boolean(input.channel) &&
      Number.isInteger(delay) && delay >= 1 && delay <= 720 && input.includePast !== undefined,
    queryFn: async ({ signal }) => {
      const response = await apiClient.get<ApiResponse<{ eligible: number }>>(
        `/campaigns/${id}/inactivity-follow-up/${trigger}/preview`, { params: input, signal },
      );
      return response.data.data;
    },
  });
}

function followUpPath(id: string, linkId?: string, inactivity?: InactivityTrigger): string {
  if (inactivity) return `/campaigns/${id}/inactivity-follow-up/${inactivity}`;
  return linkId
    ? `/campaigns/${id}/link-clicks/${linkId}/follow-up`
    : `/campaigns/${id}/open-follow-up`;
}

export function useCampaignOpenFollowUp(id: string, linkId?: string, inactivity?: InactivityTrigger) {
  return useQuery({
    queryKey: ['campaign-open-follow-up', id, linkId, inactivity],
    queryFn: async () => {
      const response = await apiClient.get<ApiResponse<{ configured: boolean }>>(followUpPath(id, linkId, inactivity));
      return response.data.data;
    },
  });
}

export function useCreateCampaignOpenFollowUp(id: string, linkId?: string, inactivity?: InactivityTrigger) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      channel: 'email' | 'sms';
      templateId: string;
      delayHours: number;
      includePast: boolean;
    }) => {
      await apiClient.post(followUpPath(id, linkId, inactivity), input);
    },
    onSuccess: () => queryClient.setQueryData(['campaign-open-follow-up', id, linkId, inactivity], { configured: true }),
  });
}

interface CampaignLinkClick {
  id: string;
  label: string;
  position: number;
  lead_id: string;
  lead_name: string;
  first_clicked_at: string;
  last_clicked_at: string;
  click_count: number;
}

export function useCampaignLinkClicks(id: string, offset: number) {
  return useQuery({
    queryKey: ['campaign-link-clicks', id, offset],
    queryFn: async () => {
      const response = await apiClient.get<ApiResponse<{ items: CampaignLinkClick[]; hasMore: boolean;
        links: { id: string; label: string; position: number; template_name: string }[] }>>(
        `/campaigns/${id}/link-clicks`, { params: { offset } },
      );
      return response.data.data;
    },
  });
}
