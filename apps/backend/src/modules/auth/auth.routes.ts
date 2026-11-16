import { Router, Request, Response } from 'express';

export const authRouter = Router();

authRouter.all('*', (_req: Request, res: Response) => {
  res.status(501).json({
    error: {
      code: 'NOT_YET_IMPLEMENTED',
      message: 'Authentication and session management module is scheduled for Phase 3.1.',
      details: null,
      timestamp: new Date().toISOString(),
    },
  });
});
