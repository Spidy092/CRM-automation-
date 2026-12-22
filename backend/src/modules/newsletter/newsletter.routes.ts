import { newsletterAttributionHandler } from '../tracking/email-attribution.controller';
import { Router } from 'express';
import { draftHandler } from './newsletter.drafts.controller';
import { wrap } from '../../shared/utils/asyncHandler';
import { authenticate } from '../../shared/middleware/auth';
import { authorize } from '../../shared/middleware/rbac';
import { authenticatedLimiter, publicLimiter } from '../../shared/middleware/rateLimiter';
import {
  addNewsletterContactsHandler,
  subscribeHandler,
  confirmHandler,
  unsubscribeHandler,
  unsubscribeHandoffHandler,
  getPreferencesHandler,
  updatePreferencesHandler,
  listSubscribersHandler,
  getSubscriberHandler,
  updateAdminSubscriberPreferencesHandler,
  broadcastHandler,
  toggleAutomatedDigestHandler,
  getDigestConfigHandler,
  updateDigestConfigHandler,
  getSubscriberCountsHandler,
  getEligibleCountHandler,
  testSendHandler,
  exportSubscribersHandler,
  getDigestStatusHandler,
  getDigestDraftHandler,
  saveDigestDraftHandler,
  approveDigestDraftHandler,
  setDigestAutoSendHandler,
  listBroadcastsHandler,
  retryBroadcastHandler,
  listUncertainRecipientsHandler,
} from './newsletter.controller';

const router = Router();

// ── Public Routes (no auth) ──────────────────────────────────────────────

router.post('/subscribe', publicLimiter, wrap(subscribeHandler));
router.get('/confirm', publicLimiter, wrap(confirmHandler));
router.get('/unsubscribe', publicLimiter, wrap(unsubscribeHandoffHandler));
router.post('/unsubscribe', publicLimiter, wrap(unsubscribeHandler));
router.get('/preferences', publicLimiter, wrap(getPreferencesHandler));
router.patch('/preferences', publicLimiter, wrap(updatePreferencesHandler));

// ── Admin Routes (authenticated) ─────────────────────────────────────────

router.use('/admin', wrap(authenticate), authenticatedLimiter, authorize('admin', 'marketing'));
// Lead access is restricted to admins here; marketing cannot browse CRM leads.
router.post('/admin/contacts', authorize('admin'), wrap(addNewsletterContactsHandler));
router.get('/admin/subscribers', wrap(listSubscribersHandler));
router.get('/admin/subscribers/counts', wrap(getSubscriberCountsHandler));
router.get('/admin/subscribers/export', wrap(exportSubscribersHandler));
router.get('/admin/subscribers/:id', wrap(getSubscriberHandler));
router.patch('/admin/subscribers/:id/preferences', wrap(updateAdminSubscriberPreferencesHandler));
router.get('/admin/eligible-count', wrap(getEligibleCountHandler));
router.get('/admin/drafts', wrap(draftHandler('list')));
router.post('/admin/drafts', wrap(draftHandler('create')));
router.put('/admin/drafts/:id', wrap(draftHandler('update')));
router.delete('/admin/drafts/:id', wrap(draftHandler('delete')));
router.post('/admin/drafts/:id/send', wrap(draftHandler('send')));
router.get('/admin/broadcasts', wrap(listBroadcastsHandler));
router.get('/admin/broadcasts/:id/email-attribution', wrap(newsletterAttributionHandler));
router.post('/admin/broadcasts/:id/retry-failed', wrap(retryBroadcastHandler));
router.get('/admin/broadcasts/:id/uncertain-recipients', wrap(listUncertainRecipientsHandler));
router.post('/admin/broadcast', wrap(broadcastHandler));
router.post('/admin/test-send', wrap(testSendHandler));
router.post('/admin/automated-digest', wrap(toggleAutomatedDigestHandler));
router.get('/admin/digest-status', wrap(getDigestStatusHandler));
router.get('/admin/digest-config', wrap(getDigestConfigHandler));
router.put('/admin/digest-config', wrap(updateDigestConfigHandler));
router.get('/admin/digest-draft', wrap(getDigestDraftHandler));
router.post('/admin/digest-draft', wrap(saveDigestDraftHandler));
router.post('/admin/digest-draft/approve', wrap(approveDigestDraftHandler));
router.post('/admin/digest-auto-send', wrap(setDigestAutoSendHandler));

export { router as newsletterRoutes };
