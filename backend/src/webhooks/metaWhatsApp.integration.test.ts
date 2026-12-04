import { createHmac } from 'node:crypto';
import express from 'express';
import request from 'supertest';

jest.mock('../workers/queue', () => ({}));
jest.mock('../shared/events/eventBus', () => ({}));
jest.mock('./facebook-handlers', () => ({}));

const databaseSocket = process.env.WHATSAPP_TEST_PG_SOCKET;
const databaseUrl = databaseSocket?.startsWith('/tmp/crm-wa-pg.')
  ? `postgresql://crm_test@localhost:55483/postgres?host=${encodeURIComponent(databaseSocket)}`
  : process.env.CI === 'true' && process.env.DATABASE_URL?.endsWith('/crm_test')
    ? process.env.DATABASE_URL
    : undefined;
const integration = databaseUrl ? describe : describe.skip;

integration('WhatsApp template review webhook and PostgreSQL', () => {
  let app: express.Express;
  let db: typeof import('../shared/utils/db');
  let findReviews: typeof import('../modules/templates/metaWhatsApp.repository').findMetaTemplateReviews;
  const secret = 'local-whatsapp-webhook-test';
  const templateId = '12345';
  const accountId = '23456';
  const otherAccountId = '34567';
  const newer = 1_798_666_123;
  const previousSecret = process.env.WHATSAPP_APP_SECRET;
  const previousDatabaseUrl = process.env.DATABASE_URL;
  const previousPoolMin = process.env.DATABASE_POOL_MIN;
  const previousPoolMax = process.env.DATABASE_POOL_MAX;

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl;
    process.env.DATABASE_POOL_MIN = '0';
    process.env.DATABASE_POOL_MAX = '1';
    process.env.WHATSAPP_APP_SECRET = secret;
    db = await import('../shared/utils/db');
    ({ findMetaTemplateReviews: findReviews } = await import('../modules/templates/metaWhatsApp.repository'));
    const { webhooksRoutes } = await import('./webhooks.routes');
    app = express();
    app.use(express.json({
      verify: (req, _res, rawBody) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = rawBody;
      },
    }));
    app.use('/webhooks', webhooksRoutes);
    await db.query(`
      CREATE TYPE pg_temp.webhook_event_status AS ENUM ('received', 'processed', 'failed');
      CREATE TYPE pg_temp.outreach_status AS ENUM (
        'queued', 'sent', 'delivered', 'opened', 'clicked', 'replied', 'failed', 'bounced'
      );
      CREATE TEMP TABLE webhook_events (
        id UUID DEFAULT gen_random_uuid(),
        provider VARCHAR(50) NOT NULL,
        event_id VARCHAR(255) NOT NULL,
        raw_payload JSONB NOT NULL,
        signature_header TEXT,
        error_message TEXT,
        lead_id UUID,
        status pg_temp.webhook_event_status NOT NULL,
        received_at TIMESTAMPTZ DEFAULT NOW(),
        processed_at TIMESTAMPTZ,
        UNIQUE (provider, event_id)
      );
      CREATE TEMP TABLE outreach_logs (
        lead_id UUID DEFAULT gen_random_uuid(),
        channel TEXT NOT NULL DEFAULT 'whatsapp',
        external_msg_id TEXT NOT NULL,
        status pg_temp.outreach_status NOT NULL DEFAULT 'sent',
        delivered_at TIMESTAMPTZ,
        opened_at TIMESTAMPTZ,
        error_message TEXT,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
  }, 30_000);

  afterAll(() => {
    const previousEnvironment = {
      WHATSAPP_APP_SECRET: previousSecret,
      DATABASE_URL: previousDatabaseUrl,
      DATABASE_POOL_MIN: previousPoolMin,
      DATABASE_POOL_MAX: previousPoolMax,
    };
    for (const [key, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  function event(id: string, time: number, status: string, reason: string) {
    return {
      id,
      time,
      changes: [{
        field: 'message_template_status_update',
        value: { message_template_id: templateId, event: status, reason },
      }],
    };
  }

  function submit(entry: unknown[], signingSecret = secret) {
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry });
    const signature = createHmac('sha256', signingSecret).update(body).digest('hex');
    return request(app).post('/webhooks/whatsapp')
      .set('content-type', 'application/json')
      .set('x-hub-signature-256', `sha256=${signature}`)
      .send(body);
  }

  it('rejects unsigned changes and stores each valid decision once, ordered by Meta time and scoped by account', async () => {
    const rejection = event(accountId, newer, 'REJECTED', 'INVALID_FORMAT');
    await submit([rejection], 'wrong-secret').expect(401);
    await expect(findReviews(accountId)).resolves.toEqual([]);

    await submit([null, rejection, event(otherAccountId, newer + 1, 'APPROVED', 'NONE')]).expect(200);
    await submit([event(accountId, newer - 1, 'APPROVED', 'NONE'), rejection]).expect(200);

    await expect(findReviews(accountId)).resolves.toEqual([
      { templateId, time: newer, status: 'REJECTED', reason: 'INVALID_FORMAT' },
    ]);
    await expect(findReviews(otherAccountId)).resolves.toEqual([
      { templateId, time: newer + 1, status: 'APPROVED', reason: null },
    ]);
    await expect(db.query('SELECT event_id FROM webhook_events')).resolves.toHaveLength(3);
  });

  it('records later statuses for the same message ID and preserves legacy references', async () => {
    const raw = 'wamid.school-fixture';
    const legacy = 'wamid.legacy-fixture';
    await db.query('INSERT INTO outreach_logs (external_msg_id) VALUES ($1), ($2)', [
      raw, `wam:${legacy}`,
    ]);
    const pushStatuses = (statuses: unknown[]) =>
      submit([{ id: accountId, changes: [{ field: 'messages', value: { statuses } }] }]);
    const sent = { id: raw, status: 'sent', timestamp: String(newer) };
    await pushStatuses([sent]).expect(200);
    await pushStatuses([sent]).expect(200);
    const failed = {
      id: legacy, status: 'failed', timestamp: String(newer + 2),
      errors: [{ code: 131049, title: 'Delivery limited by Meta' }],
    };
    await pushStatuses([
      { id: raw, status: 'delivered', timestamp: String(newer + 1) },
      failed,
    ]).expect(200);
    await pushStatuses([failed]).expect(200);
    await pushStatuses([{ ...sent, timestamp: String(newer + 3) }]).expect(200);

    const rows = await db.query(
      'SELECT external_msg_id, status, delivered_at, error_message FROM outreach_logs',
    );
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({
        external_msg_id: raw, status: 'delivered', delivered_at: new Date((newer + 1) * 1000),
      }),
      expect.objectContaining({
        external_msg_id: `wam:${legacy}`, status: 'failed',
        error_message: 'WhatsApp 131049: Delivery limited by Meta',
      }),
    ]));
  });

});
