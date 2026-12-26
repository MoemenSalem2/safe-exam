import { Router } from 'express';
import { Role } from '@safe-exam/shared';
import { authenticate, requireRole } from '../../middleware/auth.middleware.js';
import { securityController } from './security.controller.js';
import { mediaController } from '../media/media.controller.js';

export const securityRouter = Router();

securityRouter.use(authenticate, requireRole(Role.ADMINISTRATOR));

securityRouter.get('/dashboard', (req, res, next) =>
  securityController.getDashboard(req, res, next)
);
securityRouter.put('/settings/retention', (req, res, next) =>
  mediaController.updateRetentionPolicy(req, res, next)
);
securityRouter.get('/users', (req, res, next) => securityController.listUsers(req, res, next));
securityRouter.get('/users/:id', (req, res, next) =>
  securityController.getUserDetail(req, res, next)
);
securityRouter.patch('/users/:id/status', (req, res, next) =>
  securityController.updateUserStatus(req, res, next)
);
securityRouter.put('/users/:id/roles', (req, res, next) =>
  securityController.updateUserRoles(req, res, next)
);
securityRouter.get('/audit-logs', (req, res, next) =>
  securityController.listAuditLogs(req, res, next)
);
securityRouter.get('/audit-logs/export.csv', (req, res, next) =>
  securityController.exportAuditLogsCsv(req, res, next)
);
securityRouter.get('/audit-logs/:id', (req, res, next) =>
  securityController.getAuditLogDetail(req, res, next)
);
securityRouter.get('/audit-integrity/verify', (req, res, next) =>
  securityController.verifyAuditIntegrity(req, res, next)
);
securityRouter.post('/audit-integrity/verify', (req, res, next) =>
  securityController.verifyAuditIntegrity(req, res, next)
);
