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
import { Role } from '@safe-exam/shared';

describe(
  'Phase 3.6 — Full Browser-Driven Grading & Results Workflow (Playwright E2E)',
  { timeout: 120000 },
  () => {
    const testPrefix = 'e2e_gr_brw_';
    const testPassword = 'Password123!@#GradingE2E';

    const instructorEmail = `${testPrefix}instructor@safeexam.edu`;
    const student1Email = `${testPrefix}student1@safeexam.edu`;
    const student2Email = `${testPrefix}student2@safeexam.edu`;

    let instructorId: string;
    let student1Id: string;
    let student2Id: string;
    let examId: string;

    let backendServer: Server;
    let viteServer: ViteDevServer;
    let browser: Browser;
    let baseUrl: string;

    const cleanupData = async () => {
      try {
        await migrationPool.query('ALTER TABLE attempt_grade_history DISABLE TRIGGER ALL;');
        await migrationPool.query(`
          DELETE FROM attempt_grade_history
          WHERE attempt_id IN (
            SELECT id FROM exam_attempts
            WHERE student_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%')
          );
        `);
        await migrationPool.query('ALTER TABLE attempt_grade_history ENABLE TRIGGER ALL;');

        await migrationPool.query('ALTER TABLE audit_logs DISABLE TRIGGER ALL;');
        await migrationPool.query(`
          DELETE FROM audit_logs
          WHERE actor_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%')
             OR target_id IN (
               SELECT id::text FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%')
             )
             OR target_id IN (
               SELECT id::text FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%')
             );
        `);
        await migrationPool.query('ALTER TABLE audit_logs ENABLE TRIGGER ALL;');

        await migrationPool.query(`
          DELETE FROM attempt_answers
          WHERE attempt_id IN (
            SELECT id FROM exam_attempts
            WHERE student_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%')
          );
        `);

        await migrationPool.query(`
          DELETE FROM exam_attempts
          WHERE student_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%');
        `);

        await migrationPool.query(`
          DELETE FROM exam_assignments
          WHERE student_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%');
        `);

        await migrationPool.query(`
          DELETE FROM answer_options
          WHERE question_id IN (
            SELECT id FROM questions WHERE exam_id IN (
              SELECT id FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%')
            )
          );
        `);

        await migrationPool.query(`
          DELETE FROM questions
          WHERE exam_id IN (
            SELECT id FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%')
          );
        `);

        await migrationPool.query(`
          DELETE FROM exams
          WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%');
        `);

        await migrationPool.query(`
          DELETE FROM refresh_tokens
          WHERE user_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%');
        `);

        await migrationPool.query(`
          DELETE FROM user_roles
          WHERE user_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%');
        `);

        await migrationPool.query(`
          DELETE FROM users
          WHERE email LIKE '${testPrefix}%';
        `);
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error('Cleanup error in browser grading E2E test:', err);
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
        `
        INSERT INTO users (email, password_hash, first_name, last_name, is_active, token_version)
        VALUES ($1, $2, 'Ada', 'Grader', TRUE, 1)
        RETURNING id;
      `,
        [instructorEmail, passwordHash]
      );
      instructorId = instRes.rows[0].id;
      await migrationPool.query('SELECT assign_privileged_role($1, $2);', [
        instructorId,
        Role.INSTRUCTOR,
      ]);

      const stu1Res = await migrationPool.query<{ id: string }>(
        `
        INSERT INTO users (email, password_hash, first_name, last_name, is_active, token_version)
        VALUES ($1, $2, 'Alan', 'Candidate', TRUE, 1)
        RETURNING id;
      `,
        [student1Email, passwordHash]
      );
      student1Id = stu1Res.rows[0].id;
      await migrationPool.query('SELECT assign_student_role($1);', [student1Id]);

      const stu2Res = await migrationPool.query<{ id: string }>(
        `
        INSERT INTO users (email, password_hash, first_name, last_name, is_active, token_version)
        VALUES ($1, $2, 'Grace', 'OtherStudent', TRUE, 1)
        RETURNING id;
      `,
        [student2Email, passwordHash]
      );
      student2Id = stu2Res.rows[0].id;
      await migrationPool.query('SELECT assign_student_role($1);', [student2Id]);

      const now = new Date();
      const examRes = await migrationPool.query<{ id: string }>(
        `
        INSERT INTO exams (
          instructor_id, title, description, duration_minutes, passing_score, max_attempts,
          is_published, start_window, end_window, require_recording, require_face_detection
        ) VALUES ($1, $2, $3, 30, 50.00, 1, FALSE, $4, $5, FALSE, FALSE)
        RETURNING id;
      `,
        [
          instructorId,
          'Phase 3.6 Browser Grading E2E Exam',
          'Covers mixed objective + written authoring, attempt submission, manual grading, publication, and post-publish correction.',
          new Date(now.getTime() - 3600000),
          new Date(now.getTime() + 7200000),
        ]
      );
      examId = examRes.rows[0].id;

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
          port: 5184,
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
      const localUrl = viteServer.resolvedUrls?.local?.[0];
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

    it('End-to-End Browser Flow: Author -> Student Attempt -> Manual Grade -> Publish -> Student Results -> Audited Correction', async () => {
      const instContext = await browser.newContext();
      const instPage = await instContext.newPage();

      const stuContext = await browser.newContext();
      const stuPage = await stuContext.newPage();

      try {
        // 1. Instructor Login
        await instPage.goto(`${baseUrl}/login`);
        await instPage.waitForSelector('form[aria-label="Sign In Form"]');
        await instPage.fill('input[type="email"]', instructorEmail);
        await instPage.fill('input[type="password"]', testPassword);
        await instPage.click('button[type="submit"]');
        await instPage.waitForURL(url => !url.pathname.includes('/login'), { timeout: 10000 });

        // 2. Instructor Authors Objective Question + Written Response Question in Browser UI
        await instPage.goto(`${baseUrl}/instructor/exams/${examId}/questions`);
        await instPage.waitForSelector('#question-prompt');

        // Objective SINGLE_CHOICE (10 pts)
        await instPage.fill(
          '#question-prompt',
          'Which HTTP status code indicates Forbidden access?'
        );
        await instPage.fill('input[type="number"][min="0.1"]', '10');
        await instPage.fill('input[placeholder="Option 1 text..."]', '403 Forbidden');
        await instPage.fill('input[placeholder="Option 2 text..."]', '200 OK');
        await instPage.click('button:has-text("Save Question")');
        await instPage.waitForSelector('text=Examination Questions (1)', { timeout: 8000 });

        // Written Response (10 pts) with rubric & instructions
        await instPage.fill(
          '#question-prompt',
          'Explain why objective grading uses server-side transactions.'
        );
        await instPage.selectOption('#question-type', 'WRITTEN_RESPONSE');
        await instPage.fill('input[type="number"][min="0.1"]', '10');
        await instPage.fill(
          '#response-instructions',
          'Mention atomicity and integrity in your answer.'
        );
        await instPage.fill('#max-answer-length', '1000');
        await instPage.fill(
          '#grading-rubric',
          'CONFIDENTIAL_RUBRIC_KEY: Explain ACID commit guarantees.'
        );
        await instPage.click('button:has-text("Save Question")');
        await instPage.waitForSelector('text=Examination Questions (2)', { timeout: 8000 });

        // 3. Assign Student 1 and Publish Exam
        await instPage.goto(`${baseUrl}/instructor/exams/${examId}/assignments`);
        const stuLabel = instPage.locator(`label:has-text("${student1Email}")`);
        await stuLabel.waitFor({ state: 'visible', timeout: 8000 });
        await stuLabel.locator('input[type="checkbox"]').check();
        await instPage.click('button:has-text("Enroll Selected")');
        await instPage.waitForSelector('text=Successfully enrolled', { timeout: 8000 });

        await instPage.goto(`${baseUrl}/instructor/exams/${examId}`);
        await instPage.click('button:has-text("Publish Exam")');
        await instPage.waitForSelector('text=Confirm Publication');
        await instPage.click('button:has-text("Confirm Publication")');
        await instPage.waitForSelector('text=Examination published successfully', {
          timeout: 8000,
        });

        // 4. Student Logs In, Takes Mixed Exam, Verifies Written Reload Recovery & Submits
        await stuPage.goto(`${baseUrl}/login`);
        await stuPage.waitForSelector('form[aria-label="Sign In Form"]');
        await stuPage.fill('input[type="email"]', student1Email);
        await stuPage.fill('input[type="password"]', testPassword);
        await stuPage.click('button[type="submit"]');
        await stuPage.waitForURL(url => !url.pathname.includes('/login'), { timeout: 10000 });

        await stuPage.goto(`${baseUrl}/student/exams/${examId}/instructions`);
        await stuPage.waitForSelector('button:has-text("Start Examination Attempt")');
        await stuPage.click('button:has-text("Start Examination Attempt")');
        await stuPage.waitForSelector('text=Confirm Examination Start');
        await stuPage.click('button:has-text("Yes, Begin Examination")');
        await stuPage.waitForURL(
          url => url.pathname.includes(`/student/exams/${examId}/attempt/`),
          {
            timeout: 10000,
          }
        );
        await stuPage.waitForSelector('text=403 Forbidden', { timeout: 8000 });

        // Ensure confidential rubric never reaches student exam session
        const examDomContent = await stuPage.content();
        expect(examDomContent).not.toContain('CONFIDENTIAL_RUBRIC_KEY');

        await stuPage.click('label:has-text("403 Forbidden")');
        await stuPage.waitForSelector('text=All Answers Saved', { timeout: 8000 });

        await stuPage.click('button:has-text("Next Question")');
        await stuPage.waitForSelector('textarea[aria-label="Written response answer"]');
        const writtenText =
          'Server-side transactions guarantee atomic updates so partial grades never persist.';
        await stuPage.fill('textarea[aria-label="Written response answer"]', writtenText);
        await stuPage.waitForSelector('text=All Answers Saved', { timeout: 8000 });

        // Reload and verify recovery of written text answer
        await stuPage.reload();
        await stuPage.waitForSelector('button[aria-label*="Question 2"]');
        await stuPage.click('button[aria-label*="Question 2"]');
        const recoveredVal = await stuPage.inputValue(
          'textarea[aria-label="Written response answer"]'
        );
        expect(recoveredVal).toBe(writtenText);

        await stuPage.click('button:has-text("Finish & Review Submission")');
        await stuPage.waitForSelector('button:has-text("Confirm & Submit")');
        await stuPage.click('button:has-text("Confirm & Submit")');
        await stuPage.waitForURL(url => url.pathname.includes('/completion'), { timeout: 10000 });

        // Confirm unpublished results are hidden from student before publication
        await stuPage.goto(`${baseUrl}/student/results`);
        await stuPage.waitForSelector('text=No Published Results Available', { timeout: 8000 });

        const attemptRow = await pool.query<{ id: string }>(
          `SELECT id FROM exam_attempts WHERE exam_id = $1 AND student_id = $2;`,
          [examId, student1Id]
        );
        const attemptId = attemptRow.rows[0].id;

        // Direct unpublished API checks via authenticated browser fetch -> 403 for results, zero leakage for attempt
        const unpubChecks = await stuPage.evaluate(
          async ({ aId, email, password }) => {
            const loginRes = await fetch('/api/v1/auth/login', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ email, password }),
            });
            const loginData = (await loginRes.json()) as { access_token: string };
            const authHeaders = { Authorization: `Bearer ${loginData.access_token}` };
            const resResult = await fetch(`/api/v1/student/results/${aId}`, {
              headers: authHeaders,
            });
            const attemptRes = await fetch(`/api/v1/attempts/${aId}`, { headers: authHeaders });
            const attemptText = await attemptRes.text();
            return {
              resultStatus: resResult.status,
              attemptStatus: attemptRes.status,
              attemptText,
            };
          },
          { aId: attemptId, email: student1Email, password: testPassword }
        );
        expect(unpubChecks.resultStatus).toBe(403);
        expect(unpubChecks.attemptStatus).toBe(200);
        expect(unpubChecks.attemptText).not.toContain('"is_correct"');
        expect(unpubChecks.attemptText).not.toContain('"grading_rubric"');
        expect(unpubChecks.attemptText).not.toContain('CONFIDENTIAL_RUBRIC_KEY');

        // 5. Instructor Reviews Grading Dashboard, Opens Gradebook, Grades Written Answer & Publishes
        await instPage.goto(`${baseUrl}/instructor/grading`);
        await instPage.waitForSelector('text=Phase 3.6 Browser Grading E2E Exam');
        await instPage.goto(`${baseUrl}/instructor/grading/exams/${examId}`);
        await instPage.waitForSelector(`text=${student1Email}`);

        await instPage.click('button:has-text("Grade / Review")');
        await instPage.waitForSelector(`text=${writtenText}`, { timeout: 8000 });
        await instPage.waitForSelector('text=CONFIDENTIAL_RUBRIC_KEY');

        const scoreInput = instPage.locator('input[type="number"][max="10"]').first();
        await scoreInput.fill('8');
        const feedbackTextarea = instPage.locator('textarea').first();
        await feedbackTextarea.fill('Well-reasoned transaction integrity summary.');

        await instPage.click('button:has-text("Finalize Grade")');
        await instPage.waitForSelector('text=Manual grade finalized and attempt total updated', {
          timeout: 8000,
        });
        await instPage.waitForSelector('text=18.00 / 20.00');

        // Navigate back to Gradebook and Publish Results
        await instPage.goto(`${baseUrl}/instructor/grading/exams/${examId}`);
        await instPage.click('button:has-text("Publish Results")');
        await instPage.waitForSelector('text=Confirm publishing official scores');
        const modalCheckboxes = instPage.locator('.modal-content input[type="checkbox"]');
        await modalCheckboxes.nth(0).check(); // allow_solution_review = true
        await modalCheckboxes.nth(1).check(); // confirm = true
        await instPage.click('button:has-text("Confirm & Publish Results")');
        await instPage.waitForSelector('text=Results published for 1 examination attempt', {
          timeout: 8000,
        });

        // 6. Student Views Published Result Breakdown (without private rubric)
        await stuPage.goto(`${baseUrl}/student/results`);
        await stuPage.waitForSelector('text=18.00 / 20.00', { timeout: 8000 });
        await stuPage.click('button:has-text("View Result Details")');
        await stuPage.waitForSelector('text=Well-reasoned transaction integrity summary', {
          timeout: 8000,
        });
        const publishedDom = await stuPage.content();
        expect(publishedDom).not.toContain('CONFIDENTIAL_RUBRIC_KEY');
        expect(publishedDom).toContain('Correct Answer');

        // 7. Cross-student / Unauthorized Direct Request Verification via Student 2 Browser Context
        const stu2Context = await browser.newContext();
        const stu2Page = await stu2Context.newPage();
        try {
          await stu2Page.goto(`${baseUrl}/login`);
          await stu2Page.fill('input[type="email"]', student2Email);
          await stu2Page.fill('input[type="password"]', testPassword);
          await stu2Page.click('button[type="submit"]');
          await stu2Page.waitForURL(url => !url.pathname.includes('/login'), { timeout: 10000 });
          await stu2Page.goto(`${baseUrl}/student/results/${attemptId}`);
          await stu2Page.waitForSelector('text=Result Unavailable', { timeout: 8000 });
          const stu2ApiStatus = await stu2Page.evaluate(
            async ({ aId, email, password }) => {
              const loginRes = await fetch('/api/v1/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, password }),
              });
              const loginData = (await loginRes.json()) as { access_token: string };
              const r = await fetch(`/api/v1/student/results/${aId}`, {
                headers: { Authorization: `Bearer ${loginData.access_token}` },
              });
              return r.status;
            },
            { aId: attemptId, email: student2Email, password: testPassword }
          );
          expect(stu2ApiStatus).toBe(403);
        } finally {
          await stu2Context.close();
        }

        // 8. Post-Publication Audited Grade Correction + History Verification
        await instPage.goto(`${baseUrl}/instructor/grading/attempts/${attemptId}`);
        await instPage.waitForSelector('text=Grade Audit History');
        const correctBtns = instPage.locator(
          'button:has-text("Correct Published Grade (Audited)")'
        );
        await correctBtns.nth(1).click(); // Q2 written question
        await instPage.fill('input[id^="correct-score-"]', '9.5');
        await instPage.fill(
          'input[id^="correct-reason-"]',
          'Awarding extra credit after formal regrade approval'
        );
        await instPage.click('button:has-text("Record Audited Correction")');
        await instPage.waitForSelector('text=Post-publication grade correction recorded', {
          timeout: 8000,
        });
        await instPage.waitForSelector('text=POST_PUBLICATION_CORRECTION');

        // Verify PostgreSQL history & Student sees updated 19.50 / 20.00
        const histRes = await pool.query<{ action_type: string; new_awarded_points: string }>(
          `SELECT action_type, new_awarded_points FROM attempt_grade_history WHERE attempt_id = $1 ORDER BY created_at DESC;`,
          [attemptId]
        );
        expect(histRes.rows[0].action_type).toBe('POST_PUBLICATION_CORRECTION');
        expect(parseFloat(histRes.rows[0].new_awarded_points)).toBe(9.5);

        await stuPage.reload();
        await stuPage.waitForSelector('text=19.50 / 20.00', { timeout: 8000 });
      } finally {
        await instContext.close().catch(() => {});
        await stuContext.close().catch(() => {});
      }
    });
  }
);
