import { Router, Request, Response } from 'express';

export const telemetryRouter = Router();

telemetryRouter.all('*', (_req: Request, res: Response) => {
  res.status(501).json({
    error: {
      code: 'NOT_YET_IMPLEMENTED',
      message: 'Behavioral telemetry ingestion module is scheduled for Phase 5.',
      details: null,
      timestamp: new Date().toISOString(),
    },
  });
});
