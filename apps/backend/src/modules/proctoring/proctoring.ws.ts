import crypto from 'node:crypto';
import type http from 'node:http';
import { EventEmitter } from 'node:events';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { WebSocketServer, type WebSocket } from 'ws';
import { Redis } from 'ioredis';
import { z } from 'zod';
import {
  ExamAttemptStatus,
  Role,
  wsProctoringEventSchema,
  wsSignalingMessageSchema,
  type WsProctoringEvent,
} from '@safe-exam/shared';
import { pool } from '../../config/database.js';
import { env } from '../../config/env.js';
import { getRedisClient } from '../../config/redis.js';
import { authenticate, requireRole } from '../../middleware/auth.middleware.js';
import { AppError } from '../../middleware/errorHandler.js';

const WS_TICKET_TTL_SECONDS = 60;
const WS_PATH = '/api/v1/ws/proctoring';
const WS_MAX_PAYLOAD_BYTES = 65_536;
const CHANNEL_PREFIX = 'safeexam:proctoring:';

const wsTicketBodySchema = z.object({
  exam_id: z.string().uuid('Invalid exam identifier format'),
});

const studentWsTicketBodySchema = z.object({
  attempt_id: z.string().uuid('Invalid attempt identifier format'),
});

const CONSUME_TICKET_LUA = `
local val = redis.call('GET', KEYS[1])
if val then
  redis.call('DEL', KEYS[1])
end
return val
`;

const SUPERVISOR_TO_STUDENT_TYPES = new Set([
  'SUPERVISOR_JOIN_REQUEST',
  'WEBRTC_ANSWER',
  'WEBRTC_ICE',
]);

const STUDENT_TO_SUPERVISOR_TYPES = new Set([
  'WEBRTC_OFFER',
  'WEBRTC_ICE',
  'SCREEN_SHARE_STARTED',
  'SCREEN_SHARE_STOPPED',
]);

interface StoredTicket {
  user_id: string;
  role: 'SUPERVISOR' | 'STUDENT';
  exam_id: string;
  attempt_id?: string;
  expires_at: number;
}

interface RelayEnvelope {
  target_role: 'SUPERVISOR' | 'STUDENT';
  target_attempt_id?: string;
  data: string;
}

interface ExamRoom {
  supervisors: Set<WebSocket>;
  students: Map<string, Set<WebSocket>>;
}

const localBus = new EventEmitter();
localBus.setMaxListeners(100);

const fallbackTickets = new Map<string, StoredTicket>();
let publisherClient: Redis | null = null;
let subscriberClient: Redis | null = null;
let activeWss: WebSocketServer | null = null;
let activeUpgradeListener:
  ((req: http.IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => void) | null =
  null;
let activeServer: http.Server | null = null;
const examRooms = new Map<string, ExamRoom>();

function hashTicket(ticket: string): string {
  return crypto.createHash('sha256').update(ticket).digest('hex');
}

function getOrCreateRoom(examId: string): ExamRoom {
  let room = examRooms.get(examId);
  if (!room) {
    room = { supervisors: new Set(), students: new Map() };
    examRooms.set(examId, room);
  }
  return room;
}

function cleanupRoomIfEmpty(examId: string): void {
  const room = examRooms.get(examId);
  if (!room) return;
  if (room.supervisors.size === 0 && room.students.size === 0) {
    examRooms.delete(examId);
  }
}

async function storeTicket(payload: StoredTicket): Promise<string> {
  const ticket = crypto.randomBytes(32).toString('base64url');
  const ticketHash = hashTicket(ticket);

  try {
    const client = await getRedisClient();
    await client.set(
      `ws:ticket:${ticketHash}`,
      JSON.stringify(payload),
      'EX',
      WS_TICKET_TTL_SECONDS
    );
  } catch {
    fallbackTickets.set(ticketHash, payload);
  }

  return ticket;
}

export async function issueWsTicket(
  actorId: string,
  roles: Role[],
  examId: string
): Promise<{ ticket: string; expires_in_seconds: number }> {
  const examRes = await pool.query<{ id: string; instructor_id: string }>(
    `SELECT id, instructor_id FROM exams WHERE id = $1;`,
    [examId]
  );
  if (examRes.rows.length === 0) {
    throw new AppError(404, 'EXAM_NOT_FOUND', 'Examination not found.');
  }

  const isAdmin = roles.includes(Role.ADMINISTRATOR);
  if (!isAdmin && examRes.rows[0].instructor_id !== actorId) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have access to monitor this examination.');
  }

  const ticket = await storeTicket({
    user_id: actorId,
    role: 'SUPERVISOR',
    exam_id: examId,
    expires_at: Date.now() + WS_TICKET_TTL_SECONDS * 1000,
  });

  return { ticket, expires_in_seconds: WS_TICKET_TTL_SECONDS };
}

export async function issueStudentWsTicket(
  studentId: string,
  attemptId: string
): Promise<{ ticket: string; expires_in_seconds: number }> {
  const attRes = await pool.query<{
    id: string;
    exam_id: string;
    student_id: string;
    status: ExamAttemptStatus;
  }>(`SELECT id, exam_id, student_id, status FROM exam_attempts WHERE id = $1;`, [attemptId]);

  if (attRes.rows.length === 0) {
    throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Examination attempt not found.');
  }

  const attempt = attRes.rows[0];
  if (attempt.student_id !== studentId) {
    throw new AppError(403, 'FORBIDDEN', 'Access denied to this examination attempt.');
  }

  if (
    attempt.status !== ExamAttemptStatus.IN_PROGRESS &&
    attempt.status !== ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT &&
    attempt.status !== ExamAttemptStatus.LOCKED_PROCTOR_REVIEW
  ) {
    throw new AppError(
      409,
      'ATTEMPT_CONCLUDED',
      `Cannot open proctoring signaling for attempt with status ${attempt.status}.`
    );
  }

  const ticket = await storeTicket({
    user_id: studentId,
    role: 'STUDENT',
    exam_id: attempt.exam_id,
    attempt_id: attempt.id,
    expires_at: Date.now() + WS_TICKET_TTL_SECONDS * 1000,
  });

  return { ticket, expires_in_seconds: WS_TICKET_TTL_SECONDS };
}

async function consumeWsTicket(rawTicket: string): Promise<StoredTicket | null> {
  if (!rawTicket || rawTicket.length < 16) {
    return null;
  }

  const ticketHash = hashTicket(rawTicket);
  try {
    const client = await getRedisClient();
    const raw = (await client.eval(CONSUME_TICKET_LUA, 1, `ws:ticket:${ticketHash}`)) as
      string | null;
    if (raw) {
      const parsed = JSON.parse(raw) as StoredTicket;
      return Date.now() <= parsed.expires_at ? parsed : null;
    }
  } catch {
    // Fall through to in-memory ticket map for degraded/unit-test environments.
  }

  const fallback = fallbackTickets.get(ticketHash) ?? null;
  fallbackTickets.delete(ticketHash);
  if (!fallback || Date.now() > fallback.expires_at) {
    return null;
  }
  return fallback;
}

function deliverEnvelopeLocal(examId: string, envelope: RelayEnvelope): void {
  const room = examRooms.get(examId);
  if (!room) {
    return;
  }

  if (envelope.target_role === 'SUPERVISOR') {
    for (const socket of room.supervisors) {
      if (socket.readyState === 1) {
        socket.send(envelope.data);
      }
    }
    return;
  }

  if (envelope.target_attempt_id) {
    const targets = room.students.get(envelope.target_attempt_id);
    if (!targets) return;
    for (const socket of targets) {
      if (socket.readyState === 1) {
        socket.send(envelope.data);
      }
    }
  }
}

async function publishEnvelope(examId: string, envelope: RelayEnvelope): Promise<void> {
  deliverEnvelopeLocal(examId, envelope);
  localBus.emit(examId, envelope);

  if (process.env.NODE_ENV === 'test' || env.NODE_ENV === 'test') {
    return;
  }

  try {
    if (!publisherClient) {
      const url = env.REDIS_URL || `redis://${env.REDIS_HOST}:${env.REDIS_PORT}`;
      publisherClient = new Redis(url, {
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        lazyConnect: true,
      });
      publisherClient.on('error', () => {
        // Non-fatal: local fanout remains active.
      });
      await publisherClient.connect();
    }
    if (publisherClient.status === 'ready') {
      await publisherClient.publish(`${CHANNEL_PREFIX}${examId}`, JSON.stringify(envelope));
    }
  } catch {
    // Fire-and-forget: never disrupt exam or telemetry ingestion.
  }
}

export async function publishProctoringEvent(
  examId: string,
  event: WsProctoringEvent
): Promise<void> {
  const parsed = wsProctoringEventSchema.safeParse(event);
  if (!parsed.success) {
    return;
  }
  await publishEnvelope(examId, {
    target_role: 'SUPERVISOR',
    data: JSON.stringify(parsed.data),
  });
}

function handleClientSignaling(claims: StoredTicket, rawData: string): void {
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawData);
  } catch {
    return;
  }

  const parsed = wsSignalingMessageSchema.safeParse(decoded);
  if (!parsed.success) {
    return;
  }

  const msg = parsed.data;
  const nowIso = new Date().toISOString();

  if (claims.role === 'SUPERVISOR') {
    if (!SUPERVISOR_TO_STUDENT_TYPES.has(msg.type) || !msg.attempt_id) {
      return;
    }
    const relayEvent: WsProctoringEvent = {
      type: msg.type,
      exam_id: claims.exam_id,
      attempt_id: msg.attempt_id,
      timestamp: nowIso,
      payload: msg.payload,
    };
    void publishEnvelope(claims.exam_id, {
      target_role: 'STUDENT',
      target_attempt_id: msg.attempt_id,
      data: JSON.stringify(relayEvent),
    });
    return;
  }

  // Student messages are strictly bound to their ticket's attempt_id (ignore spoofed client value).
  if (!claims.attempt_id || !STUDENT_TO_SUPERVISOR_TYPES.has(msg.type)) {
    return;
  }
  const relayEvent: WsProctoringEvent = {
    type: msg.type,
    exam_id: claims.exam_id,
    attempt_id: claims.attempt_id,
    timestamp: nowIso,
    payload: msg.payload,
  };
  void publishEnvelope(claims.exam_id, {
    target_role: 'SUPERVISOR',
    data: JSON.stringify(relayEvent),
  });
}

export function attachProctoringWebSocketServer(server: http.Server): WebSocketServer {
  if (activeWss) {
    return activeWss;
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD_BYTES });
  activeWss = wss;
  activeServer = server;

  if (process.env.NODE_ENV !== 'test' && env.NODE_ENV !== 'test') {
    const url = env.REDIS_URL || `redis://${env.REDIS_HOST}:${env.REDIS_PORT}`;
    subscriberClient = new Redis(url, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      lazyConnect: true,
    });
    subscriberClient.on('error', () => {
      // Non-fatal: fallback uses in-process fanout.
    });
    subscriberClient.on('pmessage', (_pattern, channel, message) => {
      if (!channel.startsWith(CHANNEL_PREFIX)) {
        return;
      }
      const examId = channel.slice(CHANNEL_PREFIX.length);
      try {
        const envelope = JSON.parse(message) as Partial<RelayEnvelope>;
        if (envelope.target_role && typeof envelope.data === 'string') {
          deliverEnvelopeLocal(examId, envelope as RelayEnvelope);
        }
      } catch {
        // Ignore malformed pub/sub frames.
      }
    });
    void subscriberClient
      .connect()
      .then(() => subscriberClient?.psubscribe(`${CHANNEL_PREFIX}*`))
      .catch(() => {
        // Keep server healthy without Redis Pub/Sub.
      });
  }

  activeUpgradeListener = (req, socket, head) => {
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    if (parsedUrl.pathname !== WS_PATH) {
      return;
    }

    const ticket = parsedUrl.searchParams.get('ticket') || '';
    void consumeWsTicket(ticket)
      .then(claims => {
        if (!claims) {
          socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }

        wss.handleUpgrade(req, socket, head, ws => {
          const room = getOrCreateRoom(claims.exam_id);

          if (claims.role === 'SUPERVISOR') {
            room.supervisors.add(ws);
          } else if (claims.attempt_id) {
            let studentSet = room.students.get(claims.attempt_id);
            if (!studentSet) {
              studentSet = new Set();
              room.students.set(claims.attempt_id, studentSet);
            }
            studentSet.add(ws);
          }

          const connectedEvent: WsProctoringEvent = {
            type: 'PROCTOR_CONNECTED',
            exam_id: claims.exam_id,
            attempt_id: claims.attempt_id,
            timestamp: new Date().toISOString(),
            payload: { status: 'connected', role: claims.role },
          };
          ws.send(JSON.stringify(connectedEvent));

          ws.on('message', data => {
            const text = Array.isArray(data)
              ? Buffer.concat(data).toString('utf8')
              : Buffer.isBuffer(data)
                ? data.toString('utf8')
                : String(data);
            handleClientSignaling(claims, text);
          });

          const cleanup = () => {
            const current = examRooms.get(claims.exam_id);
            if (!current) return;
            if (claims.role === 'SUPERVISOR') {
              current.supervisors.delete(ws);
            } else if (claims.attempt_id) {
              const studentSet = current.students.get(claims.attempt_id);
              if (studentSet) {
                studentSet.delete(ws);
                if (studentSet.size === 0) {
                  current.students.delete(claims.attempt_id);
                }
              }
            }
            cleanupRoomIfEmpty(claims.exam_id);
          };

          ws.on('close', cleanup);
          ws.on('error', cleanup);
        });
      })
      .catch(() => {
        socket.write('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n');
        socket.destroy();
      });
  };

  server.on('upgrade', activeUpgradeListener);
  return wss;
}

export async function closeProctoringWebSocketServer(): Promise<void> {
  if (activeServer && activeUpgradeListener) {
    activeServer.off('upgrade', activeUpgradeListener);
    activeUpgradeListener = null;
    activeServer = null;
  }

  for (const room of examRooms.values()) {
    for (const ws of room.supervisors) {
      try {
        ws.close(1001, 'Server shutting down');
      } catch {
        ws.terminate();
      }
    }
    for (const studentSet of room.students.values()) {
      for (const ws of studentSet) {
        try {
          ws.close(1001, 'Server shutting down');
        } catch {
          ws.terminate();
        }
      }
    }
  }
  examRooms.clear();
  fallbackTickets.clear();

  if (activeWss) {
    await new Promise<void>(resolve => activeWss?.close(() => resolve()));
    activeWss = null;
  }

  if (publisherClient) {
    await publisherClient.quit().catch(() => publisherClient?.disconnect());
    publisherClient = null;
  }

  if (subscriberClient) {
    await subscriberClient.quit().catch(() => subscriberClient?.disconnect());
    subscriberClient = null;
  }
}

export const proctoringRouter = Router();

proctoringRouter.post(
  '/ws-ticket',
  authenticate,
  requireRole(Role.INSTRUCTOR, Role.ADMINISTRATOR),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.user?.sub) {
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication credentials missing.');
      }
      const parsed = wsTicketBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid proctoring ticket payload.', {
          issues: parsed.error.flatten(),
        });
      }
      const data = await issueWsTicket(req.user.sub, req.user.roles || [], parsed.data.exam_id);
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  }
);

proctoringRouter.post(
  '/student-ws-ticket',
  authenticate,
  requireRole(Role.STUDENT),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.user?.sub) {
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication credentials missing.');
      }
      const parsed = studentWsTicketBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid student signaling ticket payload.', {
          issues: parsed.error.flatten(),
        });
      }
      const data = await issueStudentWsTicket(req.user.sub, parsed.data.attempt_id);
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  }
);
