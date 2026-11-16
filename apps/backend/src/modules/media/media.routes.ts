import { Router, Request, Response } from 'express';

export const mediaRouter = Router();

mediaRouter.all('*', (_req: Request, res: Response) => {
  res.status(501).json({
    error: {
      code: 'NOT_YET_IMPLEMENTED',
      message: 'Media chunk ingestion and playback proxy module is scheduled for Phase 6.5.',
      details: null,
      timestamp: new Date().toISOString(),
    },
  });
});
