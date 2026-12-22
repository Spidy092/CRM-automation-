import {
  campaignAttributionHandler,
  emailAttributionPreviewHandler,
} from '../tracking/email-attribution.controller';
import { Router } from 'express';
import { wrap } from '../../shared/utils/asyncHandler';
import { authenticate } from '../../shared/middleware/auth';
import { authorize } from '../../shared/middleware/rbac';
import { authenticatedLimiter } from '../../shared/middleware/rateLimiter';
import {
  enrollmentOptionsHandler,
  getCampaignLinkClicksHandler,
  listCampaignsHandler,
  getCampaignHandler,
  createCampaignHandler,
  updateCampaignHandler,
  deleteCampaignHandler,
  automationPreviewHandler,
  launchCampaignHandler,
  getLaunchScheduleHandler,
  createLaunchScheduleHandler,
  cancelLaunchScheduleHandler,
  pauseCampaignHandler,
  resumeCampaignHandler,
  addLeadsHandler,
  removeLeadHandler,
  listCampaignLeadsHandler,
  getOpenFollowUpHandler,
  createOpenFollowUpHandler,
  getClickFollowUpHandler,
  previewInactivityFollowUpHandler,
  getInactivityFollowUpHandler,
  activateInactivityFollowUpHandler,
  createClickFollowUpHandler,
  getCampaignStatsHandler,
  getCampaignStepStatsHandler,
  retryLeadOutreachStepHandler,
  getCampaignOperationsHandler,
  getCampaignScheduleHandler,
  getCampaignActivityHandler,
  listCampaignEnrollmentsHandler,
  pauseCampaignEnrollmentHandler,
  resumeCampaignEnrollmentHandler,
  getCampaignsSummaryHandler,
} from './campaigns.controller';

const router = Router();

router.use(wrap(authenticate), authenticatedLimiter);

router.get('/', wrap(listCampaignsHandler));
router.get(
  '/enrollment-options',
  authorize('admin', 'manager', 'marketing'),
  wrap(enrollmentOptionsHandler),
);
// Bulk operational summary — registered before '/:id' so the literal path wins.
router.get(
  '/operations-summary',
  authorize('admin', 'manager', 'sales', 'marketing', 'viewer'),
  wrap(getCampaignsSummaryHandler),
);
router.post(
  '/email-attribution/preview',
  authorize('admin', 'manager', 'marketing'),
  wrap(emailAttributionPreviewHandler),
);
router.get('/:id', wrap(getCampaignHandler));
router.post('/', authorize('admin', 'manager', 'marketing'), wrap(createCampaignHandler));
router.put('/:id', authorize('admin', 'manager', 'marketing'), wrap(updateCampaignHandler));
router.delete('/:id', authorize('admin', 'manager'), wrap(deleteCampaignHandler));

router.get(
  '/:id/automation-preview',
  authorize('admin', 'manager'),
  wrap(automationPreviewHandler),
);
router.post('/:id/launch', authorize('admin', 'manager'), wrap(launchCampaignHandler));
router.get('/:id/launch-schedule', authorize('admin', 'manager'), wrap(getLaunchScheduleHandler));
router.post(
  '/:id/launch-schedule',
  authorize('admin', 'manager'),
  wrap(createLaunchScheduleHandler),
);
router.delete(
  '/:id/launch-schedule',
  authorize('admin', 'manager'),
  wrap(cancelLaunchScheduleHandler),
);
router.post('/:id/pause', authorize('admin', 'manager'), wrap(pauseCampaignHandler));
router.post('/:id/resume', authorize('admin', 'manager'), wrap(resumeCampaignHandler));

router.post('/:id/leads', authorize('admin', 'manager', 'marketing'), wrap(addLeadsHandler));
router.delete(
  '/:id/leads/:leadId',
  authorize('admin', 'manager', 'marketing'),
  wrap(removeLeadHandler),
);
router.get('/:id/leads', wrap(listCampaignLeadsHandler));
router.get(
  '/:id/open-follow-up',
  authorize('admin', 'manager', 'marketing'),
  wrap(getOpenFollowUpHandler),
);
router.post(
  '/:id/open-follow-up',
  authorize('admin', 'manager', 'marketing'),
  wrap(createOpenFollowUpHandler),
);
router.get(
  '/:id/link-clicks',
  authorize('admin', 'manager', 'marketing'),
  wrap(getCampaignLinkClicksHandler),
);
router.get(
  '/:id/link-clicks/:linkId/follow-up',
  authorize('admin', 'manager', 'marketing'),
  wrap(getClickFollowUpHandler),
);
router.post(
  '/:id/link-clicks/:linkId/follow-up',
  authorize('admin', 'manager', 'marketing'),
  wrap(createClickFollowUpHandler),
);
router.get(
  '/:id/inactivity-follow-up/:trigger/preview',
  authorize('admin', 'manager', 'marketing'),
  wrap(previewInactivityFollowUpHandler),
);
router.get(
  '/:id/inactivity-follow-up/:trigger',
  authorize('admin', 'manager', 'marketing'),
  wrap(getInactivityFollowUpHandler),
);
router.post(
  '/:id/inactivity-follow-up/:trigger',
  authorize('admin', 'manager', 'marketing'),
  wrap(activateInactivityFollowUpHandler),
);
router.get(
  '/:id/email-attribution',
  authorize('admin', 'manager', 'marketing'),
  wrap(campaignAttributionHandler),
);
router.get('/:id/stats', wrap(getCampaignStatsHandler));
router.get('/:id/stats/steps', wrap(getCampaignStepStatsHandler));
router.get(
  '/:id/operations',
  authorize('admin', 'manager', 'sales', 'marketing', 'viewer'),
  wrap(getCampaignOperationsHandler),
);
router.get(
  '/:id/schedule',
  authorize('admin', 'manager', 'sales', 'marketing', 'viewer'),
  wrap(getCampaignScheduleHandler),
);
router.get(
  '/:id/activity',
  authorize('admin', 'manager', 'sales', 'marketing', 'viewer'),
  wrap(getCampaignActivityHandler),
);
router.get(
  '/:id/enrollments',
  authorize('admin', 'manager', 'sales', 'marketing', 'viewer'),
  wrap(listCampaignEnrollmentsHandler),
);
router.post(
  '/:id/enrollments/:leadId/pause',
  authorize('admin', 'manager', 'sales'),
  wrap(pauseCampaignEnrollmentHandler),
);
router.post(
  '/:id/enrollments/:leadId/resume',
  authorize('admin', 'manager', 'sales'),
  wrap(resumeCampaignEnrollmentHandler),
);
router.post(
  '/:id/leads/:leadId/retry',
  authorize('admin', 'manager', 'sales'),
  wrap(retryLeadOutreachStepHandler),
);

export { router as campaignsRoutes };
