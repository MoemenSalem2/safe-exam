import React from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../features/auth/useAuth.js';
import { Card } from '../../components/common/Card.js';
import { Icon } from '../../components/common/Icon.js';

export const LandingPage: React.FC = () => {
  const { status, user } = useAuth();

  return (
    <div className="landing-page">
      <section className="landing-hero">
        <div>
          <h1 className="landing-title">
            Academic Examinations Built for Integrity and Calm Delivery
          </h1>
          <p className="landing-lead">
            SafeExam supports university course assessments from authoring and student enrollment
            through timed delivery, automated and manual grading, and evidence-backed integrity
            review.
          </p>

          <div className="landing-actions">
            {status === 'authenticated' && user ? (
              <Link to="/app" className="btn btn-primary btn-lg">
                Open Your Workspace
              </Link>
            ) : (
              <>
                <Link to="/login" className="btn btn-primary btn-lg">
                  Sign In to Examination
                </Link>
                <Link to="/register" className="btn btn-secondary btn-lg">
                  Create Student Account
                </Link>
              </>
            )}
          </div>
        </div>

        <aside className="landing-panel" aria-label="Core Examination Capabilities">
          <h2 className="landing-panel-title">Platform Capabilities</h2>
          <ul className="landing-checklist">
            <li>
              <Icon name="clock" size={18} />
              <span>
                Server-authoritative examination timers with continuous answer autosave and reload
                recovery.
              </span>
            </li>
            <li>
              <Icon name="shield" size={18} />
              <span>
                Multi-factor authentication using RFC 6238 TOTP authenticators and single-use
                recovery codes.
              </span>
            </li>
            <li>
              <Icon name="check" size={18} />
              <span>
                Objective auto-grading paired with instructor rubric review and controlled result
                publication.
              </span>
            </li>
            <li>
              <Icon name="lock" size={18} />
              <span>
                Tamper-evident audit logs and human-reviewed behavioral telemetry with explicit
                disclaimer context.
              </span>
            </li>
          </ul>
        </aside>
      </section>

      <section className="landing-roles-grid" aria-label="Role Workflows">
        <Card
          title="For Students"
          subtitle="Focused examination workspace with clear submission safeguards"
        >
          <p
            style={{
              color: 'var(--color-text-secondary)',
              fontSize: 'var(--font-size-sm)',
              marginBottom: 'var(--space-4)',
            }}
          >
            View assigned assessments, confirm timing and integrity rules before starting, track
            saved answers question by question, and review released grades and feedback.
          </p>
          <Link to="/login" className="btn btn-outline btn-sm">
            Student Sign In
          </Link>
        </Card>

        <Card
          title="For Faculty &amp; Administrators"
          subtitle="Authoring, grading, integrity investigation, and governance"
        >
          <p
            style={{
              color: 'var(--color-text-secondary)',
              fontSize: 'var(--font-size-sm)',
              marginBottom: 'var(--space-4)',
            }}
          >
            Build four question types, manage course enrollments, grade written responses, inspect
            attempt timelines, and verify audit log integrity.
          </p>
          <Link to="/health" className="btn btn-secondary btn-sm">
            Check System Status
          </Link>
        </Card>
      </section>
    </div>
  );
};
