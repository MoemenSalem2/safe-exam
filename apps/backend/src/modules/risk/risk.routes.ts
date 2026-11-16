import { Router, Request, Response } from 'express';

export const riskRouter = Router();

riskRouter.all('*', (_req: Request, res: Response) => {
  res.status(501).json({
    error: {
      code: 'NOT_YET_IMPLEMENTED',
      message: 'Behavioral risk assessment scoring engine is scheduled for Phase 7.',
      details: null,
      timestamp: new Date().toISOString(),
    },
  });
});
