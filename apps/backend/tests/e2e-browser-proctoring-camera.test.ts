import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium, Browser } from 'playwright';
import { createServer as createViteServer, ViteDevServer } from 'vite';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import path from 'path';
import argon2 from 'argon2';
import { createApp } from '../src/app.js';
import { migrationPool, closeDatabasePool } from '../src/config/database.js';
import { closeRedis } from '../src/config/redis.js';
import { mediaService } from '../src/modules/media/media.service.js';
import { QuestionType, Role } from '@safe-exam/shared';

describe('Phase 6.1 — Real Chromium Synthetic Camera & Local MediaPipe WASM E2E Verification', () => {
  const testPrefix = 'p61_cam_e2e_';
  const password = 'Password123!@#CamE2E';

  let instructorId: string;
  let studentId: string;
  let adminId: string;
  let examId: string;

  let backendServer: Server;
  let viteServer: ViteDevServer;
  let browser: Browser;
  let baseUrl: string;

  const cleanupData = async () => {
    try {
      await migrationPool.query('ALTER TABLE attempt_grade_history DISABLE TRIGGER ALL;');
      await migrationPool.query(
        `DELETE FROM attempt_grade_history WHERE attempt_id IN (
          SELECT id FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1)
        );`,
        [`${testPrefix}%`]
      );
      await migrationPool.query('ALTER TABLE attempt_grade_history ENABLE TRIGGER ALL;');

      await migrationPool.query('ALTER TABLE audit_logs DISABLE TRIGGER ALL;');
      await migrationPool.query(
        `DELETE FROM audit_logs WHERE actor_id IN (SELECT id FROM users WHERE email LIKE $1)
          OR target_id IN (SELECT id::text FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE $1))
          OR target_id IN (SELECT id::text FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1));`,
        [`${testPrefix}%`]
      );
      await migrationPool.query('ALTER TABLE audit_logs ENABLE TRIGGER ALL;');

      await migrationPool.query(
        `DELETE FROM technical_incidents WHERE attempt_id IN (
          SELECT id FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1)
        );`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM risk_assessment_factors WHERE assessment_id IN (
          SELECT ra.id FROM risk_assessments ra
          JOIN exam_attempts ea ON ea.id = ra.attempt_id
          WHERE ea.student_id IN (SELECT id FROM users WHERE email LIKE $1)
        );`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM risk_assessments WHERE attempt_id IN (
          SELECT id FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1)
        );`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM attempt_events WHERE attempt_id IN (
          SELECT id FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1)
        );`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM attempt_answers WHERE attempt_id IN (
          SELECT id FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1)
        );`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1);`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM exam_assignments WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1);`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM answer_options WHERE question_id IN (
          SELECT id FROM questions WHERE exam_id IN (
            SELECT id FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE $1)
          )
        );`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM questions WHERE exam_id IN (
          SELECT id FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE $1)
        );`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE $1);`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM user_roles WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1);`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1);`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(`DELETE FROM users WHERE email LIKE $1;`, [`${testPrefix}%`]);
    } catch {
      // Ignore partial teardown errors
    }
  };

  beforeAll(async () => {
    await cleanupData();
    const hash = await argon2.hash(password);

    const instRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, first_name, last_name, is_active, token_version)
       VALUES ($1, $2, 'Cam', 'Inst', TRUE, 1) RETURNING id;`,
      [`${testPrefix}inst@safeexam.edu`, hash]
    );
    instructorId = instRes.rows[0].id;
    await migrationPool.query('SELECT assign_privileged_role($1, $2);', [
      instructorId,
      Role.INSTRUCTOR,
    ]);

    const stuEmail = `${testPrefix}stu@safeexam.edu`;
    const stuRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, first_name, last_name, is_active, token_version)
       VALUES ($1, $2, 'Cam', 'Student', TRUE, 1) RETURNING id;`,
      [stuEmail, hash]
    );
    studentId = stuRes.rows[0].id;
    await migrationPool.query('SELECT assign_student_role($1);', [studentId]);

    const admEmail = `${testPrefix}adm@safeexam.edu`;
    const admRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, first_name, last_name, is_active, token_version)
       VALUES ($1, $2, 'Cam', 'Admin', TRUE, 1) RETURNING id;`,
      [admEmail, hash]
    );
    adminId = admRes.rows[0].id;
    await migrationPool.query('SELECT assign_privileged_role($1, $2);', [
      adminId,
      Role.ADMINISTRATOR,
    ]);

    const exRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO exams (
        instructor_id, title, description, duration_minutes, passing_score, max_attempts,
        start_window, end_window, is_published, require_recording, require_face_detection, require_fullscreen
      ) VALUES ($1, 'Phase 6.1 Camera Proctored Exam', 'Synthetic stream test', 45, 50, 1,
        NOW() - INTERVAL '5 minutes', NOW() + INTERVAL '2 hours', TRUE, TRUE, TRUE, FALSE)
      RETURNING id;`,
      [instructorId]
    );
    examId = exRes.rows[0].id;
    const qRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO questions (exam_id, question_order, question_text, question_type, points)
       VALUES ($1, 1, 'Verify camera state remains non-punitive.', $2, 10) RETURNING id;`,
      [examId, QuestionType.SINGLE_CHOICE]
    );
    await migrationPool.query(
      `INSERT INTO answer_options (question_id, option_order, option_text, is_correct)
       VALUES ($1, 1, 'Verified', TRUE), ($1, 2, 'Denied', FALSE);`,
      [qRes.rows[0].id]
    );
    await migrationPool.query(
      `INSERT INTO exam_assignments (exam_id, student_id) VALUES ($1, $2);`,
      [examId, studentId]
    );

    const app = createApp();
    await new Promise<void>((resolve, reject) => {
      backendServer = app.listen(0, '127.0.0.1', () => resolve());
      backendServer.on('error', reject);
    });
    const backendPort = (backendServer.address() as AddressInfo).port;

    const frontendRoot = path.resolve(__dirname, '../../frontend');
    viteServer = await createViteServer({
      root: frontendRoot,
      define: {
        'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/api/v1'),
      },
      server: {
        port: 5185,
        host: '127.0.0.1',
        proxy: {
          '/api': {
            target: `http://127.0.0.1:${backendPort}`,
            changeOrigin: true,
            configure: proxy => {
              proxy.on('proxyReq', proxyReq => {
                proxyReq.setHeader('origin', 'http://localhost:5173');
                proxyReq.setHeader('referer', 'http://localhost:5173/');
              });
            },
          },
        },
      },
    });
    await viteServer.listen();
    baseUrl = viteServer.resolvedUrls!.local[0].replace(/\/$/, '');

    browser = await chromium.launch({
      channel: 'chrome',
      headless: true,
      args: [
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
      ],
    });
  }, 45000);

  afterAll(async () => {
    // Always restore fail-closed DPO privacy gate lock after test execution
    process.env.ALLOW_PRIVACY_GATE_ACTIVATION = 'false';
    await mediaService
      .updateRetentionPolicy(
        adminId,
        [Role.ADMINISTRATOR],
        {
          privacy_gate_approved: false,
          system_retention_days: 90,
          min_retention_days: 30,
          max_retention_days: 180,
          audio_capture_permitted: true,
          lawful_basis_reference: null,
          dpia_reference: null,
          reason: 'Restore fail-closed lock after E2E test',
        },
        '127.0.0.1'
      )
      .catch(() => {});

    if (browser) await browser.close().catch(() => {});
    if (viteServer) await viteServer.close().catch(() => {});
    if (backendServer) {
      await new Promise<void>(resolve => backendServer.close(() => resolve())).catch(() => {});
    }
    await cleanupData();
    await closeRedis();
    await closeDatabasePool();
  });

  it('verifies fail-closed DPO lock first, then local Chromium fake-camera + MediaPipe WASM inference with zero video upload', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();

    const networkUrls: string[] = [];
    const uploadAttemptUrls: string[] = [];
    page.on('request', req => {
      const url = req.url();
      networkUrls.push(url);
      if (url.includes('/api/v1/recordings/sessions') || url.includes('/chunks')) {
        uploadAttemptUrls.push(url);
      }
    });

    // 1. Authenticate Student in UI and start attempt while DPO gate is LOCKED
    await page.goto(`${baseUrl}/login`);
    await page.waitForSelector('form[aria-label="Sign In Form"]');
    await page.fill('input[type="email"]', `${testPrefix}stu@safeexam.edu`);
    await page.fill('input[type="password"]', password);
    await page.click('button[type="submit"]');
    await page.waitForURL(url => !url.pathname.includes('/login'), { timeout: 10_000 });

    await page.goto(`${baseUrl}/student/exams/${examId}/instructions`);
    await page.waitForSelector('text=DISABLED_PENDING_DPO_APPROVAL', { timeout: 8000 });

    await page.waitForSelector('button:has-text("Start Examination Attempt")');
    await page.click('button:has-text("Start Examination Attempt")');
    await page.waitForSelector('text=Confirm Examination Start');
    await page.click('button:has-text("Yes, Begin Examination")');
    await page.waitForSelector('[data-testid="recording-status-pill"]', { timeout: 10_000 });

    // Confirm fail-closed UI text & ZERO MediaPipe WASM/TFLite loads while locked
    const lockedPillText = await page.textContent('[data-testid="recording-status-pill"]');
    expect(lockedPillText).toContain('Disabled (Pending DPO Approval)');
    expect(networkUrls.some(u => u.includes('/mediapipe/'))).toBe(false);
    expect(uploadAttemptUrls.length).toBe(0);

    // Watermark overlay must be visible during attempt
    await page.waitForSelector('[data-testid="attempt-watermark-overlay"]', { timeout: 5000 });

    // 2. Unlock DPO privacy gate directly in controlled test environment and reload attempt page
    process.env.ALLOW_PRIVACY_GATE_ACTIVATION = 'true';
    const unlockedPolicy = await mediaService.updateRetentionPolicy(
      adminId,
      [Role.ADMINISTRATOR],
      {
        privacy_gate_approved: true,
        system_retention_days: 30,
        min_retention_days: 14,
        max_retention_days: 90,
        audio_capture_permitted: false,
        lawful_basis_reference: 'DPO-2026-ART6-1E-TEST',
        dpia_reference: 'DPIA-2026-PHASE61-TEST',
        reason: 'Controlled Chromium camera E2E verification',
      },
      '127.0.0.1'
    );
    expect(unlockedPolicy.privacy_gate_approved).toBe(true);

    await page.reload();
    await page.waitForSelector('[data-testid="recording-status-pill"]', { timeout: 10_000 });

    // Wait for local fake camera initialization & live frame acquisition
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="recording-status-pill"]');
        const txt = el?.textContent || '';
        return txt.includes('On-Device Camera Check: Active');
      },
      null,
      { timeout: 15_000 }
    );

    // Wait ~11s so 3 consecutive 3s MediaPipe ticks run against Chrome's faceless green synthetic feed + flush to DB
    await page.waitForTimeout(11_500);

    // Confirm zero raw video chunk or session upload happened!
    expect(uploadAttemptUrls.length).toBe(0);

    // Verify structured local MediaPipe WASM & TFLite models were served locally
    expect(networkUrls.some(u => u.includes('/mediapipe/wasm/'))).toBe(true);
    expect(
      networkUrls.some(u => u.includes('/mediapipe/models/blaze_face_short_range.tflite'))
    ).toBe(true);
    expect(networkUrls.some(u => u.includes('/mediapipe/models/efficientdet_lite0.tflite'))).toBe(
      true
    );

    // Query attempt_events in PostgreSQL -> CAMERA_DIAGNOSTIC (CAMERA_RECOVERED) must be recorded!
    const eventsRes = await migrationPool.query<{
      event_type: string;
      metadata: Record<string, unknown>;
    }>(
      `SELECT ae.event_type, ae.metadata
       FROM attempt_events ae
       JOIN exam_attempts ea ON ea.id = ae.attempt_id
       WHERE ea.student_id = $1
       ORDER BY ae.seq_num ASC;`,
      [studentId]
    );
    const camDiag = eventsRes.rows.find(r => r.event_type === 'CAMERA_DIAGNOSTIC');
    expect(camDiag).toBeDefined();
    expect(camDiag?.metadata.camera_state).toBe('CAMERA_RECOVERED');

    // Acknowledge Phase 5 blocking warning modal if synthetic fake camera triggered FACE_ABSENT
    const ackBtn = page.locator('button:has-text("I Understand, Return to Exam")');
    if (await ackBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
      await ackBtn.click();
    }

    // Chrome's fake synthetic feed contains no human face, so the strict single-face
    // readiness gate must intentionally block proceeding/submission until 1 face is visible.
    await page.waitForSelector('text=Camera, Single Face & Fullscreen Required', {
      timeout: 5_000,
    });
    expect(
      await page
        .getByRole('dialog')
        .getByRole('button', { name: 'Restart Camera Check' })
        .isVisible()
    ).toBe(true);

    await context.close();
  }, 60_000);
});
