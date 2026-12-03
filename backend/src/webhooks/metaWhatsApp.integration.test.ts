import { createHmac } from 'node:crypto';
import express from 'express';
import request from 'supertest';

jest.mock('./webhook-handlers', () => ({}));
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
      CREATE TEMP TABLE webhook_events (
        provider VARCHAR(50) NOT NULL,
        event_id VARCHAR(255) NOT NULL,
        raw_payload JSONB NOT NULL,
        status pg_temp.webhook_event_status NOT NULL,
        received_at TIMESTAMPTZ DEFAULT NOW(),
        processed_at TIMESTAMPTZ,
        UNIQUE (provider, event_id)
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
});
