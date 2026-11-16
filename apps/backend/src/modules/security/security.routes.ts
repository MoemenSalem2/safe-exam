import { Router, Request, Response } from 'express';

export const securityRouter = Router();

securityRouter.all('*', (_req: Request, res: Response) => {
  res.status(501).json({
    error: {
      code: 'NOT_YET_IMPLEMENTED',
      message:
        'Forensic audit logging and administrative security module is scheduled for Phase 3.1+.',
      details: null,
      timestamp: new Date().toISOString(),
    },
  });
});
