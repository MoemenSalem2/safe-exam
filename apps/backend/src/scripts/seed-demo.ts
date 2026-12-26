import crypto from 'node:crypto';
import argon2 from 'argon2';
import type { PoolClient } from 'pg';
import { Role } from '@safe-exam/shared';
import { migrationPool, closeDatabasePool } from '../config/database.js';

interface DemoUserSpec {
  email: string;
  firstName: string;
  lastName: string;
  role: Role;
}

const DEMO_EXAM_TITLE = 'SafeExam Portfolio Walkthrough: Systems & Security Fundamentals';

const DEMO_USERS: readonly DemoUserSpec[] = [
  {
    email: 'admin@demo.safeexam.local',
    firstName: 'Alex',
    lastName: 'Demo-Admin',
    role: Role.ADMINISTRATOR,
  },
  {
    email: 'instructor@demo.safeexam.local',
    firstName: 'Dr. Jordan',
    lastName: 'Demo-Instructor',
    role: Role.INSTRUCTOR,
  },
  {
    email: 'student@demo.safeexam.local',
    firstName: 'Sam',
    lastName: 'Demo-Student',
    role: Role.STUDENT,
  },
  {
    email: 'student-graded@demo.safeexam.local',
    firstName: 'Taylor',
    lastName: 'Demo-Graded',
    role: Role.STUDENT,
  },
];

/**
 * Resolves the password applied to all synthetic demo accounts.
 * Requires explicit DEMO_PASSWORD (>= 12 chars) or `--generate-password` outside production.
 */
function resolveDemoPassword(argv: string[]): { password: string; generated: boolean } {
  const isProduction = process.env.NODE_ENV === 'production';
  if (isProduction && process.env.ALLOW_DEMO_SEED_IN_PRODUCTION !== 'true') {
    throw new Error(
      'Refusing to seed synthetic demo data when NODE_ENV=production unless ALLOW_DEMO_SEED_IN_PRODUCTION=true.'
    );
  }

  const configured = (process.env.DEMO_PASSWORD || '').trim();
  if (configured) {
    if (configured.length < 12) {
      throw new Error('DEMO_PASSWORD must be at least 12 characters long.');
    }
    return { password: configured, generated: false };
  }

  if (argv.includes('--generate-password')) {
    return { password: `Demo!${crypto.randomBytes(9).toString('base64url')}7a`, generated: true };
  }

  throw new Error(
    'Provide DEMO_PASSWORD (>= 12 characters) or pass --generate-password for ephemeral synthetic demo accounts.'
  );
}

/**
 * Creates or updates a synthetic demo user and ensures its RBAC role assignment.
 */
async function upsertDemoUser(
  client: PoolClient,
  spec: DemoUserSpec,
  passwordHash: string
): Promise<string> {
  const existing = await client.query<{ id: string }>(`SELECT id FROM users WHERE email = $1;`, [
    spec.email,
  ]);

  let userId: string;
  if (existing.rows.length > 0) {
    userId = existing.rows[0].id;
    await client.query(
      `UPDATE users
       SET password_hash = $2,
           first_name = $3,
           last_name = $4,
           is_active = TRUE,
           mfa_enabled = FALSE,
           mfa_secret = NULL,
           mfa_pending_secret = NULL,
           mfa_pending_expires_at = NULL,
           token_version = token_version + 1,
           updated_at = NOW()
       WHERE id = $1;`,
      [userId, passwordHash, spec.firstName, spec.lastName]
    );
  } else {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, first_name, last_name, is_active, mfa_enabled)
       VALUES ($1, $2, $3, $4, TRUE, FALSE)
       RETURNING id;`,
      [spec.email, passwordHash, spec.firstName, spec.lastName]
    );
    userId = inserted.rows[0].id;
  }

  if (spec.role === Role.STUDENT) {
    await client.query('SELECT assign_student_role($1);', [userId]);
  } else {
    await client.query('SELECT assign_privileged_role($1, $2);', [userId, spec.role]);
  }

  return userId;
}

/**
 * Inserts a question and its options, returning created option IDs grouped cleanly for answer seeding.
 */
async function createQuestionWithOptions(
  client: PoolClient,
  examId: string,
  spec: {
    order: number;
    text: string;
    type: 'SINGLE_CHOICE' | 'MULTIPLE_CHOICE' | 'TRUE_FALSE' | 'WRITTEN_RESPONSE';
    points: number;
    rubric?: string;
    maxAnswerLength?: number;
    responseInstructions?: string;
    options?: Array<{ text: string; isCorrect: boolean }>;
  }
): Promise<{ questionId: string; correctOptionIds: string[]; wrongOptionIds: string[] }> {
  const qRes = await client.query<{ id: string }>(
    `INSERT INTO questions (
       exam_id, question_order, question_text, question_type, points,
       grading_rubric, max_answer_length, response_instructions
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id;`,
    [
      examId,
      spec.order,
      spec.text,
      spec.type,
      spec.points,
      spec.rubric ?? null,
      spec.maxAnswerLength ?? null,
      spec.responseInstructions ?? null,
    ]
  );

  const questionId = qRes.rows[0].id;
  const correctOptionIds: string[] = [];
  const wrongOptionIds: string[] = [];

  for (const [idx, opt] of (spec.options ?? []).entries()) {
    const oRes = await client.query<{ id: string }>(
      `INSERT INTO answer_options (question_id, option_order, option_text, is_correct)
       VALUES ($1, $2, $3, $4)
       RETURNING id;`,
      [questionId, idx + 1, opt.text, opt.isCorrect]
    );
    if (opt.isCorrect) {
      correctOptionIds.push(oRes.rows[0].id);
    } else {
      wrongOptionIds.push(oRes.rows[0].id);
    }
  }

  return { questionId, correctOptionIds, wrongOptionIds };
}

/**
 * Seeds a non-camera synthetic portfolio demonstration dataset idempotently.
 */
async function seedDemo(): Promise<void> {
  const { password, generated } = resolveDemoPassword(process.argv.slice(2));

  const passwordHash = await argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 4,
  });

  const client = await migrationPool.connect();
  try {
    await client.query('BEGIN');

    const userIds = new Map<string, string>();
    for (const user of DEMO_USERS) {
      const id = await upsertDemoUser(client, user, passwordHash);
      userIds.set(user.email, id);
    }

    const instructorId = userIds.get('instructor@demo.safeexam.local')!;
    const studentReadyId = userIds.get('student@demo.safeexam.local')!;
    const studentGradedId = userIds.get('student-graded@demo.safeexam.local')!;

    const existingExam = await client.query<{ id: string }>(
      `SELECT id FROM exams WHERE instructor_id = $1 AND title = $2 LIMIT 1;`,
      [instructorId, DEMO_EXAM_TITLE]
    );

    let examId: string;
    let createdExam = false;

    if (existingExam.rows.length > 0) {
      examId = existingExam.rows[0].id;
      await client.query(
        `UPDATE exams
         SET start_window = NOW() - INTERVAL '1 hour',
             end_window = NOW() + INTERVAL '30 days',
             is_published = TRUE,
             require_recording = FALSE,
             require_face_detection = FALSE,
             allow_solution_review = TRUE,
             updated_at = NOW()
         WHERE id = $1;`,
        [examId]
      );
    } else {
      createdExam = true;
      const examInsert = await client.query<{ id: string }>(
        `INSERT INTO exams (
           instructor_id, title, description, duration_minutes, passing_score, max_attempts,
           start_window, end_window, is_published, require_recording, require_face_detection,
           allow_solution_review, results_published_at, results_published_by
         )
         VALUES (
           $1, $2, $3, 45, 50.00, 2,
           NOW() - INTERVAL '1 hour', NOW() + INTERVAL '30 days', TRUE, FALSE, FALSE,
           TRUE, NOW(), $1
         )
         RETURNING id;`,
        [
          instructorId,
          DEMO_EXAM_TITLE,
          'Synthetic portfolio demonstration exam covering all four supported question types with recording/camera disabled.',
        ]
      );
      examId = examInsert.rows[0].id;

      const q1 = await createQuestionWithOptions(client, examId, {
        order: 1,
        type: 'SINGLE_CHOICE',
        points: 5,
        text: 'Which PostgreSQL attribute prevents the SafeExam application runtime role from bypassing row ownership or schema limits?',
        options: [
          {
            text: 'NOSUPERUSER, NOBYPASSRLS, and explicit least-privilege grants',
            isCorrect: true,
          },
          {
            text: 'Storing database superuser credentials in frontend session storage',
            isCorrect: false,
          },
          { text: 'Granting ALL PRIVILEGES WITH GRANT OPTION to PUBLIC', isCorrect: false },
          {
            text: 'Disabling schema migrations and running ad-hoc DDL from controllers',
            isCorrect: false,
          },
        ],
      });

      const q2 = await createQuestionWithOptions(client, examId, {
        order: 2,
        type: 'MULTIPLE_CHOICE',
        points: 10,
        text: 'Select all reliability and security mechanisms enforced by SafeExam during a standard examination attempt.',
        options: [
          { text: 'Server-authoritative attempt expiry and deadline enforcement', isCorrect: true },
          { text: 'Optimistic revision versioning on answer autosave updates', isCorrect: true },
          { text: 'Automatic covert webcam upload without consent', isCorrect: false },
          { text: 'Plaintext password comparison in application memory', isCorrect: false },
        ],
      });

      const q3 = await createQuestionWithOptions(client, examId, {
        order: 3,
        type: 'TRUE_FALSE',
        points: 5,
        text: 'True or False: SafeExam requests webcam and microphone permissions automatically on non-proctored examinations while the institutional privacy gate is locked.',
        options: [
          { text: 'True', isCorrect: false },
          { text: 'False', isCorrect: true },
        ],
      });

      const q4 = await createQuestionWithOptions(client, examId, {
        order: 4,
        type: 'WRITTEN_RESPONSE',
        points: 10,
        text: 'Explain how server-authoritative timers and answer revision control protect examination integrity during brief network disconnects.',
        rubric:
          'Award full points for mentioning server-side deadline authority (prevents client clock tampering) and optimistic revision conflict checks (prevents stale overwrites).',
        maxAnswerLength: 4000,
        responseInstructions: 'Provide a concise 2-4 sentence architectural explanation.',
      });

      for (const sid of [studentReadyId, studentGradedId]) {
        await client.query(
          `INSERT INTO exam_assignments (exam_id, student_id)
           VALUES ($1, $2)
           ON CONFLICT (exam_id, student_id) DO NOTHING;`,
          [examId, sid]
        );
      }

      // Seed one completed & graded sample attempt so gradebook and student results work immediately.
      const gradedAttempt = await client.query<{ id: string }>(
        `INSERT INTO exam_attempts (
           exam_id, student_id, attempt_number, status, started_at, expires_at, submitted_at,
           total_score, max_possible_score, auto_graded_score, manual_graded_score,
           percentage_score, is_passed, grading_status, grading_completed_at, graded_by,
           is_result_published, result_published_at, result_published_by, ip_address, user_agent
         )
         VALUES (
           $1, $2, 1, 'SUBMITTED', NOW() - INTERVAL '25 minutes', NOW() + INTERVAL '20 minutes',
           NOW() - INTERVAL '10 minutes', 28.00, 30.00, 20.00, 8.00,
           93.33, TRUE, 'GRADED', NOW() - INTERVAL '5 minutes', $3,
           TRUE, NOW() - INTERVAL '5 minutes', $3, '127.0.0.1', 'SafeExam-Portfolio-Seeder/1.0'
         )
         RETURNING id;`,
        [examId, studentGradedId, instructorId]
      );
      const gradedAttemptId = gradedAttempt.rows[0].id;

      await client.query(
        `INSERT INTO attempt_answers (
           attempt_id, question_id, selected_options, text_answer, is_correct,
           awarded_points, grading_status, grader_id, grader_feedback, graded_at
         )
         VALUES
           ($1, $2, $3::jsonb, NULL, TRUE, 5.00, 'AUTO_GRADED', NULL, NULL, NOW() - INTERVAL '10 minutes'),
           ($1, $4, $5::jsonb, NULL, TRUE, 10.00, 'AUTO_GRADED', NULL, NULL, NOW() - INTERVAL '10 minutes'),
           ($1, $6, $7::jsonb, NULL, TRUE, 5.00, 'AUTO_GRADED', NULL, NULL, NOW() - INTERVAL '10 minutes'),
           ($1, $8, '[]'::jsonb, $9, NULL, 8.00, 'GRADED', $10, $11, NOW() - INTERVAL '5 minutes');`,
        [
          gradedAttemptId,
          q1.questionId,
          JSON.stringify(q1.correctOptionIds),
          q2.questionId,
          JSON.stringify(q2.correctOptionIds),
          q3.questionId,
          JSON.stringify(q3.correctOptionIds),
          q4.questionId,
          'Because expires_at is computed and enforced on PostgreSQL/Express, manipulating local browser clocks cannot extend time. Optimistic answer version checks ensure replayed retries after brief disconnects cannot silently clobber newer saved answers.',
          instructorId,
          'Strong concise explanation covering both server deadline authority and optimistic revision concurrency.',
        ]
      );

      await client.query(
        `INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
         VALUES ($1::uuid, 'EXAM', $2::text, 'PUBLISH', $3::jsonb, '127.0.0.1');`,
        [
          instructorId,
          examId,
          JSON.stringify({
            event: 'DEMO_PORTFOLIO_DATASET_SEEDED',
            exam_title: DEMO_EXAM_TITLE,
            require_recording: false,
            synthetic: true,
          }),
        ]
      );
    }

    await client.query('COMMIT');

    // eslint-disable-next-line no-console
    console.log(
      `Portfolio demo dataset ${createdExam ? 'created' : 'verified/refreshed'} cleanly (examId: ${examId}).`
    );
    // eslint-disable-next-line no-console
    console.log('Synthetic demo accounts (no real student data, recording gate locked):');
    for (const user of DEMO_USERS) {
      // eslint-disable-next-line no-console
      console.log(`  - ${user.role}: ${user.email}`);
    }
    if (generated) {
      // eslint-disable-next-line no-console
      console.log(`Ephemeral password generated for this run: ${password}`);
    } else {
      // eslint-disable-next-line no-console
      console.log('Password set from DEMO_PASSWORD environment variable.');
    }
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

seedDemo()
  .then(async () => {
    await closeDatabasePool();
    process.exit(0);
  })
  .catch(async err => {
    // eslint-disable-next-line no-console
    console.error('Demo seeding failed:', err instanceof Error ? err.message : err);
    await closeDatabasePool();
    process.exit(1);
  });
