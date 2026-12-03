import { Router } from 'express';
import { wrap } from '../../shared/utils/asyncHandler';
import { authenticate } from '../../shared/middleware/auth';
import { authorize } from '../../shared/middleware/rbac';
import { authenticatedLimiter, publicLimiter } from '../../shared/middleware/rateLimiter';
import {
  listSequencesHandler,
  getSequenceHandler,
  createSequenceHandler,
  updateSequenceHandler,
  deleteSequenceHandler,
  getSequenceStatsHandler,
  getLeadTimelineHandler,
  getLeadLogsHandler,
  listTasksHandler,
  getTaskHandler,
  sendManualOutreachHandler,
  quickSendHandler,
  listMetaWhatsAppTemplatesHandler,
  createTaskHandler,
  updateTaskHandler,
  unsubscribeOutreachHandler,
} from './outreach.controller';

const router = Router();

// Recipient capability tokens authorize only opt-out; scanners cannot mutate via GET.
router.post('/unsubscribe', publicLimiter, wrap(unsubscribeOutreachHandler));

router.use(wrap(authenticate), authenticatedLimiter);

// Sequences
router.get('/sequences', wrap(listSequencesHandler));
router.get('/sequences/:id', wrap(getSequenceHandler));
router.get('/sequences/:id/stats', wrap(getSequenceStatsHandler));
router.post('/sequences', authorize('admin', 'marketing'), wrap(createSequenceHandler));
router.put('/sequences/:id', authorize('admin', 'marketing'), wrap(updateSequenceHandler));
router.delete('/sequences/:id', authorize('admin', 'marketing'), wrap(deleteSequenceHandler));

// Lead activity timeline
router.get('/leads/:leadId/timeline', wrap(getLeadTimelineHandler));
router.get('/leads/:leadId/logs', wrap(getLeadLogsHandler));

router.get(
  '/whatsapp/templates',
  authorize('admin', 'manager', 'sales', 'marketing'),
  wrap(listMetaWhatsAppTemplatesHandler),
);

router.post('/send', authorize('admin', 'manager', 'sales'), wrap(sendManualOutreachHandler));
router.post(
  '/leads/:leadId/quick-send',
  authorize('admin', 'manager', 'sales'),
  wrap(quickSendHandler),
);

// Tasks (sales + admin + manager can create/update)
router.get('/tasks', authorize('admin', 'manager', 'sales'), wrap(listTasksHandler));
router.get('/tasks/:id', authorize('admin', 'manager', 'sales'), wrap(getTaskHandler));
router.post('/tasks', authorize('admin', 'manager', 'sales'), wrap(createTaskHandler));
router.put('/tasks/:id', authorize('admin', 'manager', 'sales'), wrap(updateTaskHandler));

export { router as outreachRoutes };
