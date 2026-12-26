import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { createServer as createViteServer, type ViteDevServer } from 'vite';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import path from 'path';
import argon2 from 'argon2';
import { createApp } from '../src/app.js';
import { pool, migrationPool, closeDatabasePool } from '../src/config/database.js';
import { closeRedis } from '../src/config/redis.js';
import { INTEGRITY_RISK_DISCLAIMER, Role } from '@safe-exam/shared';

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

describe(
  'Phase 3.7 — Complete Dual-Context Product & Behavioral Monitoring Workflow (Playwright E2E)',
  { timeout: 150000 },
  () => {
    const testPrefix = 'e2e_p37_full_';
    const testPassword = 'Password123!@#P37E2E';

    const instructorEmail = `${testPrefix}instructor@safeexam.edu`;
    const studentEmail = `${testPrefix}student@safeexam.edu`;
    const adminEmail = `${testPrefix}admin@safeexam.edu`;

    let instructorId: string;
    let studentId: string;
    let adminId: string;
    let baseUrl: string;

    let backendServer: Server;
    let viteServer: ViteDevServer;
    let browser: Browser;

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
          `DELETE FROM audit_logs
           WHERE actor_id IN (SELECT id FROM users WHERE email LIKE $1)
              OR target_id IN (SELECT id::text FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE $1))
              OR target_id IN (SELECT id::text FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1));`,
          [`${testPrefix}%`]
        );
        await migrationPool.query('ALTER TABLE audit_logs ENABLE TRIGGER ALL;');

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
          `DELETE FROM exam_assignments WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1)
            OR exam_id IN (SELECT id FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE $1));`,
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
          `DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1);`,
          [`${testPrefix}%`]
        );
        await migrationPool.query(
          `DELETE FROM user_roles WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1);`,
          [`${testPrefix}%`]
        );
        await migrationPool.query(`DELETE FROM users WHERE email LIKE $1;`, [`${testPrefix}%`]);
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error('Cleanup error in full product browser E2E:', err);
      }
    };

    beforeAll(async () => {
      await cleanupData();

      const passwordHash = await argon2.hash(testPassword, {
        type: argon2.argon2id,
        memoryCost: 65536,
        timeCost: 3,
        parallelism: 4,
      });

      const instRes = await migrationPool.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, first_name, last_name, is_active, token_version)
         VALUES ($1, $2, 'Grace', 'Instructor', TRUE, 1) RETURNING id;`,
        [instructorEmail, passwordHash]
      );
      instructorId = instRes.rows[0].id;
      await migrationPool.query('SELECT assign_privileged_role($1, $2);', [
        instructorId,
        Role.INSTRUCTOR,
      ]);

      const stuRes = await migrationPool.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, first_name, last_name, is_active, token_version)
         VALUES ($1, $2, 'Alan', 'Student', TRUE, 1) RETURNING id;`,
        [studentEmail, passwordHash]
      );
      studentId = stuRes.rows[0].id;
      await migrationPool.query('SELECT assign_student_role($1);', [studentId]);

      const admRes = await migrationPool.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, first_name, last_name, is_active, token_version)
         VALUES ($1, $2, 'Ada', 'Admin', TRUE, 1) RETURNING id;`,
        [adminEmail, passwordHash]
      );
      adminId = admRes.rows[0].id;
      await migrationPool.query('SELECT assign_privileged_role($1, $2);', [
        adminId,
        Role.ADMINISTRATOR,
      ]);

      const expressApp = createApp();
      await new Promise<void>((resolve, reject) => {
        backendServer = expressApp.listen(0, '127.0.0.1', () => resolve());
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
          port: 5183,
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
      const resolvedUrls = viteServer.resolvedUrls;
      const localUrl = resolvedUrls?.local?.[0];
      if (!localUrl) {
        throw new Error('Vite test server did not expose a local URL');
      }
      baseUrl = localUrl.replace(/\/$/, '');

      browser = await chromium.launch({
        channel: 'chrome',
        headless: true,
      });
    });

    afterAll(async () => {
      if (browser) await browser.close().catch(() => {});
      if (viteServer) await viteServer.close().catch(() => {});
      if (backendServer) {
        await new Promise<void>(resolve => {
          backendServer.close(() => resolve());
        }).catch(() => {});
      }
      await cleanupData();
      await closeRedis();
      await closeDatabasePool();
    });

    it('runs complete Instructor + Student + Telemetry + Grading + Integrity Review flow across separate browser contexts', async () => {
      const instContext = await browser.newContext();
      const instPage = await instContext.newPage();

      const stuContext = await browser.newContext();
      const stuPage = await stuContext.newPage();

      const consoleErrors: string[] = [];
      const http500Responses: string[] = [];

      const attachListeners = (page: typeof instPage, label: string) => {
        page.on('console', msg => {
          if (msg.type() === 'error') {
            consoleErrors.push(`[${label}] ${msg.text()}`);
          }
        });
        page.on('response', res => {
          if (res.status() >= 500) {
            http500Responses.push(`[${label}] ${res.status()} ${res.url()}`);
          }
        });
      };

      attachListeners(instPage, 'instructor');
      attachListeners(stuPage, 'student');

      try {
        // 1. Instructor Logs In & Creates New Exam via UI
        await instPage.goto(`${baseUrl}/login`);
        await instPage.waitForSelector('form[aria-label="Sign In Form"]');
        await instPage.fill('input[type="email"]', instructorEmail);
        await instPage.fill('input[type="password"]', testPassword);
        await instPage.click('button[type="submit"]');
        await instPage.waitForURL(url => !url.pathname.includes('/login'), { timeout: 10000 });

        await instPage.goto(`${baseUrl}/instructor/exams/new`);
        const examTitle = 'Phase 3.7 Complete Product E2E Exam';
        await instPage.fill(
          'input[placeholder="e.g. CS501 Distributed Systems Final Examination"]',
          examTitle
        );
        await instPage.fill(
          '#exam-description',
          'Full multi-type exam covering telemetry monitoring, grading, and result publication.'
        );

        const now = new Date();
        const startWin = toLocalDateTimeInput(new Date(now.getTime() - 15 * 60_000));
        const endWin = toLocalDateTimeInput(new Date(now.getTime() + 4 * 60 * 60_000));
        const dtInputs = instPage.locator('input[type="datetime-local"]');
        await dtInputs.nth(0).fill(startWin);
        await dtInputs.nth(1).fill(endWin);

        await instPage.click('button:has-text("Create & Proceed to Questions")');
        await instPage.waitForURL(
          url => /\/instructor\/exams\/[0-9a-f-]+\/questions$/.test(url.pathname),
          { timeout: 10000 }
        );

        const examIdMatch = instPage.url().match(/\/instructor\/exams\/([0-9a-f-]+)\/questions/);
        expect(examIdMatch).not.toBeNull();
        const examId = examIdMatch![1];

        // Clear any initial unauthenticated bootstrap 401 from console array prior to login
        consoleErrors.length = 0;

        // 2. Instructor Authors ALL 4 Question Types
        await instPage.waitForSelector('#question-prompt');

        // Q1: SINGLE_CHOICE (5 pts)
        await instPage.fill('#question-prompt', 'Which layer does TLS operate above?');
        await instPage.fill('input[type="number"][min="0.1"]', '5');
        await instPage.fill('input[placeholder="Option 1 text..."]', 'TCP');
        await instPage.fill('input[placeholder="Option 2 text..."]', 'Ethernet');
        await instPage.click('button:has-text("Save Question")');
        await instPage.waitForSelector('text=Examination Questions (1)', { timeout: 8000 });

        // Q2: MULTIPLE_CHOICE (5 pts)
        await instPage.fill(
          '#question-prompt',
          'Select all ACID transaction guarantees from the list below.'
        );
        await instPage.selectOption('#question-type', 'MULTIPLE_CHOICE');
        await instPage.fill('input[type="number"][min="0.1"]', '5');
        await instPage.fill('input[placeholder="Option 1 text..."]', 'Atomicity');
        await instPage.fill('input[placeholder="Option 2 text..."]', 'Durability');
        await instPage.locator('input[aria-label="Mark option 2 as correct"]').check();
        await instPage.click('button:has-text("Save Question")');
        await instPage.waitForSelector('text=Examination Questions (2)', { timeout: 8000 });

        // Q3: TRUE_FALSE (5 pts)
        await instPage.fill(
          '#question-prompt',
          'Clipboard text payloads are excluded from behavioral telemetry.'
        );
        await instPage.selectOption('#question-type', 'TRUE_FALSE');
        await instPage.fill('input[type="number"][min="0.1"]', '5');
        await instPage.click('button:has-text("Save Question")');
        await instPage.waitForSelector('text=Examination Questions (3)', { timeout: 8000 });

        // Q4: WRITTEN_RESPONSE (5 pts)
        await instPage.fill(
          '#question-prompt',
          'Why should algorithmic risk indices remain advisory rather than punitive?'
        );
        await instPage.selectOption('#question-type', 'WRITTEN_RESPONSE');
        await instPage.fill('input[type="number"][min="0.1"]', '5');
        await instPage.fill(
          '#response-instructions',
          'Discuss false positives and human review obligations.'
        );
        await instPage.fill('#max-answer-length', '1500');
        await instPage.fill(
          '#grading-rubric',
          'PRIVATE_RUBRIC_P37: Emphasize due process and evidence corroboration.'
        );
        await instPage.click('button:has-text("Save Question")');
        await instPage.waitForSelector('text=Examination Questions (4)', { timeout: 8000 });

        // 3. Preview, Assign Student & Publish
        await instPage.goto(`${baseUrl}/instructor/exams/${examId}/preview`);
        await instPage.waitForSelector('text=Which layer does TLS operate above?', {
          timeout: 8000,
        });

        await instPage.goto(`${baseUrl}/instructor/exams/${examId}/assignments`);
        const stuRow = instPage.locator(`label:has-text("${studentEmail}")`);
        await stuRow.waitFor({ state: 'visible', timeout: 8000 });
        await stuRow.locator('input[type="checkbox"]').check();
        await instPage.click('button:has-text("Enroll Selected")');
        await instPage.waitForSelector('text=Successfully enrolled', { timeout: 8000 });

        await instPage.goto(`${baseUrl}/instructor/exams/${examId}`);
        await instPage.click('button:has-text("Publish Exam")');
        await instPage.waitForSelector('text=Confirm Publication');
        await instPage.click('button:has-text("Confirm Publication")');
        await instPage.waitForSelector('text=Examination published successfully', {
          timeout: 8000,
        });

        // 4. Student Logs In, Sees Exam, Starts Attempt, Triggers Real Behavioral Signals & Submits
        await stuPage.goto(`${baseUrl}/login`);
        await stuPage.waitForSelector('form[aria-label="Sign In Form"]');
        await stuPage.fill('input[type="email"]', studentEmail);
        await stuPage.fill('input[type="password"]', testPassword);
        await stuPage.click('button[type="submit"]');
        await stuPage.waitForURL(url => !url.pathname.includes('/login'), { timeout: 10000 });

        await stuPage.goto(`${baseUrl}/student/dashboard`);
        consoleErrors.length = 0;
        await stuPage.waitForSelector(`text=${examTitle}`, { timeout: 8000 });

        await stuPage.goto(`${baseUrl}/student/exams/${examId}/instructions`);
        await stuPage.waitForSelector('button:has-text("Start Examination Attempt")');
        await stuPage.click('button:has-text("Start Examination Attempt")');
        await stuPage.waitForSelector('text=Confirm Examination Start');
        await stuPage.click('button:has-text("Yes, Begin Examination")');
        await stuPage.waitForURL(
          url => url.pathname.includes(`/student/exams/${examId}/attempt/`),
          { timeout: 10000 }
        );

        await stuPage.waitForSelector('text=Behavioral Telemetry Active', { timeout: 8000 });

        // Q1 answer
        await stuPage.waitForSelector('text=TCP', { timeout: 8000 });
        await stuPage.click('label:has-text("TCP")');
        await stuPage.waitForSelector('text=All Answers Saved', { timeout: 8000 });

        // Trigger real browser focus blur/focus + zero-payload clipboard copy events
        await stuPage.evaluate(() => {
          window.dispatchEvent(new Event('blur'));
          window.dispatchEvent(new Event('focus'));
          const stem = document.querySelector('.exam-taking-content') || document.body;
          stem.dispatchEvent(new ClipboardEvent('copy', { bubbles: true }));
        });

        // Acknowledge Phase 5 blocking violation warning modal triggered by blur event
        const ackBtn = stuPage.locator('button:has-text("I Understand, Return to Exam")');
        if (await ackBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
          await ackBtn.click();
        }

        // Q2 multiple choice
        await stuPage.click('button:has-text("Next Question")');
        await stuPage.click('label:has-text("Atomicity")');
        await stuPage.click('label:has-text("Durability")');
        await stuPage.waitForSelector('text=All Answers Saved', { timeout: 8000 });

        // Q3 true/false
        await stuPage.click('button:has-text("Next Question")');
        await stuPage.click('label:has-text("True")');
        await stuPage.waitForSelector('text=All Answers Saved', { timeout: 8000 });

        // Q4 written response
        await stuPage.click('button:has-text("Next Question")');
        const essay =
          'Algorithmic behavioral metrics can misfire due to assistive software or unstable networks, requiring human evidence review.';
        await stuPage.fill('textarea[aria-label="Written response answer"]', essay);
        await stuPage.waitForSelector('text=All Answers Saved', { timeout: 8000 });

        // Verify persistence after browser reload
        await stuPage.reload();
        await stuPage.waitForSelector('button[aria-label*="Question 4"]');
        const fsBtnAfterReload = stuPage.locator('button:has-text("Enter Fullscreen to Continue")');
        if (await fsBtnAfterReload.isVisible({ timeout: 1500 }).catch(() => false)) {
          await fsBtnAfterReload.click();
        }
        const ackAfterReload = stuPage.locator('button:has-text("I Understand, Return to Exam")');
        if (await ackAfterReload.isVisible({ timeout: 1000 }).catch(() => false)) {
          await ackAfterReload.click();
        }
        await stuPage.click('button[aria-label*="Question 4"]');
        const persistedEssay = await stuPage.inputValue(
          'textarea[aria-label="Written response answer"]'
        );
        expect(persistedEssay).toBe(essay);

        // Submit examination
        await stuPage.click('button:has-text("Finish & Review Submission")');
        await stuPage.waitForSelector('button:has-text("Confirm & Submit")');
        await stuPage.click('button:has-text("Confirm & Submit")');
        await stuPage.waitForURL(url => url.pathname.includes('/completion'), { timeout: 10000 });

        // 5. Instructor Grades Written Answer & Publishes Results
        const attRow = await pool.query<{ id: string }>(
          `SELECT id FROM exam_attempts WHERE exam_id = $1 AND student_id = $2;`,
          [examId, studentId]
        );
        const attemptId = attRow.rows[0].id;

        await instPage.goto(`${baseUrl}/instructor/grading/attempts/${attemptId}`);
        await instPage.waitForSelector(`text=${essay}`, { timeout: 8000 });
        await instPage.locator('input[type="number"][max="5"]').first().fill('4');
        await instPage.locator('textarea').first().fill('Clear human-centric reasoning.');
        await instPage.click('button:has-text("Finalize Grade")');
        await instPage.waitForSelector('text=19.00 / 20.00', { timeout: 8000 });

        await instPage.goto(`${baseUrl}/instructor/grading/exams/${examId}`);
        await instPage.click('button:has-text("Publish Results")');
        await instPage.waitForSelector('text=Confirm publishing official scores');
        const cbs = instPage.locator('.modal-content input[type="checkbox"]');
        await cbs.nth(0).check();
        await cbs.nth(1).check();
        await instPage.click('button:has-text("Confirm & Publish Results")');
        await instPage.waitForSelector('text=Results published for 1 examination attempt', {
          timeout: 8000,
        });

        // 6. Student Views Published Result Breakdown (private rubric redacted)
        await stuPage.goto(`${baseUrl}/student/results`);
        await stuPage.waitForSelector('text=19.00 / 20.00', { timeout: 8000 });
        await stuPage.click('button:has-text("View Result Details")');
        await stuPage.waitForSelector('text=Clear human-centric reasoning.', { timeout: 8000 });
        const resultDom = await stuPage.content();
        expect(resultDom).not.toContain('PRIVATE_RUBRIC_P37');

        // 7. Instructor Opens Integrity Review via Sidebar Link, Inspects Telemetry & Logs Audited Review Note
        await instPage.click('a:has-text("Integrity Review")');
        await instPage.waitForURL(url => url.pathname === '/instructor/integrity', {
          timeout: 8000,
        });
        await instPage.waitForSelector(`text=${examTitle}`, { timeout: 8000 });
        await instPage.goto(`${baseUrl}/instructor/exams/${examId}/integrity`);
        await instPage.waitForSelector(`text=${studentEmail}`, { timeout: 8000 });
        await instPage.waitForSelector('text=NOT_MONITORED');

        await instPage.click('button:has-text("Investigate")');
        await instPage.waitForSelector(`text=${INTEGRITY_RISK_DISCLAIMER}`, { timeout: 8000 });
        await instPage.waitForSelector('text=CLIPBOARD_COPY', { timeout: 8000 });
        await instPage.waitForSelector('text=HEARTBEAT', { timeout: 8000 });

        await instPage.selectOption('#review-disposition', 'CLEARED');
        await instPage.fill(
          '#review-notes',
          'Single brief focus check and benign clipboard copy verified during E2E review.'
        );
        await instPage.click('button:has-text("Record Audited Review Note")');
        await instPage.waitForSelector('text=Review Recorded', { timeout: 8000 });
        await instPage.waitForSelector(
          'text=Single brief focus check and benign clipboard copy verified during E2E review.',
          { timeout: 8000 }
        );

        expect(consoleErrors).toEqual([]);
        expect(http500Responses).toEqual([]);
      } finally {
        await instContext.close().catch(() => {});
        await stuContext.close().catch(() => {});
      }
    });

    it('completes the full administrator workflow (Dashboard, User Management, Audit Integrity Verification, Recording Governance)', async () => {
      const adminContext = await browser.newContext();
      const adminPage = await adminContext.newPage();

      const consoleErrors: string[] = [];
      const http500Responses: string[] = [];

      adminPage.on('console', msg => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      });
      adminPage.on('response', res => {
        if (res.status() >= 500) http500Responses.push(`${res.status()} ${res.url()}`);
      });

      try {
        await adminPage.goto(`${baseUrl}/login`);
        await adminPage.waitForSelector('form[aria-label="Sign In Form"]');
        await adminPage.fill('input[type="email"]', adminEmail);
        await adminPage.fill('input[type="password"]', testPassword);
        await adminPage.click('button[type="submit"]');
        await adminPage.waitForURL(url => !url.pathname.includes('/login'), { timeout: 10000 });

        await adminPage.click('a:has-text("Admin Dashboard")');
        await adminPage.waitForURL(url => url.pathname === '/admin/dashboard', { timeout: 8000 });
        await adminPage.waitForSelector('text=Platform Administration Console', { timeout: 8000 });
        consoleErrors.length = 0;

        await adminPage.click('a:has-text("User Management")');
        await adminPage.waitForURL(url => url.pathname === '/admin/users', { timeout: 8000 });
        await adminPage.waitForSelector(`text=${studentEmail}`, { timeout: 8000 });

        await adminPage.click('a:has-text("Audit Integrity Logs")');
        await adminPage.waitForURL(url => url.pathname === '/admin/audit-logs', { timeout: 8000 });
        await adminPage.waitForSelector('text=VERIFIED INTACT', { timeout: 8000 });
        await adminPage.waitForSelector('text=Deterministic Ordered Chain Digest (SHA-256)', {
          timeout: 8000,
        });

        await adminPage.click('a:has-text("Recording Governance")');
        await adminPage.waitForURL(url => url.pathname === '/admin/recordings', { timeout: 8000 });
        await adminPage.waitForSelector('text=DISABLED_PENDING_DPO_APPROVAL', { timeout: 8000 });

        expect(consoleErrors).toEqual([]);
        expect(http500Responses).toEqual([]);
      } finally {
        await adminContext.close().catch(() => {});
      }
    });
  }
);
