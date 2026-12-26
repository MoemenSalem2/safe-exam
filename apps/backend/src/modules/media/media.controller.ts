import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import {
  Role,
  createRecordingSessionSchema,
  grantRecordingAccessSchema,
  quarantineRecordingSchema,
  revokeRecordingAccessSchema,
  stopRecordingSessionSchema,
  toggleLegalHoldSchema,
  updateRetentionPolicySchema,
} from '@safe-exam/shared';
import { AppError } from '../../middleware/errorHandler.js';
import { createReadStream, mediaService } from './media.service.js';
import { authService } from '../auth/auth.service.js';

const uuidSchema = z.string().uuid('Invalid UUID identifier');
const purgeRecordingBodySchema = z
  .object({
    reason: z.string().trim().min(1).max(1000).optional(),
  })
  .strict();

function pipeFileStream(
  filePath: string,
  res: Response,
  options?: { start?: number; end?: number }
): void {
  const stream = createReadStream(filePath, options);
  const cleanup = () => {
    if (!stream.destroyed) {
      stream.destroy();
    }
  };
  res.on('close', cleanup);
  stream.on('error', err => {
    // eslint-disable-next-line no-console
    console.error('Error streaming media file:', err);
    res.off('close', cleanup);
    if (!res.headersSent) {
      res.status(500).json({
        error: {
          code: 'MEDIA_STREAM_ERROR',
          message: 'Unable to stream examination media.',
          details: null,
          timestamp: new Date().toISOString(),
        },
      });
    } else {
      res.destroy(err);
    }
  });
  stream.pipe(res);
}

export class MediaController {
  private getActor(req: Request): { id: string; roles: Role[] } {
    if (!req.user?.sub) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication credentials missing');
    }
    return {
      id: req.user.sub,
      roles: req.user.roles || [],
    };
  }

  private parseUuid(value: string, label: string): string {
    const parsed = uuidSchema.safeParse(value);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', `Invalid ${label} UUID format`);
    }
    return parsed.data;
  }

  public async getPolicyStatus(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = await mediaService.getPolicyStatus();
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }

  public async updateRetentionPolicy(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const actor = this.getActor(req);
      const parsed = updateRetentionPolicySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid retention policy payload', {
          issues: parsed.error.flatten(),
        });
      }
      const data = await mediaService.updateRetentionPolicy(
        actor.id,
        actor.roles,
        parsed.data,
        req.ip
      );
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }

  public async createSession(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = this.getActor(req);
      const parsed = createRecordingSessionSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid recording session payload', {
          issues: parsed.error.flatten(),
        });
      }
      const result = await mediaService.createRecordingSession(actor.id, parsed.data);
      res.status(result.created ? 201 : 200).json({ data: result.recording });
    } catch (err) {
      next(err);
    }
  }

  public async uploadChunk(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = this.getActor(req);
      const recordingId = this.parseUuid(req.params.id, 'recording');
      const chunkIndex = Number(req.params.index);

      let chunkBuffer: Buffer;
      if (Buffer.isBuffer(req.body)) {
        chunkBuffer = req.body;
      } else if (
        req.body &&
        typeof req.body === 'object' &&
        typeof (req.body as { data_base64?: unknown }).data_base64 === 'string'
      ) {
        chunkBuffer = Buffer.from((req.body as { data_base64: string }).data_base64, 'base64');
      } else if (typeof req.body === 'string') {
        chunkBuffer = Buffer.from(req.body, 'utf8');
      } else {
        chunkBuffer = Buffer.alloc(0);
      }

      const clientChecksumHeader = req.header('X-Client-Checksum') || undefined;
      const result = await mediaService.uploadChunk(
        actor.id,
        recordingId,
        chunkIndex,
        chunkBuffer,
        clientChecksumHeader
      );
      res.status(200).json({ data: result });
    } catch (err) {
      next(err);
    }
  }

  public async stopSession(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = this.getActor(req);
      const recordingId = this.parseUuid(req.params.id, 'recording');
      const parsed = stopRecordingSessionSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid recording stop payload', {
          issues: parsed.error.flatten(),
        });
      }
      const result = await mediaService.stopRecordingSession(actor.id, recordingId, parsed.data);
      res.status(200).json({ data: result });
    } catch (err) {
      next(err);
    }
  }

  public async listRecordings(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = this.getActor(req);
      const data = await mediaService.listRecordings(actor.id, actor.roles);
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }

  public async getAttemptRecording(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = this.getActor(req);
      const attemptId = this.parseUuid(req.params.attemptId, 'attempt');
      const data = await mediaService.getRecordingByAttemptId(
        actor.id,
        actor.roles,
        attemptId,
        req.ip,
        req.header('User-Agent')
      );
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }

  public async getRecordingDetail(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = this.getActor(req);
      const recordingId = this.parseUuid(req.params.id, 'recording');
      const data = await mediaService.getRecordingDetail(
        actor.id,
        actor.roles,
        recordingId,
        req.ip,
        req.header('User-Agent')
      );
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }

  public async createPlaybackSession(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const actor = this.getActor(req);
      const recordingId = this.parseUuid(req.params.id, 'recording');
      const data = await mediaService.createPlaybackSession(
        actor.id,
        actor.roles,
        recordingId,
        req.ip,
        req.header('User-Agent')
      );
      res.status(201).json({ data });
    } catch (err) {
      next(err);
    }
  }

  public async streamRecording(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const recordingId = this.parseUuid(req.params.id, 'recording');

      // Deny any Student or Instructor Bearer request outright even before checking playback token
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        const bearerToken = authHeader.substring(7).trim();
        if (bearerToken) {
          const payload = authService.verifyAccessToken(bearerToken);
          const roles = payload.roles || [];
          const isAdminOrOfficer =
            roles.includes(Role.ADMINISTRATOR) || roles.includes(Role.INTEGRITY_OFFICER);
          if (!isAdminOrOfficer) {
            await mediaService
              .logPlaybackAudit({
                recordingId,
                userId: payload.sub,
                action: 'STREAM_INITIALIZED',
                result: 'DENIED',
                ipAddress: req.ip,
                userAgent: req.header('User-Agent'),
                details: {
                  reason:
                    'Students and instructors are prohibited from streaming examination video',
                },
              })
              .catch(auditErr => {
                // eslint-disable-next-line no-console
                console.error('Failed to persist denied stream playback audit:', auditErr);
              });
            throw new AppError(
              403,
              'RECORDING_ACCESS_PROHIBITED',
              'Students and instructors are strictly prohibited from streaming examination recordings'
            );
          }
        }
      }

      const token =
        typeof req.query.token === 'string'
          ? req.query.token
          : req.header('X-Playback-Token') || '';

      if (!token) {
        throw new AppError(401, 'PLAYBACK_TOKEN_REQUIRED', 'Ephemeral playback token is required');
      }

      const { filePath, fileSize, mimeType } = await mediaService.resolveStreamFile(
        recordingId,
        token
      );

      const range = req.headers.range;
      if (range) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;

        if (
          Number.isNaN(start) ||
          Number.isNaN(end) ||
          start >= fileSize ||
          end >= fileSize ||
          start > end
        ) {
          res.status(416).set('Content-Range', `bytes */${fileSize}`).end();
          return;
        }

        const chunkSize = end - start + 1;
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': chunkSize,
          'Content-Type': mimeType,
          'Cache-Control': 'no-store',
        });
        pipeFileStream(filePath, res, { start, end });
      } else {
        res.writeHead(200, {
          'Content-Length': fileSize,
          'Content-Type': mimeType,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
        });
        pipeFileStream(filePath, res);
      }
    } catch (err) {
      next(err);
    }
  }

  public async downloadRecording(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = this.getActor(req);
      const recordingId = this.parseUuid(req.params.id, 'recording');
      const { filePath, fileSize, mimeType, fileName } =
        await mediaService.resolveAuthorizedDownload(
          actor.id,
          actor.roles,
          recordingId,
          req.ip,
          req.header('User-Agent')
        );

      res.writeHead(200, {
        'Content-Type': mimeType,
        'Content-Length': fileSize,
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Cache-Control': 'no-store',
      });
      pipeFileStream(filePath, res);
    } catch (err) {
      next(err);
    }
  }

  public async toggleLegalHold(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = this.getActor(req);
      const recordingId = this.parseUuid(req.params.id, 'recording');
      const parsed = toggleLegalHoldSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid legal hold payload', {
          issues: parsed.error.flatten(),
        });
      }
      const data = await mediaService.toggleLegalHold(
        actor.id,
        actor.roles,
        recordingId,
        parsed.data,
        req.ip,
        req.header('User-Agent')
      );
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }

  public async quarantineRecording(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = this.getActor(req);
      const recordingId = this.parseUuid(req.params.id, 'recording');
      const parsed = quarantineRecordingSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid quarantine payload', {
          issues: parsed.error.flatten(),
        });
      }
      const data = await mediaService.quarantineRecording(
        actor.id,
        actor.roles,
        recordingId,
        parsed.data,
        req.ip,
        req.header('User-Agent')
      );
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }

  public async grantAccess(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = this.getActor(req);
      const recordingId = this.parseUuid(req.params.id, 'recording');
      const parsed = grantRecordingAccessSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid access grant payload', {
          issues: parsed.error.flatten(),
        });
      }
      const data = await mediaService.grantRecordingAccess(
        actor.id,
        actor.roles,
        recordingId,
        parsed.data,
        req.ip
      );
      res.status(201).json({ data });
    } catch (err) {
      next(err);
    }
  }

  public async revokeAccess(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = this.getActor(req);
      const recordingId = this.parseUuid(req.params.id, 'recording');
      const grantId = this.parseUuid(req.params.grantId, 'grant');
      const parsed = revokeRecordingAccessSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid access revocation payload', {
          issues: parsed.error.flatten(),
        });
      }
      await mediaService.revokeRecordingAccess(
        actor.id,
        actor.roles,
        recordingId,
        grantId,
        parsed.data,
        req.ip,
        req.header('User-Agent')
      );
      res.status(200).json({ data: { status: 'REVOKED', grant_id: grantId } });
    } catch (err) {
      next(err);
    }
  }

  public async purgeRecording(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = this.getActor(req);
      const recordingId = this.parseUuid(req.params.id, 'recording');
      const parsedBody = purgeRecordingBodySchema.safeParse(req.body ?? {});
      if (!parsedBody.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid recording purge payload', {
          issues: parsedBody.error.flatten(),
        });
      }
      const data = await mediaService.purgeRecordingByRetention(
        actor.id,
        actor.roles,
        recordingId,
        parsedBody.data.reason,
        req.ip
      );
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }
}

export const mediaController = new MediaController();
