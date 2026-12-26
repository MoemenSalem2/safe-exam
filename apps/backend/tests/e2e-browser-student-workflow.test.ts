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
import { Role, QuestionType, ExamAttemptStatus } from '@safe-exam/shared';

describe(
  'Phase 3.5.1 — Full Browser-Driven Student Examination Workflow (Playwright E2E)',
  { timeout: 90000 },
  () => {
    const testPrefix = 'e2e_brw_';
    const testPassword = 'Password123!@#Browser';

    const instructorEmail = `${testPrefix}instructor@safeexam.edu`;
    const student1Email = `${testPrefix}student1@safeexam.edu`;
    const student2Email = `${testPrefix}student2@safeexam.edu`;

    let instructorId: string;
    let student1Id: string;
    let student2Id: string;

    let examId: string;
    let q1Id: string;
    let q1Opt1Id: string;
    let q1Opt2Id: string;
    let q2Id: string;
    let q2Opt1Id: string;
    let q2Opt2Id: string;
    let _q2Opt3Id: string;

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
          SELECT id FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%')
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
          SELECT id FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%')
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
        console.error('Error during cleanupData in browser E2E test:', err);
      }
    };

    beforeAll(async () => {
      await cleanupData();

      // 1. Hash password
      const passwordHash = await argon2.hash(testPassword, {
        type: argon2.argon2id,
        memoryCost: 65536,
        timeCost: 3,
        parallelism: 4,
      });

      // 2. Create Instructor
      const instResult = await migrationPool.query(
        `
      INSERT INTO users (email, password_hash, first_name, last_name, is_active, token_version)
      VALUES ($1, $2, $3, $4, true, 1)
      RETURNING id;
      `,
        [instructorEmail, passwordHash, 'Ada', 'Instructor']
      );
      instructorId = instResult.rows[0].id;
      await migrationPool.query('SELECT assign_privileged_role($1, $2);', [
        instructorId,
        Role.INSTRUCTOR,
      ]);

      // 3. Create Student 1
      const stu1Result = await migrationPool.query(
        `
      INSERT INTO users (email, password_hash, first_name, last_name, is_active, token_version)
      VALUES ($1, $2, $3, $4, true, 1)
      RETURNING id;
      `,
        [student1Email, passwordHash, 'Alan', 'Student']
      );
      student1Id = stu1Result.rows[0].id;
      await migrationPool.query('SELECT assign_student_role($1);', [student1Id]);

      // 4. Create Student 2 (for expiry test)
      const stu2Result = await migrationPool.query(
        `
      INSERT INTO users (email, password_hash, first_name, last_name, is_active, token_version)
      VALUES ($1, $2, $3, $4, true, 1)
      RETURNING id;
      `,
        [student2Email, passwordHash, 'Grace', 'Hopper']
      );
      student2Id = stu2Result.rows[0].id;
      await migrationPool.query('SELECT assign_student_role($1);', [student2Id]);

      // 5. Seed Exam in DRAFT state
      const now = new Date();
      const startWindow = new Date(now.getTime() - 3600000); // 1 hour ago
      const endWindow = new Date(now.getTime() + 7200000); // 2 hours from now

      const examRes = await migrationPool.query<{ id: string }>(
        `
      INSERT INTO exams (
        instructor_id, title, description, duration_minutes, max_attempts,
        is_published, start_window, end_window, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, false, $6, $7, NOW(), NOW())
      RETURNING id;
    `,
        [
          instructorId,
          'E2E Automated Browser Exam',
          'Comprehensive live browser test covering assignment, publishing, taking, autosave, recovery, and submission.',
          15,
          2,
          startWindow,
          endWindow,
        ]
      );
      examId = examRes.rows[0].id;

      // Seed Question 1: SINGLE_CHOICE
      const q1Res = await migrationPool.query<{ id: string }>(
        `
      INSERT INTO questions (exam_id, question_text, question_type, points, question_order)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING id;
    `,
        [examId, 'What is 2 + 2?', QuestionType.SINGLE_CHOICE, 10, 1]
      );
      q1Id = q1Res.rows[0].id;

      const q1Opt1 = await migrationPool.query<{ id: string }>(
        `
      INSERT INTO answer_options (question_id, option_text, is_correct, option_order)
      VALUES ($1, $2, false, 1) RETURNING id;
    `,
        [q1Id, '3 (Three)']
      );
      q1Opt1Id = q1Opt1.rows[0].id;

      const q1Opt2 = await migrationPool.query<{ id: string }>(
        `
      INSERT INTO answer_options (question_id, option_text, is_correct, option_order)
      VALUES ($1, $2, true, 2) RETURNING id;
    `,
        [q1Id, '4 (Four)']
      );
      q1Opt2Id = q1Opt2.rows[0].id;

      // Seed Question 2: MULTIPLE_CHOICE
      const q2Res = await migrationPool.query<{ id: string }>(
        `
      INSERT INTO questions (exam_id, question_text, question_type, points, question_order)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING id;
    `,
        [examId, 'Select all prime numbers below 10', QuestionType.MULTIPLE_CHOICE, 10, 2]
      );
      q2Id = q2Res.rows[0].id;

      const q2Opt1 = await migrationPool.query<{ id: string }>(
        `
      INSERT INTO answer_options (question_id, option_text, is_correct, option_order)
      VALUES ($1, $2, true, 1) RETURNING id;
    `,
        [q2Id, '2 (Two)']
      );
      q2Opt1Id = q2Opt1.rows[0].id;

      const q2Opt2 = await migrationPool.query<{ id: string }>(
        `
      INSERT INTO answer_options (question_id, option_text, is_correct, option_order)
      VALUES ($1, $2, true, 2) RETURNING id;
    `,
        [q2Id, '3 (Three)']
      );
      q2Opt2Id = q2Opt2.rows[0].id;

      const q2Opt3 = await migrationPool.query<{ id: string }>(
        `
      INSERT INTO answer_options (question_id, option_text, is_correct, option_order)
      VALUES ($1, $2, false, 3) RETURNING id;
    `,
        [q2Id, '4 (Four)']
      );
      _q2Opt3Id = q2Opt3.rows[0].id;

      // 6. Start Backend Server on Ephemeral Port
      const expressApp = createApp();
      await new Promise<void>((resolve, reject) => {
        backendServer = expressApp.listen(0, '127.0.0.1', () => resolve());
        backendServer.on('error', reject);
      });
      const backendPort = (backendServer.address() as AddressInfo).port;

      // 7. Start Frontend Vite Server on Isolated Port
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
      const localUrl = viteServer.resolvedUrls?.local?.[0];
      if (!localUrl) {
        throw new Error('Vite test server did not expose a local URL');
      }
      baseUrl = localUrl.replace(/\/$/, '');

      // 8. Launch Headless Chrome via Playwright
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

    it('Part 3 Scenario A: Complete Instructor-to-Student Examination Journey in Real Chrome Browser', async () => {
      const context = await browser.newContext();
      const page = await context.newPage();

      try {
        // -------------------------------------------------------------
        // Step 1: Instructor Login
        // -------------------------------------------------------------
        await page.goto(`${baseUrl}/login`);
        await page.waitForSelector('form[aria-label="Sign In Form"]');

        await page.fill('input[type="email"]', instructorEmail);
        await page.fill('input[type="password"]', testPassword);
        await page.click('button[type="submit"]');

        // Wait for successful login redirect
        await page.waitForURL(url => !url.pathname.includes('/login'), { timeout: 10000 });
        expect(page.url()).toContain('/app');

        // -------------------------------------------------------------
        // Step 2 & 3: Instructor Assigns Test Student
        // -------------------------------------------------------------
        await page.goto(`${baseUrl}/instructor/exams/${examId}/assignments`);
        await page.waitForSelector('text=Search & Enroll Students');

        // Find student 1 in unassigned list and check their checkbox
        const studentLabel = page.locator(`label:has-text("${student1Email}")`);
        await studentLabel.waitFor({ state: 'visible', timeout: 8000 });
        await studentLabel.locator('input[type="checkbox"]').check();

        // Click "Enroll Selected" button
        const enrollBtn = page.locator('button:has-text("Enroll Selected")');
        await enrollBtn.click();

        // Verify success alert
        await page.waitForSelector('text=Successfully enrolled', { timeout: 8000 });

        // Verify persistence in PostgreSQL
        const assignmentCheck = await pool.query(
          `SELECT id FROM exam_assignments WHERE exam_id = $1 AND student_id = $2;`,
          [examId, student1Id]
        );
        expect(assignmentCheck.rows).toHaveLength(1);

        // -------------------------------------------------------------
        // Step 4: Instructor Publishes Examination
        // -------------------------------------------------------------
        await page.goto(`${baseUrl}/instructor/exams/${examId}`);
        await page.waitForSelector('h1.page-title');

        // Click "Publish Exam"
        const publishBtn = page.locator('button:has-text("Publish Exam")');
        await publishBtn.click();

        // Confirm publication modal
        await page.waitForSelector('text=Confirm Publication');
        await page.click('button:has-text("Confirm Publication")');

        // Verify publish success alert
        await page.waitForSelector('text=Examination published successfully', { timeout: 8000 });

        // Verify DB reflects published status
        const examCheck = await pool.query(`SELECT is_published FROM exams WHERE id = $1;`, [
          examId,
        ]);
        expect(examCheck.rows[0].is_published).toBe(true);

        // -------------------------------------------------------------
        // Step 5: Instructor Signs Out & Clear Session
        // -------------------------------------------------------------
        const signOutBtn = page.locator('button:has-text("Sign Out")');
        await signOutBtn.click();
        await page.waitForURL(url => url.pathname.includes('/login'), { timeout: 8000 });
        await context.clearCookies();

        // -------------------------------------------------------------
        // Step 6 & 7: Student Logs In and Views Dashboard
        // -------------------------------------------------------------
        await page.goto(`${baseUrl}/login`);
        await page.waitForSelector('input[type="email"]');
        await page.fill('input[type="email"]', student1Email);
        await page.fill('input[type="password"]', testPassword);
        await page.click('button[type="submit"]');

        await page.waitForURL(url => !url.pathname.includes('/login'), { timeout: 10000 });

        // Navigate to student dashboard
        await page.goto(`${baseUrl}/student/dashboard`);
        await page.waitForSelector('text=E2E Automated Browser Exam', { timeout: 8000 });

        // Verify badge "Available Now"
        const availableBadge = page.locator('text=Available Now');
        await availableBadge.waitFor({ state: 'visible', timeout: 8000 });
        expect(await availableBadge.isVisible()).toBe(true);

        // -------------------------------------------------------------
        // Step 8 & 9: Student Views Instructions & Begins Attempt
        // -------------------------------------------------------------
        const startInstructionsBtn = page.locator('button:has-text("View Instructions & Start")');
        await startInstructionsBtn.click();

        await page.waitForURL(
          url => url.pathname.includes(`/student/exams/${examId}/instructions`),
          {
            timeout: 8000,
          }
        );

        // Check pre-flight briefing details
        const durText = page.locator('text=15 Minutes');
        await durText.waitFor({ state: 'visible', timeout: 8000 });
        expect(await durText.isVisible()).toBe(true);

        const ptsText = page.locator('text=20 Points');
        await ptsText.waitFor({ state: 'visible', timeout: 8000 });
        expect(await ptsText.isVisible()).toBe(true);

        // Click "Start Examination Attempt →"
        const beginBtn = page.locator('button:has-text("Start Examination Attempt")');
        await beginBtn.click();

        // Confirmation modal appears
        await page.waitForSelector('text=Confirm Examination Start');
        const confirmStartBtn = page.locator('button:has-text("Yes, Begin Examination")');
        await confirmStartBtn.click();

        // Wait for examination taking page navigation
        await page.waitForURL(url => url.pathname.includes(`/student/exams/${examId}/attempt/`), {
          timeout: 10000,
        });

        const attemptUrl = page.url();
        const attemptIdMatch = attemptUrl.match(/attempt\/([a-f0-9-]+)/);
        expect(attemptIdMatch).not.toBeNull();
        const activeAttemptId = attemptIdMatch![1];

        // -------------------------------------------------------------
        // Step 10 & 11: Answering Question 1 and Verifying Autosave
        // -------------------------------------------------------------
        await page.waitForSelector('text=What is 2 + 2?');

        // Select option "4 (Four)"
        const opt4Label = page.locator('label:has-text("4 (Four)")');
        await opt4Label.click();

        // Verify autosave indicator displays "All Answers Saved"
        const autosaveSaved = page.locator('.autosave-indicator:has-text("All Answers Saved")');
        await autosaveSaved.waitFor({ state: 'visible', timeout: 8000 });

        // Verify PostgreSQL persistence and authoritative revision = 1
        const q1AnswerInDb = await pool.query<{ selected_options: string[]; version: number }>(
          `SELECT selected_options, version FROM attempt_answers WHERE attempt_id = $1 AND question_id = $2;`,
          [activeAttemptId, q1Id]
        );
        expect(q1AnswerInDb.rows).toHaveLength(1);
        expect(q1AnswerInDb.rows[0].selected_options).toEqual([q1Opt2Id]);
        expect(q1AnswerInDb.rows[0].version).toBe(1);

        // Navigate to Question 2
        const nextBtn = page.locator('button:has-text("Next Question")');
        await nextBtn.click();

        await page.waitForSelector('text=Select all prime numbers below 10');

        // Select options "2 (Two)" and "3 (Three)"
        await page.locator('label:has-text("2 (Two)")').click();
        await page.locator('label:has-text("3 (Three)")').click();

        // Wait for autosave
        await autosaveSaved.waitFor({ state: 'visible', timeout: 8000 });

        // Verify Question 2 persisted in DB
        const q2AnswerInDb = await pool.query<{ selected_options: string[]; version: number }>(
          `SELECT selected_options, version FROM attempt_answers WHERE attempt_id = $1 AND question_id = $2;`,
          [activeAttemptId, q2Id]
        );
        expect(q2AnswerInDb.rows).toHaveLength(1);
        expect(q2AnswerInDb.rows[0].selected_options).toEqual(
          expect.arrayContaining([q2Opt1Id, q2Opt2Id])
        );
        expect(q2AnswerInDb.rows[0].version).toBe(1);

        // -------------------------------------------------------------
        // Step 12 & 13: Browser Reload Recovery Simulation
        // -------------------------------------------------------------
        await page.reload();

        // Wait for exam session to restore
        await page.waitForSelector('h1:has-text("E2E Automated Browser Exam")', { timeout: 8000 });
        const timerElement = page.locator('[role="timer"]');
        await timerElement.waitFor({ state: 'visible', timeout: 8000 });
        expect(await timerElement.isVisible()).toBe(true);

        // On reload, page resets to Question 1: verify Question 1 selection preserved
        await page.waitForSelector('text=What is 2 + 2?', { timeout: 8000 });
        const q1Opt2Radio = page.locator('label:has-text("4 (Four)") input[type="radio"]');
        expect(await q1Opt2Radio.isChecked()).toBe(true);

        // Navigate to Question 2: verify Question 2 selections preserved
        await page.locator('button:has-text("Next Question")').click();
        await page.waitForSelector('text=Select all prime numbers below 10');
        const q2Opt1Checkbox = page.locator('label:has-text("2 (Two)") input[type="checkbox"]');
        const q2Opt2Checkbox = page.locator('label:has-text("3 (Three)") input[type="checkbox"]');
        expect(await q2Opt1Checkbox.isChecked()).toBe(true);
        expect(await q2Opt2Checkbox.isChecked()).toBe(true);

        // Navigate back to Question 1 to test modification & revision increment
        await page.locator('button:has-text("Previous Question")').click();
        await page.waitForSelector('text=What is 2 + 2?');

        // -------------------------------------------------------------
        // Step 14: Modify Answer & Verify Incremental Revision Control
        // -------------------------------------------------------------
        // Switch to option 3 (Three)
        await page.locator('label:has-text("3 (Three)")').click();
        await autosaveSaved.waitFor({ state: 'visible', timeout: 8000 });

        const q1Updated = await pool.query<{ selected_options: string[]; version: number }>(
          `SELECT selected_options, version FROM attempt_answers WHERE attempt_id = $1 AND question_id = $2;`,
          [activeAttemptId, q1Id]
        );
        expect(q1Updated.rows[0].selected_options).toEqual([q1Opt1Id]);
        expect(q1Updated.rows[0].version).toBe(2);

        // Switch back to option 4 (Four)
        await page.locator('label:has-text("4 (Four)")').click();
        await autosaveSaved.waitFor({ state: 'visible', timeout: 8000 });

        const q1Final = await pool.query<{ selected_options: string[]; version: number }>(
          `SELECT selected_options, version FROM attempt_answers WHERE attempt_id = $1 AND question_id = $2;`,
          [activeAttemptId, q1Id]
        );
        expect(q1Final.rows[0].selected_options).toEqual([q1Opt2Id]);
        expect(q1Final.rows[0].version).toBe(3);

        // -------------------------------------------------------------
        // Step 15 & 16: Finish & Review Submission
        // -------------------------------------------------------------
        await page.locator('button:has-text("Next Question")').click();
        await page.waitForSelector('text=Select all prime numbers below 10');

        // Click "Finish & Review Submission"
        const finishBtn = page.locator('button:has-text("Finish & Review Submission")');
        await finishBtn.click();

        // Confirm submission modal appears with answered count 2
        await page.waitForSelector('text=Submit Examination');
        const answeredStat = page.locator('.modal-content p:has-text("2")');
        await answeredStat.waitFor({ state: 'visible', timeout: 8000 });
        expect(await answeredStat.isVisible()).toBe(true);

        // Click "Confirm & Submit"
        const submitBtn = page.locator('button:has-text("Confirm & Submit")');
        await submitBtn.click();

        // Wait for completion page
        await page.waitForURL(url => url.pathname.includes('/completion'), { timeout: 10000 });

        // Verify Completion Receipt Card
        const successHeader = page.locator('h1:has-text("Examination Submitted Successfully")');
        await successHeader.waitFor({ state: 'visible', timeout: 8000 });
        expect(await successHeader.isVisible()).toBe(true);

        const statusBadge = page.locator('text=Manually Submitted');
        await statusBadge.waitFor({ state: 'visible', timeout: 8000 });
        expect(await statusBadge.isVisible()).toBe(true);

        // -------------------------------------------------------------
        // Step 17: Immutability Verification in PostgreSQL
        // -------------------------------------------------------------
        const finalAttemptDb = await pool.query<{
          status: ExamAttemptStatus;
          submitted_at: Date;
        }>(`SELECT status, submitted_at FROM exam_attempts WHERE id = $1;`, [activeAttemptId]);
        expect(finalAttemptDb.rows[0].status).toBe(ExamAttemptStatus.SUBMITTED);
        expect(finalAttemptDb.rows[0].submitted_at).not.toBeNull();

        // Verify audit log has ATTEMPT_SUBMITTED event
        const auditLogDb = await pool.query(
          `SELECT action, diff_payload FROM audit_logs WHERE target_id = $1 AND diff_payload->>'event' = 'ATTEMPT_SUBMITTED';`,
          [activeAttemptId]
        );
        expect(auditLogDb.rows.length).toBeGreaterThanOrEqual(1);

        // Re-navigating to the taking page directly should cleanly redirect or show concluded error
        await page.goto(`${baseUrl}/student/exams/${examId}/attempt/${activeAttemptId}`);
        await page.waitForURL(
          url => url.pathname.includes('/completion') || url.pathname.includes('/dashboard'),
          {
            timeout: 8000,
          }
        );
      } finally {
        await context.close().catch(() => {});
      }
    });

    it('Part 3 Scenario B: Automatic Auto-Submission on Exam Expiry in Live Browser', async () => {
      // 1. Assign student 2 to the published exam
      await pool.query(
        `INSERT INTO exam_assignments (exam_id, student_id, assigned_at) VALUES ($1, $2, NOW()) ON CONFLICT DO NOTHING;`,
        [examId, student2Id]
      );

      const contextB = await browser.newContext();
      const pageB = await contextB.newPage();

      try {
        // 2. Student 2 logs in with clean session
        await pageB.goto(`${baseUrl}/login`);
        await pageB.waitForSelector('form[aria-label="Sign In Form"]');
        await pageB.fill('input[type="email"]', student2Email);
        await pageB.fill('input[type="password"]', testPassword);
        await pageB.click('button[type="submit"]');

        await pageB.waitForURL(url => !url.pathname.includes('/login'), { timeout: 10000 });

        // 3. Start attempt
        await pageB.goto(`${baseUrl}/student/exams/${examId}/instructions`);
        await pageB.waitForSelector('button:has-text("Start Examination Attempt")');
        await pageB.click('button:has-text("Start Examination Attempt")');

        await pageB.waitForSelector('button:has-text("Yes, Begin Examination")');
        await pageB.click('button:has-text("Yes, Begin Examination")');

        await pageB.waitForURL(url => url.pathname.includes(`/student/exams/${examId}/attempt/`), {
          timeout: 10000,
        });

        const attemptUrl = pageB.url();
        const attemptIdMatch = attemptUrl.match(/attempt\/([a-f0-9-]+)/);
        const stu2AttemptId = attemptIdMatch![1];

        // Answer Question 1
        await pageB.locator('label:has-text("4 (Four)")').click();
        await pageB.waitForSelector('.autosave-indicator:has-text("All Answers Saved")', {
          timeout: 8000,
        });

        // 4. Simulate deadline expiration by updating started_at & expires_at in PostgreSQL
        await pool.query(
          `UPDATE exam_attempts SET started_at = NOW() - INTERVAL '30 minutes', expires_at = NOW() - INTERVAL '15 minutes' WHERE id = $1;`,
          [stu2AttemptId]
        );

        // 5. Trigger next page interaction or reload to enforce authoritative expiry
        await pageB.reload();

        // The backend detects expiry on read/autosave, marks attempt AUTO_SUBMITTED,
        // and frontend redirects directly to completion page with Concluded message
        await pageB.waitForURL(url => url.pathname.includes('/completion'), { timeout: 10000 });

        const concludedHeader = pageB.locator('h1:has-text("Examination Concluded")');
        await concludedHeader.waitFor({ state: 'visible', timeout: 8000 });
        expect(await concludedHeader.isVisible()).toBe(true);

        const expiredStatus = pageB.locator('text=Auto-Submitted (Expired)');
        await expiredStatus.waitFor({ state: 'visible', timeout: 8000 });
        expect(await expiredStatus.isVisible()).toBe(true);

        // 6. Verify PostgreSQL state
        const autoSubDb = await pool.query<{ status: ExamAttemptStatus }>(
          `SELECT status FROM exam_attempts WHERE id = $1;`,
          [stu2AttemptId]
        );
        expect(autoSubDb.rows[0].status).toBe(ExamAttemptStatus.AUTO_SUBMITTED);
      } finally {
        await contextB.close().catch(() => {});
      }
    });
  }
);
