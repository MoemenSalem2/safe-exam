import express, { Router } from 'express';
import { Role } from '@safe-exam/shared';
import { authenticate, requireRole } from '../../middleware/auth.middleware.js';
import { mediaController } from './media.controller.js';

export const mediaRouter = Router();

// Stream endpoint authenticates via signed ephemeral playback token (supporting HTML5 <video> Range requests)
mediaRouter.get('/:id/stream', (req, res, next) => mediaController.streamRecording(req, res, next));

// Policy status is readable by any authenticated user (student, instructor, administrator)
mediaRouter.get('/policy-status', authenticate, (req, res, next) =>
  mediaController.getPolicyStatus(req, res, next)
);

mediaRouter.put('/policy', authenticate, requireRole(Role.ADMINISTRATOR), (req, res, next) =>
  mediaController.updateRetentionPolicy(req, res, next)
);

// Student recording ingestion endpoints
mediaRouter.post('/sessions', authenticate, requireRole(Role.STUDENT), (req, res, next) =>
  mediaController.createSession(req, res, next)
);

mediaRouter.put(
  '/:id/chunks/:index',
  authenticate,
  requireRole(Role.STUDENT),
  express.raw({ type: ['video/webm', 'application/octet-stream'], limit: '11mb' }),
  (req, res, next) => mediaController.uploadChunk(req, res, next)
);

mediaRouter.post('/:id/stop', authenticate, requireRole(Role.STUDENT), (req, res, next) =>
  mediaController.stopSession(req, res, next)
);

// Instructor metadata inspection remains route-gated, while playback/streaming/download
// categorically enforce Administrator / Integrity Officer isolation in service & audit layers.
mediaRouter.get(
  '/',
  authenticate,
  requireRole(Role.INSTRUCTOR, Role.ADMINISTRATOR, Role.INTEGRITY_OFFICER),
  (req, res, next) => mediaController.listRecordings(req, res, next)
);

mediaRouter.get(
  '/attempts/:attemptId',
  authenticate,
  requireRole(Role.INSTRUCTOR, Role.ADMINISTRATOR, Role.INTEGRITY_OFFICER),
  (req, res, next) => mediaController.getAttemptRecording(req, res, next)
);

mediaRouter.get(
  '/:id',
  authenticate,
  requireRole(Role.INSTRUCTOR, Role.ADMINISTRATOR, Role.INTEGRITY_OFFICER),
  (req, res, next) => mediaController.getRecordingDetail(req, res, next)
);

mediaRouter.post('/:id/playback-session', authenticate, (req, res, next) =>
  mediaController.createPlaybackSession(req, res, next)
);

// Download endpoint (enforces explicit DOWNLOAD grant in service layer and logs denied attempts)
mediaRouter.get('/:id/download', authenticate, (req, res, next) =>
  mediaController.downloadRecording(req, res, next)
);

// Administrative governance endpoints
mediaRouter.post(
  '/:id/legal-hold',
  authenticate,
  requireRole(Role.ADMINISTRATOR, Role.INTEGRITY_OFFICER),
  (req, res, next) => mediaController.toggleLegalHold(req, res, next)
);

mediaRouter.post(
  '/:id/quarantine',
  authenticate,
  requireRole(Role.ADMINISTRATOR, Role.INTEGRITY_OFFICER),
  (req, res, next) => mediaController.quarantineRecording(req, res, next)
);

mediaRouter.post('/:id/grants', authenticate, requireRole(Role.ADMINISTRATOR), (req, res, next) =>
  mediaController.grantAccess(req, res, next)
);

mediaRouter.delete(
  '/:id/grants/:grantId',
  authenticate,
  requireRole(Role.ADMINISTRATOR),
  (req, res, next) => mediaController.revokeAccess(req, res, next)
);

mediaRouter.post('/:id/purge', authenticate, requireRole(Role.ADMINISTRATOR), (req, res, next) =>
  mediaController.purgeRecording(req, res, next)
);
