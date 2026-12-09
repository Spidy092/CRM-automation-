import { AppError } from '../../shared/middleware/errorHandler';
import { writeAuditLog } from '../../shared/utils/audit';
import { resolveStageOutcome } from '../../shared/utils/leadOutcome';
import { enqueueLeadEvent } from '../../workers/queue';
import { findLeadByIdForUpdate, updateLeadOutcome } from '../leads/leads.repository';
import { withTransaction } from '../../shared/utils/db';
import { insertActivity } from '../activities/activities.repository';
import { runPostCommitEffects } from '../leads/leads.service';
import {
  findPipelines,
  findPipelineById,
  findPipelineWithStages,
  insertPipelineWithStages,
  updatePipeline,
  deletePipeline,
  insertStage,
  updateStage,
  deleteStage,
  countLeadsInStage,
  findStagesByPipeline,
  findStageById,
  moveLeadToStage,
  findDefaultPipeline,
} from './pipeline.repository';
import {
  CreatePipelineInput,
  UpdatePipelineInput,
  CreateStageInput,
  UpdateStageInput,
  Pipeline,
  PipelineStage,
  PipelineWithStages,
} from './pipeline.types';

interface Actor {
  id: string;
  role: string;
  ipAddress?: string | null;
}

export async function getAllPipelines(): Promise<PipelineWithStages[]> {
  return findPipelines();
}

export async function getPipelineById(id: string): Promise<PipelineWithStages> {
  const pipeline = await findPipelineWithStages(id);
  if (!pipeline) {
    throw new AppError('Pipeline not found', 404);
  }
  return pipeline;
}

export async function createPipeline(
  input: CreatePipelineInput,
  actor: Actor,
): Promise<PipelineWithStages> {
  const pipeline = await insertPipelineWithStages(
    input.name,
    input.is_default ?? false,
    input.stages,
    actor.id,
  );

  await writeAuditLog({
    userId: actor.id,
    action: 'pipeline.created',
    entityType: 'pipeline',
    entityId: pipeline.id,
    newValue: { name: pipeline.name, stages: input.stages },
    ipAddress: actor.ipAddress ?? null,
  });

  return pipeline;
}

export async function updatePipelineById(
  id: string,
  input: UpdatePipelineInput,
  actor: Actor,
): Promise<Pipeline> {
  const existing = await findPipelineById(id);
  if (!existing) {
    throw new AppError('Pipeline not found', 404);
  }

  const updated = await updatePipeline(id, input);

  await writeAuditLog({
    userId: actor.id,
    action: 'pipeline.updated',
    entityType: 'pipeline',
    entityId: id,
    oldValue: existing,
    newValue: updated,
    ipAddress: actor.ipAddress ?? null,
  });

  return updated;
}

export async function deletePipelineById(id: string, actor: Actor): Promise<void> {
  const existing = await findPipelineById(id);
  if (!existing) {
    throw new AppError('Pipeline not found', 404);
  }

  if (existing.is_default) {
    throw new AppError('Cannot delete the default pipeline', 400);
  }

  await deletePipeline(id);

  await writeAuditLog({
    userId: actor.id,
    action: 'pipeline.deleted',
    entityType: 'pipeline',
    entityId: id,
    oldValue: existing,
    ipAddress: actor.ipAddress ?? null,
  });
}

export async function getStages(pipelineId: string): Promise<PipelineStage[]> {
  const pipeline = await findPipelineById(pipelineId);
  if (!pipeline) {
    throw new AppError('Pipeline not found', 404);
  }
  return findStagesByPipeline(pipelineId);
}

export async function createStage(
  pipelineId: string,
  input: CreateStageInput,
  actor: Actor,
): Promise<PipelineStage> {
  const pipeline = await findPipelineById(pipelineId);
  if (!pipeline) {
    throw new AppError('Pipeline not found', 404);
  }

  const stage = await insertStage(
    pipelineId,
    input.name,
    input.position,
    input.is_terminal_won ?? false,
    input.is_terminal_lost ?? false,
  );

  await writeAuditLog({
    userId: actor.id,
    action: 'pipeline_stage.created',
    entityType: 'pipeline_stage',
    entityId: stage.id,
    newValue: { pipeline_id: pipelineId, ...input },
    ipAddress: actor.ipAddress ?? null,
  });

  return stage;
}

export async function updateStageById(
  id: string,
  input: UpdateStageInput,
  actor: Actor,
): Promise<PipelineStage> {
  const existing = await findStageById(id);
  if (!existing) {
    throw new AppError('Pipeline stage not found', 404);
  }

  const updated = await updateStage(id, input);

  await writeAuditLog({
    userId: actor.id,
    action: 'pipeline_stage.updated',
    entityType: 'pipeline_stage',
    entityId: id,
    oldValue: existing,
    newValue: updated,
    ipAddress: actor.ipAddress ?? null,
  });

  return updated;
}

export async function deleteStageById(id: string, actor: Actor): Promise<void> {
  const existing = await findStageById(id);
  if (!existing) {
    throw new AppError('Pipeline stage not found', 404);
  }

  const leadsCount = await countLeadsInStage(id);
  if (leadsCount > 0) {
    throw new AppError(
      `Cannot delete pipeline stage '${existing.name}' because ${leadsCount} lead(s) are currently assigned to it. Move or reassign leads first.`,
      400,
    );
  }

  await deleteStage(id);

  await writeAuditLog({
    userId: actor.id,
    action: 'pipeline_stage.deleted',
    entityType: 'pipeline_stage',
    entityId: id,
    oldValue: existing,
    ipAddress: actor.ipAddress ?? null,
  });
}

export async function moveLead(
  leadId: string,
  stageId: string,
  actor: Actor,
  transfer = false,
): Promise<boolean> {
  if (transfer && actor.role !== 'admin' && actor.role !== 'manager') {
    throw new AppError('Only admins and managers can transfer leads between pipelines', 403);
  }
  const moved = await withTransaction(async (client) => {
    const stage = await findStageById(stageId, client);
    if (!stage) throw new AppError('Pipeline stage not found', 404);

    const lead = await findLeadByIdForUpdate(leadId, client);
    if (!lead) throw new AppError('Lead not found', 404);
    if (actor.role === 'sales' && lead.assigned_to !== actor.id) {
      throw new AppError('Forbidden', 403);
    }
    if (lead.pipeline_stage_id === stageId) return null;

    if (lead.pipeline_stage_id && !transfer) {
      const currentStage = await findStageById(lead.pipeline_stage_id, client);
      if (currentStage && currentStage.pipeline_id !== stage.pipeline_id) {
        throw new AppError(
          'Target stage belongs to a different pipeline than the lead’s current pipeline',
          400,
        );
      }
    }

    const isTargetTerminal = stage.is_terminal_won || stage.is_terminal_lost;
    if (['won', 'lost', 'opted_out'].includes(lead.status) && !isTargetTerminal) {
      throw new AppError(
        'Cannot move a closed (won/lost/opted_out) lead to an active stage. Reopen the lead status first.',
        400,
      );
    }

    await moveLeadToStage(leadId, stageId, client);
    await insertActivity(
      {
        lead_id: leadId,
        user_id: actor.id,
        type: 'status_change',
        metadata: { field: 'pipeline_stage_id', from: lead.pipeline_stage_id, to: stageId },
      },
      client,
    );

    const outcome = resolveStageOutcome(lead.status, stage);
    if (outcome) {
      await updateLeadOutcome(leadId, outcome, client);
      await insertActivity(
        {
          lead_id: leadId,
          user_id: actor.id,
          type: 'status_change',
          metadata: {
            field: 'status',
            from: lead.status,
            to: outcome,
            reason: 'pipeline_stage_move',
          },
        },
        client,
      );
    }

    return { fromStageId: lead.pipeline_stage_id ?? null, pipelineId: stage.pipeline_id };
  });
  if (!moved) return false;

  await runPostCommitEffects(
    [
      () =>
        writeAuditLog({
          userId: actor.id,
          action: 'lead.stage_moved',
          entityType: 'lead',
          entityId: leadId,
          oldValue: { pipeline_stage_id: moved.fromStageId },
          newValue: { pipeline_stage_id: stageId },
          ipAddress: actor.ipAddress ?? null,
        }),
      async (): Promise<void> => {
        await enqueueLeadEvent({
          event: 'lead.stage_moved',
          leadId,
          payload: { ...moved, toStageId: stageId },
        });
      },
    ],
    { leadIds: [leadId] },
  );
  return true;
}

export async function bulkMoveLeads(
  leadIds: string[],
  stageId: string,
  actor: Actor,
  transfer = false,
): Promise<{
  succeeded: string[];
  unchanged: string[];
  failed: Array<{ leadId: string; error: string }>;
}> {
  const succeeded: string[] = [];
  const unchanged: string[] = [];
  const failed: Array<{ leadId: string; error: string }> = [];
  for (const leadId of new Set(leadIds)) {
    try {
      const moved = await moveLead(leadId, stageId, actor, transfer);
      if (moved) succeeded.push(leadId);
      else unchanged.push(leadId);
    } catch (error) {
      failed.push({
        leadId,
        error:
          error instanceof AppError && error.statusCode < 500
            ? error.message
            : 'Could not move this lead. Try again.',
      });
    }
  }
  return { succeeded, unchanged, failed };
}

export async function getDefaultPipeline(): Promise<Pipeline | null> {
  return findDefaultPipeline();
}
