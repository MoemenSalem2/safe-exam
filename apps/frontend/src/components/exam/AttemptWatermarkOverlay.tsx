import React from 'react';

interface AttemptWatermarkOverlayProps {
  studentId: string;
  attemptId: string;
  examId: string;
}

/**
 * Non-intrusive student-specific dynamic examination overlay watermark.
 * Visual deterrent only; pointer-events disabled and contrast preserved for readability.
 */
export const AttemptWatermarkOverlay: React.FC<AttemptWatermarkOverlayProps> = ({
  studentId,
  attemptId,
  examId,
}) => {
  const shortStudent = studentId.slice(0, 8).toUpperCase();
  const shortAttempt = attemptId.slice(0, 8).toUpperCase();
  const shortExam = examId.slice(0, 6).toUpperCase();
  const dateStamp = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  const watermarkText = `SAFEEXAM ${shortExam} | STU-${shortStudent} | ATT-${shortAttempt} | ${dateStamp}`;

  return (
    <div
      aria-hidden="true"
      data-testid="attempt-watermark-overlay"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 15,
        pointerEvents: 'none',
        userSelect: 'none',
        overflow: 'hidden',
        opacity: 0.065,
        display: 'grid',
        gridTemplateColumns: 'repeat(3, minmax(240px, 1fr))',
        gap: '4rem',
        padding: '3rem',
        alignContent: 'space-around',
      }}
    >
      {Array.from({ length: 9 }).map((_, idx) => (
        <div
          key={idx}
          style={{
            transform: 'rotate(-24deg)',
            fontFamily: 'var(--font-mono, monospace)',
            fontSize: '0.75rem',
            fontWeight: 700,
            letterSpacing: '0.06em',
            color: 'var(--color-text-primary)',
            whiteSpace: 'nowrap',
            textAlign: 'center',
          }}
        >
          {watermarkText}
        </div>
      ))}
    </div>
  );
};
