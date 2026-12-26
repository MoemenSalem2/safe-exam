import React, { useEffect, useState, useCallback } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { api, ApiClientError } from '../../services/api.js';
import {
  CsvImportResult,
  ExamEntity,
  ExamAssignmentEntity,
  EligibleStudent,
  ExamStatus,
} from '@safe-exam/shared';
import { Card } from '../../components/common/Card.js';
import { Button } from '../../components/common/Button.js';
import { Input } from '../../components/common/Input.js';
import { Badge } from '../../components/common/Badge.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';
import { Modal } from '../../components/common/Modal.js';

export const StudentAssignmentPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [exam, setExam] = useState<ExamEntity | null>(null);
  const [assignments, setAssignments] = useState<ExamAssignmentEntity[]>([]);
  const [students, setStudents] = useState<EligibleStudent[]>([]);
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);

  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Bulk Roster Import Modal State
  const [isRosterModalOpen, setIsRosterModalOpen] = useState(false);
  const [rosterFormat, setRosterFormat] = useState<'csv' | 'json'>('csv');
  const [rosterContent, setRosterContent] = useState('');
  const [rosterPreview, setRosterPreview] = useState<CsvImportResult | null>(null);
  const [rosterLoading, setRosterLoading] = useState(false);
  const [rosterError, setRosterError] = useState<string | null>(null);

  const handleRosterFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.name.toLowerCase().endsWith('.json')) {
      setRosterFormat('json');
    } else if (file.name.toLowerCase().endsWith('.csv')) {
      setRosterFormat('csv');
    }
    const text = await file.text();
    setRosterContent(text);
    setRosterPreview(null);
    setRosterError(null);
  };

  const handleRosterImport = async (dryRun: boolean) => {
    if (!id || !rosterContent.trim() || rosterLoading) return;
    setRosterLoading(true);
    setRosterError(null);
    try {
      const result = await api.importRosterBulk(
        id,
        { format: rosterFormat, content: rosterContent },
        dryRun
      );
      setRosterPreview(result);
      if (!dryRun) {
        setActionSuccess(
          `Enrolled ${result.imported_count} student(s) (${result.skipped_count} already enrolled).`
        );
        setIsRosterModalOpen(false);
        setRosterContent('');
        setRosterPreview(null);
        await loadData();
      }
    } catch (err) {
      setRosterError(err instanceof ApiClientError ? err.message : 'Roster import failed.');
    } finally {
      setRosterLoading(false);
    }
  };

  // Debounce student search
  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(searchQuery);
    }, 300);
    return () => clearTimeout(handler);
  }, [searchQuery]);

  const loadData = useCallback(async () => {
    if (!id) return;
    try {
      setLoading(true);
      setError(null);

      const [examData, assignRes, studentsRes] = await Promise.all([
        api.getExam(id),
        api.getExamAssignments(id),
        api.getEligibleStudents(debouncedSearch, 1, 100),
      ]);

      setExam(examData);
      setAssignments(assignRes.assignments);
      setStudents(studentsRes.students);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to load student assignments.');
      }
    } finally {
      setLoading(false);
    }
  }, [id, debouncedSearch]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      const assignedSet = new Set(assignments.map(a => a.student_id));
      const unassignedIds = students.filter(s => !assignedSet.has(s.id)).map(s => s.id);
      setSelectedStudentIds(unassignedIds);
    } else {
      setSelectedStudentIds([]);
    }
  };

  const handleToggleStudent = (studentId: string) => {
    setSelectedStudentIds(prev =>
      prev.includes(studentId) ? prev.filter(x => x !== studentId) : [...prev, studentId]
    );
  };

  const handleAssignStudents = async () => {
    if (!id || selectedStudentIds.length === 0) return;
    try {
      setSubmitting(true);
      setError(null);
      const res = await api.assignStudents(id, selectedStudentIds);
      setActionSuccess(
        `Successfully enrolled ${res.assigned_count} student(s) into this examination.`
      );
      setSelectedStudentIds([]);
      await loadData();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to assign students.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemoveAssignment = async (studentId: string, studentName: string) => {
    if (!id) return;
    try {
      setError(null);
      await api.removeAssignment(id, studentId);
      setActionSuccess(`Removed assignment for student "${studentName}".`);
      await loadData();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to remove student assignment.');
      }
    }
  };

  if (loading) {
    return <LoadingSpinner label="Loading student enrollment..." fullScreen />;
  }

  const assignedStudentIdSet = new Set(assignments.map(a => a.student_id));
  const availableStudents = students.filter(s => !assignedStudentIdSet.has(s.id));

  return (
    <div className="student-assignment-page" style={{ maxWidth: '1000px', margin: '0 auto' }}>
      <div className="page-header">
        <div>
          <div style={{ marginBottom: 'var(--space-2)' }}>
            <Link
              to="/instructor/exams"
              style={{
                color: 'var(--color-primary)',
                textDecoration: 'none',
                fontSize: 'var(--font-size-sm)',
              }}
            >
              &larr; Back to Examination List
            </Link>
          </div>
          <h1 className="page-title">Student Enrollment & Assignments</h1>
          <p className="page-subtitle">
            Exam: <strong>{exam?.title}</strong> &bull; Status:{' '}
            <Badge variant="primary">{exam?.status}</Badge>
          </p>
        </div>

        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setRosterError(null);
              setRosterPreview(null);
              setIsRosterModalOpen(true);
            }}
          >
            Import Roster
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => navigate(`/instructor/exams/${id}/questions`)}
          >
            &larr; Questions
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => navigate(`/instructor/exams/${id}/preview`)}
          >
            Preview Exam &rarr;
          </Button>
        </div>
      </div>

      {actionSuccess && (
        <Alert
          variant="success"
          title="Success"
          dismissible
          onDismiss={() => setActionSuccess(null)}
        >
          {actionSuccess}
        </Alert>
      )}

      {error && (
        <Alert variant="danger" title="Error" dismissible onDismiss={() => setError(null)}>
          {error}
        </Alert>
      )}

      {/* Grid: Left = Assigned, Right = Search & Enroll */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(400px, 100%), 1fr))',
          gap: 'var(--space-6)',
        }}
      >
        {/* Left Column: Currently Enrolled */}
        <Card
          title={`Enrolled Students (${assignments.length})`}
          subtitle="Students authorized to sit for this examination"
        >
          {assignments.length === 0 ? (
            <div
              style={{
                textAlign: 'center',
                padding: 'var(--space-6)',
                color: 'var(--color-text-muted)',
              }}
            >
              No students are currently enrolled in this examination.
            </div>
          ) : (
            <div style={{ maxHeight: '500px', overflowY: 'auto' }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Student Name</th>
                    <th>Email</th>
                    <th style={{ textAlign: 'right' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {assignments.map(a => (
                    <tr key={a.id}>
                      <td>
                        <strong>
                          {a.first_name} {a.last_name}
                        </strong>
                      </td>
                      <td
                        style={{
                          fontSize: 'var(--font-size-xs)',
                          color: 'var(--color-text-secondary)',
                        }}
                      >
                        {a.email}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={exam?.status === ExamStatus.CLOSED}
                          onClick={() =>
                            handleRemoveAssignment(a.student_id, `${a.first_name} ${a.last_name}`)
                          }
                        >
                          Remove
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        {/* Right Column: Search & Enroll */}
        <Card title="Search & Enroll Students" subtitle="Select eligible active students to assign">
          <div style={{ marginBottom: 'var(--space-4)' }}>
            <Input
              label="Search Students"
              placeholder="Search by name or student email..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
            />
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: 'var(--space-3)',
            }}
          >
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 'var(--space-2)',
                fontSize: 'var(--font-size-sm)',
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={
                  availableStudents.length > 0 &&
                  selectedStudentIds.length === availableStudents.length
                }
                onChange={e => handleSelectAll(e.target.checked)}
                disabled={availableStudents.length === 0}
              />
              <span>Select All Unenrolled ({availableStudents.length})</span>
            </label>

            <Button
              variant="primary"
              size="sm"
              disabled={selectedStudentIds.length === 0}
              isLoading={submitting}
              onClick={handleAssignStudents}
            >
              Enroll Selected ({selectedStudentIds.length})
            </Button>
          </div>

          <div
            style={{
              maxHeight: '420px',
              overflowY: 'auto',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            {availableStudents.length === 0 ? (
              <p
                style={{
                  textAlign: 'center',
                  padding: 'var(--space-4)',
                  color: 'var(--color-text-muted)',
                }}
              >
                {students.length === 0
                  ? 'No eligible students found.'
                  : 'All matched students are already enrolled.'}
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                {availableStudents.map(student => {
                  const isSelected = selectedStudentIds.includes(student.id);
                  return (
                    <label
                      key={student.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 'var(--space-3)',
                        padding: 'var(--space-2) var(--space-3)',
                        borderBottom: '1px solid var(--color-border)',
                        background: isSelected ? 'var(--color-primary-light)' : 'transparent',
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => handleToggleStudent(student.id)}
                      />
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 'var(--font-size-sm)', fontWeight: 600 }}>
                          {student.first_name} {student.last_name}
                        </div>
                        <div
                          style={{
                            fontSize: 'var(--font-size-xs)',
                            color: 'var(--color-text-secondary)',
                          }}
                        >
                          {student.email}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        </Card>
      </div>

      <Modal
        isOpen={isRosterModalOpen}
        onClose={() => {
          if (!rosterLoading) setIsRosterModalOpen(false);
        }}
        title="Import Student Roster (CSV / JSON)"
        description="Preview matches existing active STUDENT accounts before enrolling them."
        maxWidth="680px"
        closeOnBackdrop={!rosterLoading}
        footer={
          <>
            <Button
              variant="outline"
              disabled={rosterLoading}
              onClick={() => setIsRosterModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="secondary"
              disabled={rosterLoading || !rosterContent.trim()}
              isLoading={rosterLoading}
              onClick={() => void handleRosterImport(true)}
            >
              Preview Roster
            </Button>
            <Button
              variant="primary"
              disabled={rosterLoading || !rosterPreview || rosterPreview.imported_count === 0}
              isLoading={rosterLoading}
              onClick={() => void handleRosterImport(false)}
            >
              Enroll Matched Students
            </Button>
          </>
        }
      >
        {rosterError && (
          <Alert variant="danger" title="Roster Import Error">
            {rosterError}
          </Alert>
        )}

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))',
            gap: 'var(--space-3)',
            marginBottom: 'var(--space-3)',
          }}
        >
          <div className="input-group" style={{ marginBottom: 0 }}>
            <label htmlFor="roster-format" className="input-label">
              Format
            </label>
            <select
              id="roster-format"
              className="input-field"
              value={rosterFormat}
              onChange={e => {
                setRosterFormat(e.target.value as 'csv' | 'json');
                setRosterPreview(null);
              }}
            >
              <option value="csv">CSV</option>
              <option value="json">JSON</option>
            </select>
          </div>
          <div className="input-group" style={{ marginBottom: 0 }}>
            <label htmlFor="roster-file" className="input-label">
              Upload File (.csv or .json)
            </label>
            <input
              id="roster-file"
              type="file"
              accept=".csv,.json,text/csv,application/json"
              className="input-field"
              onChange={e => void handleRosterFileChange(e)}
            />
          </div>
        </div>

        <div className="input-group">
          <label htmlFor="roster-content" className="input-label">
            Student Emails ({rosterFormat === 'csv' ? 'email column' : 'JSON array of emails'})
          </label>
          <textarea
            id="roster-content"
            rows={5}
            className="input-field mono-value"
            placeholder={
              rosterFormat === 'csv'
                ? 'email\nstudent1@university.edu\nstudent2@university.edu'
                : '["student1@university.edu", "student2@university.edu"]'
            }
            value={rosterContent}
            onChange={e => {
              setRosterContent(e.target.value);
              setRosterPreview(null);
            }}
          />
        </div>

        {rosterPreview && (
          <div style={{ marginTop: 'var(--space-3)' }}>
            <Alert
              variant={rosterPreview.errors.length > 0 ? 'warning' : 'success'}
              title="Roster Preview"
            >
              Total rows: <strong>{rosterPreview.total_rows}</strong> | Matched / Ready:{' '}
              <strong>{rosterPreview.imported_count}</strong> | Already enrolled:{' '}
              <strong>{rosterPreview.skipped_count}</strong> | Errors:{' '}
              <strong>{rosterPreview.errors.length}</strong>
            </Alert>
            {rosterPreview.errors.length > 0 && (
              <div className="table-container" style={{ maxHeight: '160px', overflowY: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Row</th>
                      <th>Error</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rosterPreview.errors.map((err, i) => (
                      <tr key={`${err.row}-${i}`}>
                        <td className="tabular-nums">{err.row}</td>
                        <td>{err.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
};
