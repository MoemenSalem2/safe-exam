import React from 'react';
import { Link } from 'react-router-dom';

export const HomePage: React.FC = () => {
  return (
    <div>
      <div className="card">
        <h1 style={{ fontSize: '1.75rem', marginBottom: '0.75rem' }}>
          Secure Smart Examination Platform
        </h1>
        <p style={{ color: 'var(--text-muted)', marginBottom: '1.25rem' }}>
          Phase 3.0 project foundation, monorepo workspaces, and development scaffolding
          established. Application business logic (Student/Instructor flows, Authentication, Risk
          Engine, Video Ingestion) will be enabled in sequential subsequent subphases according to
          the approved roadmap.
        </p>
        <Link to="/health" className="btn">
          Check System Health & Connectivity
        </Link>
      </div>

      <div className="card">
        <h2 style={{ fontSize: '1.25rem', marginBottom: '1rem' }}>
          Architectural Boundaries & Status
        </h2>
        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
          <thead>
            <tr style={{ borderBottom: '2px solid var(--border-color)' }}>
              <th style={{ padding: '0.5rem 0' }}>Module / Component</th>
              <th style={{ padding: '0.5rem 0' }}>Status</th>
              <th style={{ padding: '0.5rem 0' }}>Target Phase</th>
            </tr>
          </thead>
          <tbody>
            <tr style={{ borderBottom: '1px solid var(--border-color)' }}>
              <td style={{ padding: '0.5rem 0' }}>Monorepo & Scaffolding</td>
              <td style={{ padding: '0.5rem 0' }}>
                <span className="badge badge-success">Completed</span>
              </td>
              <td style={{ padding: '0.5rem 0' }}>Phase 3.0</td>
            </tr>
            <tr style={{ borderBottom: '1px solid var(--border-color)' }}>
              <td style={{ padding: '0.5rem 0' }}>Authentication & RBAC</td>
              <td style={{ padding: '0.5rem 0' }}>
                <span className="badge badge-warning">Planned</span>
              </td>
              <td style={{ padding: '0.5rem 0' }}>Phase 3.1</td>
            </tr>
            <tr style={{ borderBottom: '1px solid var(--border-color)' }}>
              <td style={{ padding: '0.5rem 0' }}>Exam Lifecycle & Question Engine</td>
              <td style={{ padding: '0.5rem 0' }}>
                <span className="badge badge-warning">Planned</span>
              </td>
              <td style={{ padding: '0.5rem 0' }}>Phase 3.2 / 4.0</td>
            </tr>
            <tr style={{ borderBottom: '1px solid var(--border-color)' }}>
              <td style={{ padding: '0.5rem 0' }}>Client Behavioral Telemetry</td>
              <td style={{ padding: '0.5rem 0' }}>
                <span className="badge badge-warning">Planned</span>
              </td>
              <td style={{ padding: '0.5rem 0' }}>Phase 5.0</td>
            </tr>
            <tr style={{ borderBottom: '1px solid var(--border-color)' }}>
              <td style={{ padding: '0.5rem 0' }}>Media Ingestion & Stream Proxy</td>
              <td style={{ padding: '0.5rem 0' }}>
                <span className="badge badge-warning">Planned</span>
              </td>
              <td style={{ padding: '0.5rem 0' }}>Phase 6.5</td>
            </tr>
            <tr>
              <td style={{ padding: '0.5rem 0' }}>Mathematical Risk Scoring Engine</td>
              <td style={{ padding: '0.5rem 0' }}>
                <span className="badge badge-warning">Planned</span>
              </td>
              <td style={{ padding: '0.5rem 0' }}>Phase 7.0</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
};
