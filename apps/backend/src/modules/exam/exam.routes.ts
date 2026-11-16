import { Router, Request, Response } from 'express';

export const examRouter = Router();

examRouter.all('*', (_req: Request, res: Response) => {
  res.status(501).json({
    error: {
      code: 'NOT_YET_IMPLEMENTED',
      message:
        'Examination lifecycle and question management module is scheduled for Phase 3.2 / Phase 4.',
      details: null,
      timestamp: new Date().toISOString(),
    },
  });
});
