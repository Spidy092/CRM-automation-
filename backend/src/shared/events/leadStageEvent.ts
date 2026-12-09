import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { appendDomainEvent } from './outbox.service';

export async function persistLeadStageEvent(
  leadId: string,
  payload: { fromStageId: string | null; toStageId: string; pipelineId: string },
  client: PoolClient,
): Promise<void> {
  const event = await appendDomainEvent(
    {
      eventType: 'lead.stage_moved',
      aggregateType: 'lead',
      aggregateId: leadId,
      idempotencyKey: `lead.stage_moved:${randomUUID()}`,
      payload,
    },
    client,
  );
  if (!event.ok) throw event.error;
}
