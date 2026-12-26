import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, afterAll } from 'vitest';
import request from 'supertest';
import WebSocket from 'ws';
import { Role, TelemetryEventType } from '@safe-exam/shared';
import { createApp } from '../src/app.js';
import { pool, migrationPool } from '../src/config/database.js';
import { authService } from '../src/modules/auth/auth.service.js';
import {
  attachProctoringWebSocketServer,
  closeProctoringWebSocketServer,
} from '../src/modules/proctoring/proctoring.ws.js';

describe('Phase 4B-1 Testing-Only Local Detection, Extended Telemetry & WebRTC Signaling', () => {
  const app = createApp();
  const createdUserIds: string[] = [];
  const createdExamIds: string[] = [];
  const originalFlag = process.env.ALLOW_LOCAL_TESTING_DETECTION;

  afterAll(async () => {
    if (originalFlag === undefined) {
      delete process.env.ALLOW_LOCAL_TESTING_DETECTION;
    } else {
      process.env.ALLOW_LOCAL_TESTING_DETECTION = originalFlag;
    }
    await closeProctoringWebSocketServer();

    for (const examId of createdExamIds) {
      await migrationPool.query(
        `DELETE FROM attempt_events WHERE attempt_id IN (SELECT id FROM exam_attempts WHERE exam_id = $1);`,
        [examId]
      );
      await migrationPool.query(`DELETE FROM exam_attempts WHERE exam_id = $1;`, [examId]);
      await migrationPool.query(`DELETE FROM exam_assignments WHERE exam_id = $1;`, [examId]);
      await migrationPool.query(`DELETE FROM exams WHERE id = $1;`, [examId]);
    }
    for (const userId of createdUserIds) {
      await migrationPool.query(
        `DELETE FROM attempt_events WHERE attempt_id IN (SELECT id FROM exam_attempts WHERE exam_id IN (SELECT id FROM exams WHERE instructor_id = $1));`,
        [userId]
      );
      await migrationPool.query(
        `DELETE FROM exam_attempts WHERE exam_id IN (SELECT id FROM exams WHERE instructor_id = $1);`,
        [userId]
      );
      await migrationPool.query(
        `DELETE FROM exam_assignments WHERE exam_id IN (SELECT id FROM exams WHERE instructor_id = $1);`,
        [userId]
      );
      await migrationPool.query(`DELETE FROM exams WHERE instructor_id = $1;`, [userId]);
      await migrationPool.query('ALTER TABLE audit_logs DISABLE TRIGGER ALL;');
      try {
        await migrationPool.query(`DELETE FROM audit_logs WHERE actor_id = $1 OR target_id = $2;`, [
          userId,
          userId,
        ]);
      } finally {
        await migrationPool.query('ALTER TABLE audit_logs ENABLE TRIGGER ALL;');
      }
      await migrationPool.query(`DELETE FROM user_roles WHERE user_id = $1;`, [userId]);
      await migrationPool.query(`DELETE FROM users WHERE id = $1;`, [userId]);
    }
  });

  async function createUser(prefix: string, role: Role) {
    const suffix = crypto.randomUUID().slice(0, 8);
    const email = `${prefix}-${suffix}@test.local`;
    const res = await migrationPool.query<{ id: string; token_version: string }>(
      `INSERT INTO users (email, password_hash, first_name, last_name, is_active)
       VALUES ($1, 'dummy-hash', $2, 'Phase4', TRUE)
       RETURNING id, token_version;`,
      [email, prefix]
    );
    const id = res.rows[0].id;
    createdUserIds.push(id);
    if (role === Role.STUDENT) {
      await migrationPool.query(`SELECT assign_student_role($1);`, [id]);
    } else {
      await migrationPool.query(`SELECT assign_privileged_role($1, $2);`, [id, role]);
    }
    const token = authService.generateAccessToken({
      id,
      email,
      roles: [role],
      token_version: parseInt(res.rows[0].token_version, 10),
    });
    return { id, email, token };
  }

  it('ALLOW_LOCAL_TESTING_DETECTION=true keeps privacy_gate_approved=false and recording 403 blocked', async () => {
    const student = await createUser('p4-stud-lock', Role.STUDENT);
    process.env.ALLOW_LOCAL_TESTING_DETECTION = 'true';

    const statusRes = await request(app)
      .get('/api/v1/recordings/policy-status')
      .set('Authorization', `Bearer ${student.token}`);

    expect(statusRes.status).toBe(200);
    expect(statusRes.body.data.privacy_gate_approved).toBe(false);
    expect(statusRes.body.data.local_testing_detection_enabled).toBe(true);

    const recRes = await request(app)
      .post('/api/v1/recordings/sessions')
      .set('Authorization', `Bearer ${student.token}`)
      .send({
        attempt_id: crypto.randomUUID(),
        student_acknowledged_notice: true,
        has_video: true,
        has_audio: false,
      });

    expect(recRes.status).toBe(403);
    expect(recRes.body.error.code).toBe('RECORDING_PRIVACY_GATE_LOCKED');
  });

  it('validates meeting_url https-only, stores new exam columns, accepts 4 new telemetry events, and relays WebRTC P2P signaling without spoofing', async () => {
    const instructor = await createUser('p4-inst', Role.INSTRUCTOR);
    const otherInstructor = await createUser('p4-inst2', Role.INSTRUCTOR);
    const student = await createUser('p4-stud', Role.STUDENT);
    const otherStudent = await createUser('p4-stud2', Role.STUDENT);

    const start = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const end = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();

    for (const badUrl of ['javascript:alert(1)', 'http://meet.example.com/room']) {
      const badRes = await request(app)
        .post('/api/v1/exams')
        .set('Authorization', `Bearer ${instructor.token}`)
        .send({
          title: 'Invalid Meeting URL Exam',
          duration_minutes: 60,
          start_window: start,
          end_window: end,
          meeting_url: badUrl,
        });
      expect(badRes.status).toBe(400);
    }

    const meetingUrl = 'https://meet.google.com/abc-defg-hij';
    const examRes = await request(app)
      .post('/api/v1/exams')
      .set('Authorization', `Bearer ${instructor.token}`)
      .send({
        title: 'Phase 4 Live Proctoring Exam',
        duration_minutes: 60,
        start_window: start,
        end_window: end,
        require_recording: false,
        require_face_detection: true,
        require_fullscreen: true,
        meeting_url: meetingUrl,
        away_warning_seconds: 15,
        enable_local_detection_test: true,
        require_screen_share: true,
      });

    expect(examRes.status).toBe(201);
    const examId = examRes.body.id as string;
    createdExamIds.push(examId);
    expect(examRes.body.meeting_url).toBe(meetingUrl);
    expect(examRes.body.away_warning_seconds).toBe(15);
    expect(examRes.body.enable_local_detection_test).toBe(true);
    expect(examRes.body.require_screen_share).toBe(true);

    await migrationPool.query(
      `INSERT INTO exam_assignments (exam_id, student_id) VALUES ($1, $2);`,
      [examId, student.id]
    );
    await migrationPool.query(`UPDATE exams SET is_published = TRUE WHERE id = $1;`, [examId]);

    const instrRes = await request(app)
      .get(`/api/v1/student/exams/${examId}`)
      .set('Authorization', `Bearer ${student.token}`);
    expect(instrRes.status).toBe(200);
    expect(instrRes.body.data.meeting_url).toBe(meetingUrl);
    expect(instrRes.body.data.away_warning_seconds).toBe(15);
    expect(instrRes.body.data.enable_local_detection_test).toBe(true);
    expect(instrRes.body.data.require_screen_share).toBe(true);

    const attemptRes = await pool.query<{ id: string }>(
      `INSERT INTO exam_attempts (
         exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent
       )
       VALUES ($1, $2, 1, 'IN_PROGRESS', NOW() - INTERVAL '1 minute', NOW() + INTERVAL '59 minutes', '127.0.0.1'::inet, 'vitest')
       RETURNING id;`,
      [examId, student.id]
    );
    const attemptId = attemptRes.rows[0].id;

    // Cross-user ticket authorization checks
    const crossStudentTicket = await request(app)
      .post('/api/v1/proctoring/student-ws-ticket')
      .set('Authorization', `Bearer ${otherStudent.token}`)
      .send({ attempt_id: attemptId });
    expect(crossStudentTicket.status).toBe(403);

    const crossInstTicket = await request(app)
      .post('/api/v1/proctoring/ws-ticket')
      .set('Authorization', `Bearer ${otherInstructor.token}`)
      .send({ exam_id: examId });
    expect(crossInstTicket.status).toBe(403);

    // Attach WS signaling server and verify relay + anti-spoofing + live telemetry alerts
    const server = http.createServer(app);
    attachProctoringWebSocketServer(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;

    const supTicketRes = await request(app)
      .post('/api/v1/proctoring/ws-ticket')
      .set('Authorization', `Bearer ${instructor.token}`)
      .send({ exam_id: examId });
    expect(supTicketRes.status).toBe(200);

    const stuTicketRes = await request(app)
      .post('/api/v1/proctoring/student-ws-ticket')
      .set('Authorization', `Bearer ${student.token}`)
      .send({ attempt_id: attemptId });
    expect(stuTicketRes.status).toBe(200);

    const supEvents: Array<{
      type: string;
      attempt_id?: string;
      payload?: Record<string, unknown>;
    }> = [];
    const stuEvents: Array<{
      type: string;
      attempt_id?: string;
      payload?: Record<string, unknown>;
    }> = [];

    const supWs = new WebSocket(
      `ws://127.0.0.1:${port}/api/v1/ws/proctoring?ticket=${encodeURIComponent(supTicketRes.body.ticket)}`
    );
    const stuWs = new WebSocket(
      `ws://127.0.0.1:${port}/api/v1/ws/proctoring?ticket=${encodeURIComponent(stuTicketRes.body.ticket)}`
    );

    const waitFor = (
      ws: WebSocket,
      bucket: Array<{ type: string; attempt_id?: string; payload?: Record<string, unknown> }>,
      predicate: () => boolean
    ) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('WS wait timed out')), 5000);
        const onMsg = (raw: WebSocket.RawData) => {
          bucket.push(JSON.parse(raw.toString()));
          if (predicate()) {
            clearTimeout(timer);
            ws.off('message', onMsg);
            resolve();
          }
        };
        ws.on('message', onMsg);
      });

    try {
      const supReady = waitFor(supWs, supEvents, () =>
        supEvents.some(e => e.type === 'PROCTOR_CONNECTED')
      );
      const stuReady = waitFor(stuWs, stuEvents, () =>
        stuEvents.some(e => e.type === 'PROCTOR_CONNECTED')
      );
      await Promise.all([supReady, stuReady]);

      // Supervisor requests screen share
      const stuGotJoin = waitFor(stuWs, stuEvents, () =>
        stuEvents.some(e => e.type === 'SUPERVISOR_JOIN_REQUEST')
      );
      supWs.send(
        JSON.stringify({
          type: 'SUPERVISOR_JOIN_REQUEST',
          attempt_id: attemptId,
          payload: { reason: 'live check' },
        })
      );
      await stuGotJoin;

      // Student sends offer with SPOOFED attempt_id — server MUST overwrite with real attemptId
      const spoofedId = crypto.randomUUID();
      const supGotOffer = waitFor(supWs, supEvents, () =>
        supEvents.some(e => e.type === 'WEBRTC_OFFER')
      );
      stuWs.send(
        JSON.stringify({
          type: 'WEBRTC_OFFER',
          attempt_id: spoofedId,
          payload: { sdp: 'v=0\r\nmock-offer', sdp_type: 'offer' },
        })
      );
      await supGotOffer;
      const offer = supEvents.find(e => e.type === 'WEBRTC_OFFER');
      expect(offer?.attempt_id).toBe(attemptId);
      expect(offer?.attempt_id).not.toBe(spoofedId);

      // Supervisor sends answer + ICE back
      const stuGotAnswerAndIce = waitFor(
        stuWs,
        stuEvents,
        () =>
          stuEvents.some(e => e.type === 'WEBRTC_ANSWER') &&
          stuEvents.some(e => e.type === 'WEBRTC_ICE')
      );
      supWs.send(
        JSON.stringify({
          type: 'WEBRTC_ANSWER',
          attempt_id: attemptId,
          payload: { sdp: 'v=0\r\nmock-answer', sdp_type: 'answer' },
        })
      );
      supWs.send(
        JSON.stringify({
          type: 'WEBRTC_ICE',
          attempt_id: attemptId,
          payload: { candidate: 'candidate:1 1 udp 2122260223 127.0.0.1 50000 typ host' },
        })
      );
      await stuGotAnswerAndIce;

      // Ingest all 4 new telemetry events and confirm persistence + live broadcast
      const supGotAll4 = waitFor(
        supWs,
        supEvents,
        () =>
          supEvents.some(e => e.type === 'AWAY_TIMEOUT_WARNING') &&
          supEvents.some(e => e.type === 'MULTI_MONITOR_DETECTED') &&
          supEvents.some(e => e.type === 'SCREEN_SHARE_STARTED') &&
          supEvents.some(e => e.type === 'SCREEN_SHARE_STOPPED')
      );
      const telemetryRes = await request(app)
        .post(`/api/v1/attempts/${attemptId}/events`)
        .set('Authorization', `Bearer ${student.token}`)
        .send({
          events: [
            {
              client_event_id: crypto.randomUUID(),
              seq_num: 1,
              event_type: TelemetryEventType.AWAY_TIMEOUT_WARNING,
              metadata: { away_interval_ms: 15000, event_source: 'visibilitychange' },
            },
            {
              client_event_id: crypto.randomUUID(),
              seq_num: 2,
              event_type: TelemetryEventType.MULTI_MONITOR_DETECTED,
              metadata: { event_source: 'screen_detection' },
            },
            {
              client_event_id: crypto.randomUUID(),
              seq_num: 3,
              event_type: TelemetryEventType.SCREEN_SHARE_STARTED,
              metadata: { event_source: 'display_capture' },
            },
            {
              client_event_id: crypto.randomUUID(),
              seq_num: 4,
              event_type: TelemetryEventType.SCREEN_SHARE_STOPPED,
              metadata: { event_source: 'display_capture' },
            },
          ],
        });
      expect(telemetryRes.status).toBe(202);
      expect(telemetryRes.body.data.accepted).toBe(4);
      await supGotAll4;

      supWs.close();
      stuWs.close();
    } finally {
      await closeProctoringWebSocketServer();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
