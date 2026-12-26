import React, { useEffect, useState, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { api, ApiClientError } from '../../services/api.js';
import {
  CameraDiagnosticState,
  ExamAttemptEntity,
  ExamAttemptStatus,
  PauseAttemptResponse,
  QuestionType,
  SubmissionReceipt,
  TelemetryEventType,
  AnswerVersionConflictDetails,
} from '@safe-exam/shared';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { Input } from '../../components/common/Input.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';
import { Icon } from '../../components/common/Icon.js';
import { Modal } from '../../components/common/Modal.js';
import { AttemptWatermarkOverlay } from '../../components/exam/AttemptWatermarkOverlay.js';
import { useAttemptTelemetry } from '../../features/telemetry/useAttemptTelemetry.js';
import { useCameraDiagnostics } from '../../features/proctoring/useCameraDiagnostics.js';
import { DiagnosticEvaluationResult } from '../../features/proctoring/cameraDiagnostics.js';

type AutosaveState = 'saved' | 'saving' | 'failed';
const DEFAULT_MAX_WRITTEN_ANSWER_LENGTH = 4000;

export const ExamTakingPage: React.FC = () => {
  const { examId, attemptId } = useParams<{ examId: string; attemptId: string }>();
  const navigate = useNavigate();

  const [attempt, setAttempt] = useState<ExamAttemptEntity | null>(null);
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [textAnswers, setTextAnswers] = useState<Record<string, string>>({});
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Authoritative countdown timer state (in seconds)
  const [secondsRemaining, setSecondsRemaining] = useState<number>(0);
  const expiresAtRef = useRef<Date | null>(null);

  // Autosave status state
  const [autosaveStatus, setAutosaveStatus] = useState<AutosaveState>('saved');
  const autosaveTimers = useRef<Record<string, NodeJS.Timeout>>({});
  const answerVersionsRef = useRef<Record<string, number>>({});
  const answersRef = useRef<Record<string, string[]>>({});
  const textAnswersRef = useRef<Record<string, string>>({});
  const isSavingRef = useRef<Record<string, boolean>>({});
  const queuedSaveRef = useRef<Record<string, { selectedOptions: string[]; textAnswer?: string }>>(
    {}
  );
  const executeAutosaveRef = useRef<
    ((qId: string, opts: string[], text?: string) => Promise<void>) | null
  >(null);
  const handleAutomaticExpiryRef = useRef<() => void>(() => {});
  const pendingRetries = useRef<
    Record<
      string,
      {
        questionId: string;
        selectedOptions: string[];
        textAnswer?: string;
        expectedVersion?: number;
        timestamp: string;
      }
    >
  >({});

  // Submission modal, technical incident pause, violation warning, and proctor lock state
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [technicalPauseInfo, setTechnicalPauseInfo] = useState<PauseAttemptResponse | null>(null);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [reconnectError, setReconnectError] = useState<string | null>(null);
  const [activeViolationWarning, setActiveViolationWarning] = useState<{
    type: string;
    title: string;
    description: string;
    timestamp: string;
    count: number;
  } | null>(null);
  const violationWarningCountRef = useRef<number>(0);
  const lastViolationTriggerRef = useRef<{ type: string; at: number } | null>(null);
  const lastAwayWarningShownRef = useRef<number>(0);
  const isLockingRef = useRef<boolean>(false);
  const [unlockCode, setUnlockCode] = useState('');
  const [showUnlockCode, setShowUnlockCode] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [isUnlocking, setIsUnlocking] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const [isFullscreenActive, setIsFullscreenActive] = useState<boolean>(
    typeof document !== 'undefined' ? Boolean(document.fullscreenElement) : false
  );

  const activeQuestionId = attempt?.questions?.[currentQuestionIndex]?.id;
  const telemetryEnabled = Boolean(
    attempt &&
    (attempt.status === ExamAttemptStatus.IN_PROGRESS ||
      attempt.status === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT) &&
    !isSubmitting
  );
  const cameraRequired = Boolean(attempt?.require_recording || attempt?.require_face_detection);

  const handleAttemptUnavailable = useCallback(() => {
    if (!attemptId || !examId) return;
    void api
      .getAttempt(attemptId)
      .then(latest => {
        if (
          latest.status === ExamAttemptStatus.SUBMITTED ||
          latest.status === ExamAttemptStatus.AUTO_SUBMITTED ||
          latest.status === ExamAttemptStatus.ABANDONED
        ) {
          pendingRetries.current = {};
          setAttempt(latest);
          navigate(`/student/exams/${examId}/attempt/${attemptId}/completion`, { replace: true });
        } else if (
          latest.status === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT ||
          latest.status === ExamAttemptStatus.LOCKED_PROCTOR_REVIEW
        ) {
          setAttempt(latest);
          setSecondsRemaining(latest.remaining_seconds_at_pause ?? latest.remaining_seconds);
        } else if (latest.status === ExamAttemptStatus.CANCELLED_BY_PROCTOR) {
          pendingRetries.current = {};
          setAttempt(latest);
        }
      })
      .catch(() => {});
  }, [attemptId, examId, navigate]);

  const showViolationWarning = useCallback((type: string, title: string, description: string) => {
    const now = Date.now();
    const prev = lastViolationTriggerRef.current;
    // Deduplicate back-to-back blur + visibilitychange for the same leave event
    if (
      prev &&
      now - prev.at < 600 &&
      ((prev.type === 'WINDOW_BLUR' && type === 'TAB_HIDDEN') ||
        (prev.type === 'TAB_HIDDEN' && type === 'WINDOW_BLUR') ||
        prev.type === type)
    ) {
      return;
    }
    lastViolationTriggerRef.current = { type, at: now };
    violationWarningCountRef.current += 1;
    setActiveViolationWarning({
      type,
      title,
      description,
      timestamp: new Date(now).toISOString(),
      count: violationWarningCountRef.current,
    });
  }, []);

  const triggerViolationLock = useCallback(
    async (violationType: string, reason: string) => {
      if (
        !attemptId ||
        !attempt?.lock_on_violation ||
        attempt.status !== ExamAttemptStatus.IN_PROGRESS ||
        isLockingRef.current
      ) {
        return;
      }
      isLockingRef.current = true;
      try {
        const res = await api.lockAttemptForViolation(attemptId, {
          violation_type: violationType,
          reason,
        });
        setSecondsRemaining(res.remaining_seconds_at_pause);
        setActiveViolationWarning(null);
        setUnlockError(null);
        setAttempt(prev =>
          prev
            ? {
                ...prev,
                status: ExamAttemptStatus.LOCKED_PROCTOR_REVIEW,
                lock_reason: res.lock_reason,
                locked_at: res.locked_at,
                violation_count: res.violation_count,
                remaining_seconds_at_pause: res.remaining_seconds_at_pause,
              }
            : prev
        );
      } catch (err) {
        setError(
          err instanceof ApiClientError
            ? err.message
            : 'Security violation detected. Attempt could not be locked automatically.'
        );
      } finally {
        isLockingRef.current = false;
      }
    },
    [attemptId, attempt?.lock_on_violation, attempt?.status]
  );

  const handleViolationEvent = useCallback(
    (eventType: string, metadata?: Record<string, unknown>) => {
      if (attempt?.status !== ExamAttemptStatus.IN_PROGRESS) return;

      if (eventType === TelemetryEventType.CLIPBOARD_COPY) {
        const reason = 'Copy attempt was blocked during the examination.';
        showViolationWarning(
          eventType,
          'Copy Blocked',
          'Copying examination content is prohibited. This attempt was blocked and recorded in your supervisor activity report.'
        );
        void triggerViolationLock(eventType, reason);
        return;
      }

      if (eventType === TelemetryEventType.CLIPBOARD_CUT) {
        const reason = 'Cut attempt was blocked during the examination.';
        showViolationWarning(
          eventType,
          'Cut Blocked',
          'Cutting examination content is prohibited. This attempt was blocked and recorded in your supervisor activity report.'
        );
        void triggerViolationLock(eventType, reason);
        return;
      }

      if (eventType === TelemetryEventType.CLIPBOARD_PASTE) {
        const reason = 'Paste attempt was blocked during the examination.';
        showViolationWarning(
          eventType,
          'Paste Blocked',
          'Pasting external content is prohibited. This attempt was blocked and recorded in your supervisor activity report.'
        );
        void triggerViolationLock(eventType, reason);
        return;
      }

      if (eventType === TelemetryEventType.KEYBOARD_SHORTCUT) {
        const shortcut = typeof metadata?.shortcut === 'string' ? metadata.shortcut : 'Shortcut';
        const reason = `Blocked keyboard shortcut (${shortcut}) pressed during examination.`;
        showViolationWarning(
          eventType,
          `Blocked Shortcut: ${shortcut}`,
          `The shortcut ${shortcut} is disabled during this examination. This attempt was blocked and recorded in your supervisor activity report.`
        );
        void triggerViolationLock(eventType, reason);
        return;
      }

      if (eventType === TelemetryEventType.WINDOW_BLUR) {
        showViolationWarning(
          eventType,
          'Exam Window Focus Lost',
          'You clicked outside or switched away from the examination window. Return immediately to keep your attempt in good standing.'
        );
        return;
      }

      if (eventType === TelemetryEventType.TAB_HIDDEN) {
        const reason = 'Student switched browser tabs or minimized the examination window.';
        showViolationWarning(
          eventType,
          'Tab Switch Detected',
          'Leaving the examination tab is prohibited and recorded in your integrity timeline.'
        );
        void triggerViolationLock(eventType, reason);
        return;
      }

      if (eventType === TelemetryEventType.FULLSCREEN_EXIT) {
        const reason = 'Student exited required fullscreen examination mode.';
        showViolationWarning(
          eventType,
          'Fullscreen Mode Exited',
          'This examination requires fullscreen mode. Re-enter fullscreen immediately and remain on this screen.'
        );
        void triggerViolationLock(eventType, reason);
        return;
      }

      if (eventType === TelemetryEventType.AWAY_TIMEOUT_WARNING) {
        const reason = `Student remained away from the examination screen beyond ${attempt.away_warning_seconds ?? 20} seconds.`;
        showViolationWarning(eventType, 'Extended Absence Warning', reason);
        void triggerViolationLock(eventType, reason);
      }
    },
    [attempt?.status, attempt?.away_warning_seconds, showViolationWarning, triggerViolationLock]
  );

  const {
    bufferedCount: telemetryQueuedCount,
    awayWarningActive,
    awayElapsedSeconds,
    awayWarningCount,
    multiMonitorDetected,
    dismissAwayWarning,
    flushTelemetry,
    emitDiagnosticEvent,
  } = useAttemptTelemetry({
    attemptId,
    studentId: attempt?.student_id,
    currentQuestionId: activeQuestionId,
    enabled: telemetryEnabled,
    requireFullscreen: Boolean(attempt?.require_fullscreen),
    awayWarningSeconds: attempt?.away_warning_seconds ?? 20,
    blockClipboardAndShortcuts: attempt?.status === ExamAttemptStatus.IN_PROGRESS,
    onServerHeartbeat: remainingSeconds => {
      setSecondsRemaining(remainingSeconds);
    },
    onAttemptUnavailable: handleAttemptUnavailable,
    onViolationEvent: handleViolationEvent,
  });

  useEffect(() => {
    if (
      awayWarningActive &&
      awayWarningCount > 0 &&
      awayWarningCount !== lastAwayWarningShownRef.current &&
      attempt?.status === ExamAttemptStatus.IN_PROGRESS
    ) {
      lastAwayWarningShownRef.current = awayWarningCount;
      const reason = `You left the examination screen for ${awayElapsedSeconds}s.`;
      showViolationWarning(
        TelemetryEventType.AWAY_TIMEOUT_WARNING,
        'Extended Absence Warning',
        reason
      );
      void triggerViolationLock(TelemetryEventType.AWAY_TIMEOUT_WARNING, reason);
    }
  }, [
    awayWarningActive,
    awayWarningCount,
    awayElapsedSeconds,
    attempt?.status,
    showViolationWarning,
    triggerViolationLock,
  ]);

  const handleSustainedCameraFailure = useCallback(
    async (evalResult: DiagnosticEvaluationResult) => {
      if (
        !attemptId ||
        !attempt ||
        attempt.status !== ExamAttemptStatus.IN_PROGRESS ||
        !cameraRequired
      ) {
        return;
      }

      // Preserve any queued answers via serialized executeAutosave before pausing
      try {
        const retryEntries = Object.values(pendingRetries.current);
        for (const pending of retryEntries) {
          if (executeAutosaveRef.current) {
            await executeAutosaveRef.current(
              pending.questionId,
              pending.selectedOptions,
              pending.textAnswer
            );
          }
        }
        const pauseRes = await api.pauseAttemptForTechnicalIncident(attemptId, {
          incident_type: 'CAMERA_TECHNICAL_FAILURE',
          camera_state: evalResult.state,
          confidence: evalResult.confidence,
          uncertainty_reason: evalResult.uncertaintyReason,
          explanation: evalResult.reason,
          reconnection_attempts: 0,
        });
        setTechnicalPauseInfo(pauseRes);
        setSecondsRemaining(pauseRes.remaining_seconds_at_pause);
        setAttempt(prev =>
          prev
            ? {
                ...prev,
                status: ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT,
                paused_at: pauseRes.paused_at,
                remaining_seconds_at_pause: pauseRes.remaining_seconds_at_pause,
                technical_recovery_deadline_at: pauseRes.technical_recovery_deadline_at,
              }
            : prev
        );
      } catch (err) {
        setError(
          err instanceof ApiClientError
            ? err.message
            : 'Camera diagnostics detected a failure, but attempt pause could not be synchronized.'
        );
      }
    },
    [attemptId, attempt, cameraRequired]
  );

  const {
    policyStatus: diagnosticPolicy,
    diagnosticState,
    lastObservation,
    localStream,
    cameraError,
    localDetectionActive,
    reconnectionAttempts,
    isCheckingCamera,
    reconnectCamera,
  } = useCameraDiagnostics({
    attemptId,
    enabled: telemetryEnabled,
    cameraRequired,
    faceDetectionRequired: Boolean(attempt?.require_face_detection),
    localDetectionTestEnabled: Boolean(attempt?.enable_local_detection_test),
    onDiagnosticEvent: (eventType, metadata) => {
      emitDiagnosticEvent(eventType, metadata);
      if (attempt?.status !== ExamAttemptStatus.IN_PROGRESS) return;

      if (eventType === TelemetryEventType.PHONE_DETECTED) {
        const reason = 'Secondary device (mobile phone) detected in camera view.';
        showViolationWarning(
          eventType,
          'Phone Detected in Camera View',
          'Remove any phone or secondary device from view immediately. This alert has been sent to your supervisor.'
        );
        void triggerViolationLock(eventType, reason);
      } else if (eventType === TelemetryEventType.MULTIPLE_FACES) {
        showViolationWarning(
          eventType,
          'Multiple Faces Detected',
          'More than one person was detected in the camera frame. Ensure you are alone during this examination.'
        );
      } else if (eventType === TelemetryEventType.FACE_ABSENT) {
        showViolationWarning(
          eventType,
          'Face Not Visible',
          'Your face is no longer visible in the camera frame. Return to your seat and face the camera.'
        );
      } else if (eventType === TelemetryEventType.LOOKING_AWAY) {
        const dir = typeof metadata?.gaze_direction === 'string' ? metadata.gaze_direction : 'AWAY';
        const reason = `Student looked away from screen (${dir}) for a sustained interval.`;
        showViolationWarning(
          eventType,
          `Looking ${dir} Detected`,
          'Keep your face directed toward the examination screen. Sustained head turns are recorded in your integrity report and sent to your supervisor.'
        );
        void triggerViolationLock(eventType, reason);
      }
    },
    onSustainedTechnicalFailure: handleSustainedCameraFailure,
  });

  const gateVideoRef = useRef<HTMLVideoElement | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    for (const videoEl of [previewVideoRef.current, gateVideoRef.current]) {
      if (!videoEl) continue;
      if (localStream) {
        videoEl.srcObject = localStream;
        void videoEl.play().catch(() => {});
      } else {
        videoEl.srcObject = null;
      }
    }
  }, [localStream, attempt?.status, isFullscreenActive, lastObservation?.faceCount]);

  const enterLockedFullscreen = useCallback(async () => {
    if (typeof document === 'undefined') return;
    try {
      await document.documentElement?.requestFullscreen?.({ navigationUI: 'hide' });
    } catch {
      try {
        await document.documentElement?.requestFullscreen?.();
      } catch {
        // Ignore rejected fullscreen requests outside user gesture
      }
    }
    try {
      const kb = (
        navigator as Navigator & {
          keyboard?: { lock?: (keys?: string[]) => Promise<void> };
        }
      ).keyboard;
      await kb?.lock?.(['Escape']);
    } catch {
      // Keyboard Lock API is Chromium HTTPS-only; fall back gracefully
    }
  }, []);

  useEffect(() => {
    return () => {
      try {
        const kb = (
          navigator as Navigator & {
            keyboard?: { unlock?: () => void };
          }
        ).keyboard;
        kb?.unlock?.();
      } catch {
        // Ignore unlock errors on teardown
      }
    };
  }, []);

  // Replace native right-click menu with a single-item Refresh menu and block drag-to-copy while active
  useEffect(() => {
    if (
      attempt?.status !== ExamAttemptStatus.IN_PROGRESS ||
      typeof document === 'undefined' ||
      typeof window === 'undefined'
    ) {
      setContextMenu(null);
      return;
    }

    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      const menuWidth = 170;
      const menuHeight = 52;
      const x = Math.min(e.clientX, Math.max(8, window.innerWidth - menuWidth - 8));
      const y = Math.min(e.clientY, Math.max(8, window.innerHeight - menuHeight - 8));
      setContextMenu({ x, y });
    };

    const handleDragStart = (e: DragEvent) => {
      e.preventDefault();
    };

    const closeMenu = () => setContextMenu(null);
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };

    document.addEventListener('contextmenu', handleContextMenu);
    document.addEventListener('dragstart', handleDragStart);
    document.addEventListener('click', closeMenu);
    window.addEventListener('scroll', closeMenu, true);
    document.addEventListener('keydown', handleEsc);

    return () => {
      document.removeEventListener('contextmenu', handleContextMenu);
      document.removeEventListener('dragstart', handleDragStart);
      document.removeEventListener('click', closeMenu);
      window.removeEventListener('scroll', closeMenu, true);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [attempt?.status]);

  // Block in-tab screen sharing (navigator.mediaDevices.getDisplayMedia) while an exam attempt is active
  useEffect(() => {
    if (
      attempt?.status !== ExamAttemptStatus.IN_PROGRESS ||
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getDisplayMedia !== 'function'
    ) {
      return;
    }

    const mediaDevices = navigator.mediaDevices;
    const originalGetDisplayMedia = mediaDevices.getDisplayMedia.bind(mediaDevices);

    mediaDevices.getDisplayMedia = async () => {
      const reason = 'In-tab screen sharing attempt was blocked during the examination.';
      emitDiagnosticEvent(TelemetryEventType.SCREEN_SHARE_BLOCKED, {
        event_source: 'display_capture',
        blocked: true,
        reason,
      });
      showViolationWarning(
        TelemetryEventType.SCREEN_SHARE_BLOCKED,
        'Screen Sharing Is Blocked',
        'Screen sharing is not permitted during this examination. The attempt was blocked and logged for your supervising instructor.'
      );
      void triggerViolationLock(TelemetryEventType.SCREEN_SHARE_BLOCKED, reason);
      throw new DOMException(
        'Screen sharing is blocked during this examination.',
        'NotAllowedError'
      );
    };

    return () => {
      mediaDevices.getDisplayMedia = originalGetDisplayMedia;
    };
  }, [attempt?.status, emitDiagnosticEvent, showViolationWarning, triggerViolationLock]);

  const testingCameraEnabled = Boolean(
    diagnosticPolicy?.local_testing_detection_enabled &&
    (attempt?.enable_local_detection_test ||
      attempt?.require_face_detection ||
      attempt?.require_recording)
  );
  const strictCameraGateRequired = Boolean(
    testingCameraEnabled ||
    (diagnosticPolicy?.privacy_gate_approved &&
      (attempt?.require_face_detection || attempt?.require_recording))
  );
  const cameraIsLive = Boolean(localStream);
  const singleFaceVerified = lastObservation?.faceCount === 1;
  const fullscreenReady = !attempt?.require_fullscreen || isFullscreenActive;

  const showCameraPreviewCard = Boolean(
    localDetectionActive || cameraError || testingCameraEnabled
  );
  const showStrictReadinessModal = Boolean(
    attempt?.status === ExamAttemptStatus.IN_PROGRESS &&
    !activeViolationWarning &&
    (!fullscreenReady || (strictCameraGateRequired && (!cameraIsLive || !singleFaceVerified)))
  );

  // Live student WebSocket listener while LOCKED_PROCTOR_REVIEW for instant remote unlock or cancel
  useEffect(() => {
    if (
      !attemptId ||
      attempt?.status !== ExamAttemptStatus.LOCKED_PROCTOR_REVIEW ||
      typeof window === 'undefined' ||
      typeof WebSocket === 'undefined' ||
      typeof api.requestStudentProctoringWsTicket !== 'function'
    ) {
      return;
    }

    let cancelled = false;
    let socket: WebSocket | null = null;

    const connect = async () => {
      try {
        const { ticket } = await api.requestStudentProctoringWsTicket(attemptId);
        if (cancelled) return;
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${protocol}//${window.location.host}/api/v1/ws/proctoring?ticket=${encodeURIComponent(ticket)}`;
        socket = new WebSocket(wsUrl);
        socket.onmessage = msg => {
          if (cancelled || typeof msg.data !== 'string') return;
          try {
            const parsed = JSON.parse(msg.data) as {
              type?: string;
              payload?: Record<string, unknown>;
            };
            if (parsed.type !== 'ATTEMPT_STATUS' || !parsed.payload) return;
            const nextStatus = parsed.payload.status;
            if (nextStatus === ExamAttemptStatus.IN_PROGRESS) {
              const expiresAt =
                typeof parsed.payload.expires_at === 'string' ? parsed.payload.expires_at : null;
              const remSec =
                typeof parsed.payload.remaining_seconds === 'number'
                  ? parsed.payload.remaining_seconds
                  : null;
              if (expiresAt) {
                expiresAtRef.current = new Date(expiresAt);
              }
              if (remSec !== null) {
                setSecondsRemaining(remSec);
              }
              setUnlockCode('');
              setUnlockError(null);
              setAttempt(prev =>
                prev
                  ? {
                      ...prev,
                      status: ExamAttemptStatus.IN_PROGRESS,
                      expires_at: expiresAt ?? prev.expires_at,
                      remaining_seconds: remSec ?? prev.remaining_seconds,
                      lock_reason: null,
                      locked_at: null,
                      remaining_seconds_at_pause: null,
                    }
                  : prev
              );
            } else if (nextStatus === ExamAttemptStatus.CANCELLED_BY_PROCTOR) {
              setUnlockCode('');
              setUnlockError(null);
              setAttempt(prev =>
                prev
                  ? {
                      ...prev,
                      status: ExamAttemptStatus.CANCELLED_BY_PROCTOR,
                      cancellation_reason:
                        typeof parsed.payload?.cancellation_reason === 'string'
                          ? parsed.payload.cancellation_reason
                          : prev.cancellation_reason,
                      cancelled_at:
                        typeof parsed.payload?.cancelled_at === 'string'
                          ? parsed.payload.cancelled_at
                          : new Date().toISOString(),
                    }
                  : prev
              );
            }
          } catch {
            // Ignore malformed socket frames
          }
        };
      } catch {
        // Fallback: manual unlock code remains fully functional
      }
    };

    void connect();
    return () => {
      cancelled = true;
      if (socket) {
        socket.onmessage = null;
        socket.close();
      }
    };
  }, [attemptId, attempt?.status]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onFs = () => setIsFullscreenActive(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // 1. Initial Attempt Load and Recovery
  useEffect(() => {
    if (!attemptId) return;

    const loadAttempt = async () => {
      setIsLoading(true);
      setError(null);

      try {
        const data = await api.getAttempt(attemptId);

        // If attempt has already been submitted, navigate immediately to completion
        if (
          data.status === ExamAttemptStatus.SUBMITTED ||
          data.status === ExamAttemptStatus.AUTO_SUBMITTED
        ) {
          navigate(`/student/exams/${examId}/attempt/${attemptId}/completion`, { replace: true });
          return;
        }

        setAttempt(data);
        setAnswers(data.saved_answers || {});
        answersRef.current = data.saved_answers || {};
        setTextAnswers(data.saved_text_answers || {});
        textAnswersRef.current = data.saved_text_answers || {};
        answerVersionsRef.current = data.answer_versions || {};
        expiresAtRef.current = new Date(data.expires_at);

        const now = new Date();
        const diffSec =
          data.status === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT ||
          data.status === ExamAttemptStatus.LOCKED_PROCTOR_REVIEW
            ? Math.max(0, data.remaining_seconds_at_pause ?? data.remaining_seconds)
            : Math.max(0, Math.floor((expiresAtRef.current.getTime() - now.getTime()) / 1000));
        setSecondsRemaining(diffSec);
      } catch (err) {
        if (err instanceof ApiClientError) {
          setError(err.message);
        } else {
          setError('Failed to load examination attempt. Please verify your connection.');
        }
      } finally {
        setIsLoading(false);
      }
    };

    void loadAttempt();
  }, [attemptId, examId, navigate]);

  // 2. Countdown Timer Loop (freezes cleanly while paused, locked, or cancelled)
  useEffect(() => {
    if (
      !expiresAtRef.current ||
      isLoading ||
      attempt?.status === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT ||
      attempt?.status === ExamAttemptStatus.LOCKED_PROCTOR_REVIEW ||
      attempt?.status === ExamAttemptStatus.CANCELLED_BY_PROCTOR
    ) {
      return;
    }

    const interval = setInterval(() => {
      const now = new Date();
      const diffSec = Math.max(
        0,
        Math.floor((expiresAtRef.current!.getTime() - now.getTime()) / 1000)
      );
      setSecondsRemaining(diffSec);

      // Server deadline reached: trigger auto-submit redirect
      if (diffSec <= 0) {
        clearInterval(interval);
        handleAutomaticExpiryRef.current();
      }
    }, 1000);

    return () => clearInterval(interval);
  }, [isLoading, attempt?.status]);

  // 3. Visibility Change Re-sync (resilient against tab sleep / mobile suspension)
  useEffect(() => {
    const handleVisibilityChange = async () => {
      if (document.visibilityState === 'visible' && attemptId) {
        try {
          const freshData = await api.getAttempt(attemptId);
          if (
            freshData.status === ExamAttemptStatus.SUBMITTED ||
            freshData.status === ExamAttemptStatus.AUTO_SUBMITTED
          ) {
            navigate(`/student/exams/${examId}/attempt/${attemptId}/completion`, { replace: true });
            return;
          }
          setAttempt(freshData);
          expiresAtRef.current = new Date(freshData.expires_at);
          const diffSec =
            freshData.status === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT ||
            freshData.status === ExamAttemptStatus.LOCKED_PROCTOR_REVIEW
              ? Math.max(0, freshData.remaining_seconds_at_pause ?? freshData.remaining_seconds)
              : Math.max(0, Math.floor((expiresAtRef.current.getTime() - Date.now()) / 1000));
          setSecondsRemaining(diffSec);
        } catch {
          // Keep running local countdown if offline
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [attemptId, examId, navigate]);

  // 4. Autosave Mechanism with Debounce, Serialization, and Concurrency Reconciliation
  const executeAutosave = useCallback(
    async (questionId: string, selectedOptions: string[], textAnswer?: string) => {
      if (!attemptId) return;

      // If a request is already in-flight for this question, queue latest desired answer
      if (isSavingRef.current[questionId]) {
        queuedSaveRef.current[questionId] = { selectedOptions, textAnswer };
        return;
      }

      isSavingRef.current[questionId] = true;
      setAutosaveStatus('saving');

      const expectedVersion = answerVersionsRef.current[questionId] ?? 0;
      const timestamp = new Date().toISOString();

      try {
        const res =
          textAnswer !== undefined
            ? await api.autosaveAnswer(
                attemptId,
                questionId,
                selectedOptions,
                expectedVersion,
                timestamp,
                textAnswer
              )
            : await api.autosaveAnswer(
                attemptId,
                questionId,
                selectedOptions,
                expectedVersion,
                timestamp
              );
        answerVersionsRef.current[questionId] = res.version;
        delete pendingRetries.current[questionId];
        if (Object.keys(pendingRetries.current).length === 0) {
          setAutosaveStatus('saved');
        }
      } catch (err) {
        if (
          err instanceof ApiClientError &&
          err.status === 409 &&
          err.code === 'ANSWER_VERSION_CONFLICT'
        ) {
          const details = err.details as AnswerVersionConflictDetails | undefined;
          if (details) {
            answerVersionsRef.current[questionId] = details.current_version;

            const isWritten = textAnswer !== undefined;
            const desiredOptions = answersRef.current[questionId] || [];
            const desiredText = textAnswersRef.current[questionId] ?? '';
            const areEqual = (a: string[], b: string[]) => {
              if (a.length !== b.length) return false;
              const s = new Set(a);
              return b.every(x => s.has(x));
            };

            const matchesServer = isWritten
              ? desiredText === (details.current_text_answer ?? '')
              : areEqual(desiredOptions, details.current_selected_options);

            if (matchesServer) {
              delete pendingRetries.current[questionId];
              if (Object.keys(pendingRetries.current).length === 0) {
                setAutosaveStatus('saved');
              }
            } else {
              try {
                const retryRes = isWritten
                  ? await api.autosaveAnswer(
                      attemptId,
                      questionId,
                      [],
                      details.current_version,
                      new Date().toISOString(),
                      desiredText
                    )
                  : await api.autosaveAnswer(
                      attemptId,
                      questionId,
                      desiredOptions,
                      details.current_version,
                      new Date().toISOString()
                    );
                answerVersionsRef.current[questionId] = retryRes.version;
                delete pendingRetries.current[questionId];
                if (Object.keys(pendingRetries.current).length === 0) {
                  setAutosaveStatus('saved');
                }
              } catch {
                pendingRetries.current[questionId] = {
                  questionId,
                  selectedOptions: isWritten ? [] : desiredOptions,
                  textAnswer: isWritten ? desiredText : undefined,
                  expectedVersion: details.current_version,
                  timestamp: new Date().toISOString(),
                };
                setAutosaveStatus('failed');
              }
            }
          } else {
            pendingRetries.current[questionId] = {
              questionId,
              selectedOptions,
              textAnswer,
              expectedVersion,
              timestamp,
            };
            setAutosaveStatus('failed');
          }
        } else if (err instanceof ApiClientError && [403, 404, 409].includes(err.status)) {
          delete pendingRetries.current[questionId];
          setAutosaveStatus('failed');
          handleAttemptUnavailable();
        } else {
          pendingRetries.current[questionId] = {
            questionId,
            selectedOptions,
            textAnswer,
            expectedVersion,
            timestamp,
          };
          setAutosaveStatus('failed');
        }
      } finally {
        isSavingRef.current[questionId] = false;
        if (queuedSaveRef.current[questionId]) {
          const nextQueued = queuedSaveRef.current[questionId];
          delete queuedSaveRef.current[questionId];
          void executeAutosave(questionId, nextQueued.selectedOptions, nextQueued.textAnswer);
        }
      }
    },
    [attemptId, handleAttemptUnavailable]
  );

  const triggerAutosave = useCallback(
    (questionId: string, selectedOptions: string[], textAnswer?: string) => {
      if (!attemptId) return;

      setAutosaveStatus('saving');

      if (autosaveTimers.current[questionId]) {
        clearTimeout(autosaveTimers.current[questionId]);
      }

      autosaveTimers.current[questionId] = setTimeout(() => {
        void executeAutosave(questionId, selectedOptions, textAnswer);
      }, 400);
    },
    [attemptId, executeAutosave]
  );

  // Background retry worker for failed autosaves
  useEffect(() => {
    const retryInterval = setInterval(() => {
      const keys = Object.keys(pendingRetries.current);
      if (keys.length === 0 || !attemptId) return;

      for (const qId of keys) {
        const item = pendingRetries.current[qId];
        if (!item || isSavingRef.current[qId]) continue;

        void executeAutosave(item.questionId, item.selectedOptions, item.textAnswer);
      }
    }, 3000);

    return () => clearInterval(retryInterval);
  }, [attemptId, executeAutosave]);

  useEffect(() => {
    executeAutosaveRef.current = executeAutosave;
  }, [executeAutosave]);

  useEffect(() => {
    const timers = autosaveTimers.current;
    return () => {
      Object.values(timers).forEach(timer => clearTimeout(timer));
    };
  }, []);

  // Handle Option Toggle
  const handleOptionToggle = (questionId: string, optionId: string, type: QuestionType) => {
    setAnswers(prev => {
      let updated: string[];

      if (type === QuestionType.SINGLE_CHOICE || type === QuestionType.TRUE_FALSE) {
        updated = [optionId];
      } else {
        const current = prev[questionId] || [];
        if (current.includes(optionId)) {
          updated = current.filter(id => id !== optionId);
        } else {
          updated = [...current, optionId];
        }
      }

      const nextAnswers = { ...prev, [questionId]: updated };
      answersRef.current = nextAnswers;
      triggerAutosave(questionId, updated);
      return nextAnswers;
    });
  };

  // Handle Written Response Change
  const handleTextAnswerChange = (questionId: string, value: string) => {
    setTextAnswers(prev => {
      const nextTextAnswers = { ...prev, [questionId]: value };
      textAnswersRef.current = nextTextAnswers;
      triggerAutosave(questionId, [], value);
      return nextTextAnswers;
    });
  };

  // 5. Automatic Expiration Conclusion
  const handleAutomaticExpiry = async () => {
    if (!attemptId) return;
    try {
      await flushTelemetry();
      const latest = await api.getAttempt(attemptId);
      if (latest.status === ExamAttemptStatus.IN_PROGRESS) {
        await api.submitAttempt(attemptId);
      }
    } catch {
      // Ignore network errors
    } finally {
      navigate(`/student/exams/${examId}/attempt/${attemptId}/completion`, { replace: true });
    }
  };
  handleAutomaticExpiryRef.current = () => {
    void handleAutomaticExpiry();
  };

  // 6. Manual Submission
  const handleManualSubmit = async () => {
    if (!attemptId || isSubmitting) return;

    setIsSubmitting(true);
    setError(null);

    try {
      await flushTelemetry();
      const receipt: SubmissionReceipt = await api.submitAttempt(attemptId);
      setAttempt(prev => (prev ? { ...prev, status: ExamAttemptStatus.SUBMITTED } : prev));
      setShowSubmitModal(false);
      navigate(`/student/exams/${examId}/attempt/${attemptId}/completion`, {
        replace: true,
        state: { receipt },
      });
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Submission failed. Please check your network and try again.');
      }
      setShowSubmitModal(false);
    } finally {
      setIsSubmitting(false);
    }
  };

  // 7. Technical Camera Reconnect & Attempt Resume
  const handleReconnectAndResume = async () => {
    if (!attemptId || isReconnecting) return;
    setIsReconnecting(true);
    setReconnectError(null);
    try {
      const attestation = await reconnectCamera();
      if (!attestation) {
        setReconnectError(
          'Camera preflight verification did not succeed yet. Ensure your camera is connected, uncovered, and permitted.'
        );
        return;
      }
      const resumed = await api.resumeAttemptFromTechnicalIncident(attemptId, {
        incident_id: technicalPauseInfo?.incident.id,
        camera_state: CameraDiagnosticState.CAMERA_RECOVERED,
        reconnection_attempts: reconnectionAttempts + 1,
        preflight_verified: true,
        diagnostic_attestation: attestation,
      });
      expiresAtRef.current = new Date(resumed.expires_at);
      setSecondsRemaining(resumed.remaining_seconds);
      setTechnicalPauseInfo(null);
      setAttempt(prev =>
        prev
          ? {
              ...prev,
              status: ExamAttemptStatus.IN_PROGRESS,
              expires_at: resumed.expires_at,
              remaining_seconds: resumed.remaining_seconds,
              total_paused_seconds: resumed.total_paused_seconds,
              paused_at: null,
              remaining_seconds_at_pause: null,
              technical_recovery_deadline_at: null,
            }
          : prev
      );
    } catch (err) {
      setReconnectError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to resume attempt cleanly. Contact your instructor for assistance or alternative assessment.'
      );
    } finally {
      setIsReconnecting(false);
    }
  };

  // 8. Unlock Attempt with Supervisor Unlock Code
  const handleUnlockWithCode = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!attemptId || isUnlocking) return;
    const trimmed = unlockCode.trim();
    if (trimmed.length < 4) {
      setUnlockError('Enter the supervisor unlock code (at least 4 characters).');
      return;
    }
    setIsUnlocking(true);
    setUnlockError(null);
    try {
      const resumed = await api.unlockAttemptWithCode(attemptId, { unlock_code: trimmed });
      expiresAtRef.current = new Date(resumed.expires_at);
      setSecondsRemaining(resumed.remaining_seconds);
      setUnlockCode('');
      setActiveViolationWarning(null);
      setAttempt(prev =>
        prev
          ? {
              ...prev,
              status: ExamAttemptStatus.IN_PROGRESS,
              expires_at: resumed.expires_at,
              remaining_seconds: resumed.remaining_seconds,
              lock_reason: null,
              locked_at: null,
              remaining_seconds_at_pause: null,
            }
          : prev
      );
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 403) {
        setUnlockError(
          err.message || 'Invalid supervisor unlock code. Verify the code with your supervisor.'
        );
      } else if (err instanceof ApiClientError && err.status === 429) {
        setUnlockError('Too many unlock attempts. Please wait one minute before trying again.');
      } else {
        setUnlockError(
          err instanceof ApiClientError ? err.message : 'Unable to unlock examination right now.'
        );
      }
    } finally {
      setIsUnlocking(false);
    }
  };

  // Format Timer Display
  const formatTime = (totalSeconds: number) => {
    const hours = Math.floor(totalSeconds / 3600);
    const mins = Math.floor((totalSeconds % 3600) / 60);
    const secs = totalSeconds % 60;

    const pad = (n: number) => n.toString().padStart(2, '0');

    if (hours > 0) {
      return `${hours}:${pad(mins)}:${pad(secs)}`;
    }
    return `${pad(mins)}:${pad(secs)}`;
  };

  if (isLoading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', padding: '6rem 0' }}>
        <LoadingSpinner label="Loading examination session..." />
      </div>
    );
  }

  if (error && !attempt) {
    return (
      <div style={{ maxWidth: '800px', margin: '3rem auto', padding: '0 1rem' }}>
        <Alert variant="danger">{error}</Alert>
        <div style={{ marginTop: '1.5rem' }}>
          <Button variant="ghost" onClick={() => navigate('/student/dashboard')}>
            ← Back to Student Dashboard
          </Button>
        </div>
      </div>
    );
  }

  if (!attempt) {
    return (
      <div style={{ maxWidth: '800px', margin: '3rem auto', padding: '0 1rem' }}>
        <Alert variant="warning">No questions found for this examination attempt.</Alert>
      </div>
    );
  }

  if (attempt.status === ExamAttemptStatus.CANCELLED_BY_PROCTOR) {
    return (
      <div
        role="alert"
        style={{
          maxWidth: '680px',
          margin: '4rem auto',
          padding: '2rem',
          backgroundColor: 'var(--color-surface)',
          border: '2px solid var(--color-danger)',
          borderRadius: 'var(--radius-xl)',
          boxShadow: 'var(--shadow-lg)',
        }}
        data-testid="cancelled-by-proctor-screen"
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-3)',
            marginBottom: 'var(--space-4)',
            color: 'var(--color-danger-text)',
          }}
        >
          <Icon name="alert" size={28} />
          <h1 style={{ fontSize: 'var(--font-size-2xl)', fontWeight: 800 }}>
            Examination Cancelled by Supervisor
          </h1>
        </div>
        <p style={{ color: 'var(--color-text-secondary)', marginBottom: 'var(--space-4)' }}>
          Your attempt for <strong>{attempt.exam_title}</strong> has been terminated by your
          supervising instructor. You can no longer edit answers or submit this attempt.
        </p>
        <Alert variant="danger" title="Supervisor Cancellation Reason">
          {attempt.cancellation_reason || 'No reason provided.'}
        </Alert>
        {attempt.cancelled_at && (
          <p
            style={{
              fontSize: 'var(--font-size-xs)',
              color: 'var(--color-text-muted)',
              marginBottom: 'var(--space-6)',
            }}
          >
            Cancelled at: <strong>{new Date(attempt.cancelled_at).toLocaleString()}</strong>
          </p>
        )}
        <Button variant="primary" onClick={() => navigate('/student/dashboard')}>
          Back to Student Dashboard
        </Button>
      </div>
    );
  }

  if (!attempt.questions || attempt.questions.length === 0) {
    return (
      <div style={{ maxWidth: '800px', margin: '3rem auto', padding: '0 1rem' }}>
        <Alert variant="warning">No questions found for this examination attempt.</Alert>
      </div>
    );
  }

  const currentQuestion = attempt.questions[currentQuestionIndex];
  const totalQuestions = attempt.questions.length;
  const isQuestionAnswered = (qId: string, qType: QuestionType) => {
    if (qType === QuestionType.WRITTEN_RESPONSE) {
      return Boolean(textAnswers[qId] && textAnswers[qId].trim().length > 0);
    }
    return Boolean(answers[qId] && answers[qId].length > 0);
  };
  const answeredCount = attempt.questions.filter(q =>
    isQuestionAnswered(q.id, q.question_type)
  ).length;
  const progressPercent = Math.round((answeredCount / totalQuestions) * 100);

  // Timer Styling Class
  const timerClass =
    secondsRemaining < 120
      ? 'exam-timer-box timer-critical'
      : secondsRemaining < 300
        ? 'exam-timer-box timer-warning'
        : 'exam-timer-box';

  return (
    <div className="exam-taking-root exam-copy-guard">
      {/* Custom single-item right-click menu (Refresh only) */}
      {contextMenu && (
        <div
          role="menu"
          aria-label="Exam menu"
          className="exam-context-menu"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onClick={e => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="exam-context-menu-item"
            onClick={() => {
              setContextMenu(null);
              window.location.reload();
            }}
          >
            Refresh Page
          </button>
        </div>
      )}

      {/* Student-specific non-intrusive visual deterrent watermark */}
      <AttemptWatermarkOverlay
        studentId={attempt.student_id}
        attemptId={attempt.id}
        examId={attempt.exam_id}
      />

      {/* Sticky Top Header */}
      <header className="exam-taking-header">
        <div>
          <h1 style={{ fontSize: '1.125rem', fontWeight: 800, color: 'var(--color-text-primary)' }}>
            {attempt.exam_title}
          </h1>
          <span style={{ fontSize: '0.8125rem', color: 'var(--color-text-muted)' }}>
            Attempt #{attempt.attempt_number} • Student Assessment Session
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
          {/* Transparent Monitoring Notice */}
          <div
            className="telemetry-pill"
            title="Window focus, tab switches, clipboard actions (zero-payload), and session heartbeats are recorded transparently for integrity review."
          >
            <span className="telemetry-pill-dot" aria-hidden="true" />
            <span>
              Behavioral Telemetry Active
              {telemetryQueuedCount > 0 ? ` (${telemetryQueuedCount} queued)` : ''}
            </span>
          </div>

          <div
            className="telemetry-pill"
            title={
              diagnosticPolicy?.privacy_gate_approved
                ? 'On-device camera health diagnostics run locally in browser memory. Zero raw video or audio is stored or sent to the server.'
                : 'On-device camera diagnostics are disabled pending Institutional DPO approval.'
            }
            data-testid="recording-status-pill"
          >
            <span
              className="telemetry-pill-dot"
              aria-hidden="true"
              style={{
                backgroundColor:
                  diagnosticState === CameraDiagnosticState.CAMERA_RECOVERED
                    ? 'var(--color-success)'
                    : diagnosticPolicy?.privacy_gate_approved && cameraRequired
                      ? 'var(--color-warning)'
                      : 'var(--color-border-control)',
              }}
            />
            <span>
              {localDetectionActive && !diagnosticPolicy?.privacy_gate_approved
                ? 'On-Device Test Detection: Active (No Video Recorded)'
                : !diagnosticPolicy?.privacy_gate_approved
                  ? 'On-Device Proctoring: Disabled (Pending DPO Approval)'
                  : !cameraRequired
                    ? 'On-Device Proctoring: Not Required for This Exam'
                    : diagnosticState === CameraDiagnosticState.CAMERA_RECOVERED
                      ? 'On-Device Camera Check: Active (No Video Stored)'
                      : `Camera Diagnostic: ${diagnosticState}`}
            </span>
          </div>

          {localDetectionActive && lastObservation && (
            <div className="telemetry-pill" data-testid="local-detection-summary">
              <span>
                Faces: {lastObservation.faceCount ?? 'N/A'} | Phone:{' '}
                {lastObservation.secondaryDeviceDetected ? 'Detected' : 'None'}
              </span>
            </div>
          )}

          {/* Autosave Indicator */}
          <div
            className={`autosave-indicator ${
              autosaveStatus === 'saved'
                ? 'autosave-saved'
                : autosaveStatus === 'saving'
                  ? 'autosave-saving'
                  : 'autosave-failed'
            }`}
          >
            {autosaveStatus === 'saving' && <span>Saving...</span>}
            {autosaveStatus === 'saved' && (
              <>
                <Icon name="check" size={14} />
                <span>All Answers Saved</span>
              </>
            )}
            {autosaveStatus === 'failed' && (
              <>
                <Icon name="alert" size={14} />
                <span>Save Failed (Retrying...)</span>
              </>
            )}
          </div>

          {/* Authoritative Timer */}
          <div className={timerClass} role="timer" aria-live="polite">
            <span style={{ fontSize: '0.875rem', fontWeight: 600 }}>Time Remaining:</span>
            <span style={{ fontSize: '1.25rem', fontWeight: 800 }}>
              {formatTime(secondsRemaining)}
            </span>
          </div>

          {/* Final Submit Button */}
          <Button variant="primary" onClick={() => setShowSubmitModal(true)}>
            Submit Examination
          </Button>
        </div>
      </header>

      {awayWarningActive && (
        <div style={{ maxWidth: '1400px', margin: '1rem auto 0 auto', padding: '0 1.5rem' }}>
          <Alert
            variant="warning"
            title={`Warning${awayWarningCount > 0 ? ` #${awayWarningCount}` : ''}: Return to Examination Window`}
            dismissible
            onDismiss={dismissAwayWarning}
          >
            You left the examination screen for <strong>{awayElapsedSeconds}s</strong>. Your
            supervising instructor has been alerted live and this event is recorded for review.
          </Alert>
        </div>
      )}

      {multiMonitorDetected && (
        <div style={{ maxWidth: '1400px', margin: '1rem auto 0 auto', padding: '0 1.5rem' }}>
          <Alert variant="info" title="Extended Display Detected">
            Your browser reports an extended display configuration. This notice is logged for
            instructor review.
          </Alert>
        </div>
      )}

      {attempt.require_fullscreen && !isFullscreenActive && (
        <div style={{ maxWidth: '1400px', margin: '1rem auto 0 auto', padding: '0 1.5rem' }}>
          <Alert variant="warning">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '1rem',
                flexWrap: 'wrap',
              }}
            >
              <span>
                This examination requests fullscreen mode. Fullscreen exits are recorded in your
                integrity timeline.
              </span>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  void enterLockedFullscreen();
                }}
              >
                Enter Fullscreen
              </Button>
            </div>
          </Alert>
        </div>
      )}

      {error && (
        <div style={{ maxWidth: '1400px', margin: '1rem auto 0 auto', padding: '0 1.5rem' }}>
          <Alert variant="danger" dismissible onDismiss={() => setError(null)}>
            {error}
          </Alert>
        </div>
      )}

      {/* Main Workspace Layout */}
      <div className="student-exam-layout">
        {/* Left Sidebar: Question Navigator */}
        <aside className="question-nav-sidebar">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: '0.5rem',
            }}
          >
            <h2 style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--color-text-primary)' }}>
              Questions
            </h2>
            <span
              style={{ fontSize: '0.8125rem', color: 'var(--color-text-muted)', fontWeight: 600 }}
            >
              {answeredCount} / {totalQuestions} answered
            </span>
          </div>

          {/* Progress Bar */}
          <div className="exam-progress-bar-container">
            <div className="exam-progress-bar-fill" style={{ width: `${progressPercent}%` }} />
          </div>

          {/* Question Number Matrix */}
          <div className="question-nav-grid">
            {attempt.questions.map((q, idx) => {
              const isAnswered = isQuestionAnswered(q.id, q.question_type);
              const isCurrent = idx === currentQuestionIndex;

              let btnClass = 'question-nav-btn';
              if (isCurrent) btnClass += ' nav-current';
              if (isAnswered) btnClass += ' nav-answered';

              return (
                <button
                  key={q.id}
                  type="button"
                  className={btnClass}
                  aria-label={`Question ${idx + 1} (${isAnswered ? 'Answered' : 'Unanswered'})`}
                  onClick={() => setCurrentQuestionIndex(idx)}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>

          {showCameraPreviewCard && (
            <div
              style={{
                marginTop: '1.25rem',
                padding: '0.75rem',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--color-border)',
                backgroundColor: 'var(--color-bg)',
              }}
              data-testid="local-camera-preview-card"
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: '0.5rem',
                  gap: '0.5rem',
                }}
              >
                <span
                  style={{
                    fontSize: '0.75rem',
                    fontWeight: 700,
                    color: 'var(--color-text-primary)',
                  }}
                >
                  Camera Check (No Recording)
                </span>
                <span
                  style={{
                    fontSize: '0.7rem',
                    fontWeight: 600,
                    color: localStream ? 'var(--color-success-text)' : 'var(--color-warning-text)',
                  }}
                >
                  {localStream ? 'Live Local' : 'Off'}
                </span>
              </div>

              {localStream ? (
                <video
                  ref={previewVideoRef}
                  muted
                  playsInline
                  autoPlay
                  width={240}
                  height={160}
                  style={{
                    width: '100%',
                    height: 'auto',
                    borderRadius: 'var(--radius-sm)',
                    backgroundColor: '#0f172a',
                    display: 'block',
                  }}
                />
              ) : (
                <div
                  style={{
                    padding: '0.75rem',
                    fontSize: '0.75rem',
                    color: 'var(--color-text-secondary)',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px dashed var(--color-border-control)',
                  }}
                >
                  {cameraError || 'Click below to allow local laptop camera detection.'}
                </div>
              )}

              {lastObservation && (
                <div
                  style={{
                    marginTop: '0.5rem',
                    fontSize: '0.75rem',
                    color: lastObservation.secondaryDeviceDetected
                      ? 'var(--color-danger)'
                      : lastObservation.faceCount === 1
                        ? 'var(--color-success-text)'
                        : 'var(--color-text-secondary)',
                  }}
                >
                  <div>
                    Face: <strong>{lastObservation.faceCount ?? 'Loading...'}</strong> · Phone:{' '}
                    <strong>{lastObservation.secondaryDeviceDetected ? 'DETECTED' : 'None'}</strong>
                  </div>
                  {lastObservation.gazeDirection && (
                    <div>
                      Head Pose:{' '}
                      <strong>
                        {lastObservation.gazeDirection === 'CENTER'
                          ? 'Facing Screen'
                          : `Looking ${lastObservation.gazeDirection}`}
                      </strong>
                    </div>
                  )}
                  {lastObservation.uncertaintyReason && (
                    <div style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)' }}>
                      {lastObservation.uncertaintyReason}
                    </div>
                  )}
                </div>
              )}

              <Button
                variant="outline"
                size="sm"
                isLoading={isCheckingCamera}
                style={{ width: '100%', marginTop: '0.5rem' }}
                onClick={() => {
                  void reconnectCamera();
                }}
              >
                {localStream ? 'Restart Camera Check' : 'Enable Camera Check'}
              </Button>
            </div>
          )}

          {/* Navigation Legend */}
          <div
            style={{
              marginTop: '1.5rem',
              borderTop: '1px solid var(--color-border)',
              paddingTop: '1rem',
              fontSize: '0.75rem',
              color: 'var(--color-text-muted)',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.5rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <span
                style={{
                  width: '12px',
                  height: '12px',
                  borderRadius: '3px',
                  border: '2px solid var(--color-primary)',
                  backgroundColor: 'var(--color-primary-light)',
                }}
              />
              <span>Current Question</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <span
                style={{
                  width: '12px',
                  height: '12px',
                  borderRadius: '3px',
                  backgroundColor: 'var(--color-success-bg)',
                  border: '1px solid var(--color-success-border)',
                }}
              />
              <span>Answer Saved</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <span
                style={{
                  width: '12px',
                  height: '12px',
                  borderRadius: '3px',
                  backgroundColor: 'var(--color-bg)',
                  border: '1px solid var(--color-border)',
                }}
              />
              <span>Not Answered</span>
            </div>
          </div>
        </aside>

        {/* Right Main Content: Question Card */}
        <main className="exam-taking-content">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: '1.25rem',
            }}
          >
            <span style={{ fontSize: '0.875rem', fontWeight: 700, color: 'var(--color-primary)' }}>
              Question {currentQuestionIndex + 1} of {totalQuestions}
            </span>
            <span
              style={{
                fontSize: '0.8125rem',
                backgroundColor: 'var(--color-bg)',
                padding: '0.25rem 0.625rem',
                borderRadius: 'var(--radius-md)',
                fontWeight: 600,
              }}
            >
              {currentQuestion.points} Points • {currentQuestion.question_type.replace('_', ' ')}
            </span>
          </div>

          {/* Question Text */}
          <p
            style={{
              fontSize: '1.25rem',
              fontWeight: 600,
              lineHeight: 1.6,
              color: 'var(--color-text-primary)',
              marginBottom: '2rem',
              whiteSpace: 'pre-line',
            }}
          >
            {currentQuestion.question_text}
          </p>

          {/* Options / Written Response Container */}
          <div style={{ marginBottom: '2.5rem' }}>
            {currentQuestion.question_type === QuestionType.WRITTEN_RESPONSE ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                {currentQuestion.response_instructions && (
                  <Alert variant="info">
                    <strong>Instructions:</strong> {currentQuestion.response_instructions}
                  </Alert>
                )}
                <textarea
                  aria-label="Written response answer"
                  rows={8}
                  className="input-field"
                  maxLength={currentQuestion.max_answer_length || DEFAULT_MAX_WRITTEN_ANSWER_LENGTH}
                  placeholder="Write your detailed answer here..."
                  value={textAnswers[currentQuestion.id] || ''}
                  onChange={e => handleTextAnswerChange(currentQuestion.id, e.target.value)}
                  style={{ fontSize: '1rem', lineHeight: 1.6, resize: 'vertical' }}
                />
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 'var(--space-2)',
                    fontSize: '0.8125rem',
                    color: 'var(--color-text-muted)',
                  }}
                >
                  <span>Responses are autosaved automatically to the server.</span>
                  <span>
                    {(textAnswers[currentQuestion.id] || '').length} /{' '}
                    {currentQuestion.max_answer_length || DEFAULT_MAX_WRITTEN_ANSWER_LENGTH}{' '}
                    characters
                  </span>
                </div>
              </div>
            ) : (
              currentQuestion.options.map(option => {
                const selectedList = answers[currentQuestion.id] || [];
                const isSelected = selectedList.includes(option.id);
                const isMulti = currentQuestion.question_type === QuestionType.MULTIPLE_CHOICE;

                return (
                  <label
                    key={option.id}
                    className={`choice-option-card ${isSelected ? 'selected' : ''}`}
                  >
                    <input
                      type={isMulti ? 'checkbox' : 'radio'}
                      name={`question_${currentQuestion.id}`}
                      value={option.id}
                      checked={isSelected}
                      onChange={() =>
                        handleOptionToggle(
                          currentQuestion.id,
                          option.id,
                          currentQuestion.question_type
                        )
                      }
                    />
                    <span className="choice-option-label">{option.option_text}</span>
                  </label>
                );
              })
            )}
          </div>

          {/* Bottom Navigation Buttons */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              borderTop: '1px solid var(--color-border)',
              paddingTop: '1.5rem',
            }}
          >
            <Button
              variant="ghost"
              disabled={currentQuestionIndex === 0}
              onClick={() => setCurrentQuestionIndex(prev => Math.max(0, prev - 1))}
            >
              ← Previous Question
            </Button>

            {currentQuestionIndex < totalQuestions - 1 ? (
              <Button
                variant="primary"
                onClick={() =>
                  setCurrentQuestionIndex(prev => Math.min(totalQuestions - 1, prev + 1))
                }
              >
                Next Question →
              </Button>
            ) : (
              <Button variant="primary" onClick={() => setShowSubmitModal(true)}>
                Finish & Review Submission
              </Button>
            )}
          </div>
        </main>
      </div>

      <Modal
        isOpen={showSubmitModal}
        onClose={() => {
          if (!isSubmitting) setShowSubmitModal(false);
        }}
        title="Submit Examination"
        closeOnBackdrop={!isSubmitting}
        footer={
          <>
            <Button
              variant="ghost"
              disabled={isSubmitting}
              onClick={() => setShowSubmitModal(false)}
            >
              Review Questions
            </Button>
            <Button variant="primary" isLoading={isSubmitting} onClick={handleManualSubmit}>
              Confirm &amp; Submit
            </Button>
          </>
        }
      >
        <p
          style={{
            color: 'var(--color-text-secondary)',
            marginBottom: '1.25rem',
            lineHeight: 1.5,
          }}
        >
          Are you sure you want to finalize and submit your examination? Once submitted, your
          answers cannot be altered.
        </p>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: '1rem',
            marginBottom: '1.5rem',
          }}
        >
          <div
            style={{
              backgroundColor: 'var(--color-success-bg)',
              border: '1px solid var(--color-success-border)',
              padding: '1rem',
              borderRadius: 'var(--radius-lg)',
              textAlign: 'center',
            }}
          >
            <span
              style={{
                fontSize: '0.75rem',
                color: 'var(--color-success-text)',
                fontWeight: 700,
                textTransform: 'uppercase',
              }}
            >
              Answered
            </span>
            <p
              className="tabular-nums"
              style={{
                fontSize: '1.75rem',
                fontWeight: 800,
                color: 'var(--color-success-text)',
                marginTop: '0.25rem',
              }}
            >
              {answeredCount}
            </p>
          </div>

          <div
            style={{
              backgroundColor:
                totalQuestions - answeredCount > 0 ? 'var(--color-warning-bg)' : 'var(--color-bg)',
              border:
                totalQuestions - answeredCount > 0
                  ? '1px solid var(--color-warning-border)'
                  : '1px solid var(--color-border)',
              padding: '1rem',
              borderRadius: 'var(--radius-lg)',
              textAlign: 'center',
            }}
          >
            <span
              style={{
                fontSize: '0.75rem',
                color:
                  totalQuestions - answeredCount > 0
                    ? 'var(--color-warning-text)'
                    : 'var(--color-text-muted)',
                fontWeight: 700,
                textTransform: 'uppercase',
              }}
            >
              Unanswered
            </span>
            <p
              className="tabular-nums"
              style={{
                fontSize: '1.75rem',
                fontWeight: 800,
                color:
                  totalQuestions - answeredCount > 0
                    ? 'var(--color-warning-text)'
                    : 'var(--color-text-muted)',
                marginTop: '0.25rem',
              }}
            >
              {totalQuestions - answeredCount}
            </p>
          </div>
        </div>

        {totalQuestions - answeredCount > 0 && (
          <Alert variant="warning" style={{ marginBottom: 0 }}>
            You have {totalQuestions - answeredCount} unanswered question(s). Unanswered questions
            will receive zero points.
          </Alert>
        )}
      </Modal>

      {/* Blocking Red Violation Warning Modal (must press button to dismiss) */}
      <Modal
        isOpen={Boolean(activeViolationWarning) && attempt.status === ExamAttemptStatus.IN_PROGRESS}
        onClose={() => {}}
        variant="danger"
        title={
          activeViolationWarning
            ? `Violation Warning #${activeViolationWarning.count}: ${activeViolationWarning.title}`
            : 'Violation Warning'
        }
        closeOnBackdrop={false}
        dismissible={false}
        hideCloseButton={true}
        footer={
          <Button
            variant="danger"
            onClick={() => {
              setActiveViolationWarning(null);
            }}
          >
            I Understand, Return to Exam
          </Button>
        }
      >
        <div data-testid="violation-warning-modal">
          <Alert
            variant="danger"
            title="Immediate Action Required"
            style={{ marginBottom: '1rem' }}
          >
            {activeViolationWarning?.description}
          </Alert>
          <p style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)' }}>
            Recorded at:{' '}
            <strong>
              {activeViolationWarning
                ? new Date(activeViolationWarning.timestamp).toLocaleTimeString()
                : ''}
            </strong>
          </p>
          <p
            style={{
              fontSize: '0.8125rem',
              color: 'var(--color-text-muted)',
              marginTop: '0.5rem',
            }}
          >
            This warning stays open until you press the button below to acknowledge and return to
            the examination.
          </p>
        </div>
      </Modal>

      {/* Blocking Red Supervisor Lock Modal (requires valid code or remote unlock) */}
      <Modal
        isOpen={attempt.status === ExamAttemptStatus.LOCKED_PROCTOR_REVIEW}
        onClose={() => {}}
        variant="danger"
        title="Examination Locked: Supervisor Unlock Required"
        closeOnBackdrop={false}
        dismissible={false}
        hideCloseButton={true}
        footer={
          <Button variant="danger" type="submit" form="proctor-unlock-form" isLoading={isUnlocking}>
            Unlock Exam
          </Button>
        }
      >
        <form
          id="proctor-unlock-form"
          onSubmit={e => {
            void handleUnlockWithCode(e);
          }}
          data-testid="proctor-lock-modal"
        >
          <p
            style={{ color: 'var(--color-text-secondary)', lineHeight: 1.6, marginBottom: '1rem' }}
          >
            Your examination timer is paused at <strong>{formatTime(secondsRemaining)}</strong>. All
            saved answers are safely stored. Ask your supervising instructor to unlock your session
            remotely or enter the Supervisor Unlock Code below.
          </p>

          <Alert variant="danger" title="Lock Reason" style={{ marginBottom: '1rem' }}>
            <div>{attempt.lock_reason || 'Locked pending supervisor review.'}</div>
            <div style={{ marginTop: '0.25rem', fontSize: '0.8125rem' }}>
              Violations recorded: <strong>{attempt.violation_count ?? 1}</strong>
              {attempt.locked_at
                ? ` • Locked at ${new Date(attempt.locked_at).toLocaleTimeString()}`
                : ''}
            </div>
          </Alert>

          <Input
            label="Supervisor Unlock Code"
            type={showUnlockCode ? 'text' : 'password'}
            autoComplete="off"
            placeholder="Enter code provided by your supervisor"
            value={unlockCode}
            error={unlockError || undefined}
            onChange={e => {
              setUnlockCode(e.target.value);
              if (unlockError) setUnlockError(null);
            }}
            rightElement={
              <button
                type="button"
                className="input-suffix-btn"
                aria-label={showUnlockCode ? 'Hide unlock code' : 'Show unlock code'}
                aria-pressed={showUnlockCode}
                onClick={() => setShowUnlockCode(prev => !prev)}
              >
                {showUnlockCode ? 'Hide' : 'Show'}
              </button>
            }
          />
        </form>
      </Modal>

      {/* Blocking Pre-Exam / Continuous Readiness Gate (Camera + Single Face + Fullscreen) */}
      <Modal
        isOpen={showStrictReadinessModal}
        onClose={() => {}}
        variant={
          strictCameraGateRequired && (!cameraIsLive || !singleFaceVerified) ? 'danger' : 'default'
        }
        title={
          !fullscreenReady && (!strictCameraGateRequired || (cameraIsLive && singleFaceVerified))
            ? 'Fullscreen Mode Required'
            : 'Camera, Single Face & Fullscreen Required'
        }
        closeOnBackdrop={false}
        dismissible={false}
        hideCloseButton={true}
        footer={
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
            {strictCameraGateRequired && (!cameraIsLive || !singleFaceVerified) && (
              <Button
                variant="outline"
                isLoading={isCheckingCamera}
                onClick={() => {
                  void reconnectCamera();
                }}
              >
                {cameraIsLive ? 'Restart Camera Check' : 'Enable Camera'}
              </Button>
            )}
            {!fullscreenReady && (
              <Button
                variant="primary"
                onClick={() => {
                  void enterLockedFullscreen();
                }}
              >
                Enter Fullscreen to Continue
              </Button>
            )}
          </div>
        }
      >
        <div data-testid="strict-readiness-modal">
          <p
            style={{
              color: 'var(--color-text-secondary)',
              lineHeight: 1.5,
              marginBottom: '1rem',
            }}
          >
            The examination remains locked until every required check below passes (zero video is
            recorded or uploaded).
          </p>

          <ul
            style={{
              listStyle: 'none',
              padding: 0,
              margin: '0 0 1rem 0',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.5rem',
            }}
          >
            {strictCameraGateRequired && (
              <li
                style={{
                  padding: '0.5rem 0.75rem',
                  borderRadius: 'var(--radius-sm)',
                  border: `1px solid ${cameraIsLive ? 'var(--color-success-border)' : 'var(--color-danger-border)'}`,
                  backgroundColor: cameraIsLive
                    ? 'var(--color-success-bg)'
                    : 'var(--color-danger-bg)',
                  color: cameraIsLive ? 'var(--color-success-text)' : 'var(--color-danger)',
                  fontSize: '0.875rem',
                  fontWeight: 600,
                }}
              >
                {cameraIsLive
                  ? 'Camera Open & Live (No Recording)'
                  : `Camera Required: ${cameraError || 'Click "Enable Camera" to grant webcam access.'}`}
              </li>
            )}

            {strictCameraGateRequired && (
              <li
                style={{
                  padding: '0.5rem 0.75rem',
                  borderRadius: 'var(--radius-sm)',
                  border: `1px solid ${singleFaceVerified ? 'var(--color-success-border)' : 'var(--color-danger-border)'}`,
                  backgroundColor: singleFaceVerified
                    ? 'var(--color-success-bg)'
                    : 'var(--color-danger-bg)',
                  color: singleFaceVerified ? 'var(--color-success-text)' : 'var(--color-danger)',
                  fontSize: '0.875rem',
                  fontWeight: 600,
                }}
              >
                {singleFaceVerified
                  ? 'Single Face Verified (1 face in frame)'
                  : !cameraIsLive
                    ? 'Single Face Check Waiting for Camera'
                    : lastObservation === null
                      ? 'Analyzing camera feed for 1 face...'
                      : lastObservation.faceCount === 0
                        ? 'No Face Detected: look directly at your camera with good lighting.'
                        : lastObservation.faceCount && lastObservation.faceCount > 1
                          ? `${lastObservation.faceCount} Faces Detected: ensure only you are in view (avoid posters/mirrors).`
                          : 'Waiting for face detection result...'}
              </li>
            )}

            {attempt.require_fullscreen && (
              <li
                style={{
                  padding: '0.5rem 0.75rem',
                  borderRadius: 'var(--radius-sm)',
                  border: `1px solid ${fullscreenReady ? 'var(--color-success-border)' : 'var(--color-danger-border)'}`,
                  backgroundColor: fullscreenReady
                    ? 'var(--color-success-bg)'
                    : 'var(--color-danger-bg)',
                  color: fullscreenReady ? 'var(--color-success-text)' : 'var(--color-danger)',
                  fontSize: '0.875rem',
                  fontWeight: 600,
                }}
              >
                {fullscreenReady
                  ? 'Fullscreen Mode Active (Esc lock enabled where supported)'
                  : 'Fullscreen Required: click "Enter Fullscreen to Continue".'}
              </li>
            )}
          </ul>

          {strictCameraGateRequired && cameraIsLive && (
            <video
              ref={gateVideoRef}
              muted
              playsInline
              autoPlay
              width={320}
              height={200}
              style={{
                width: '100%',
                maxWidth: '320px',
                height: 'auto',
                borderRadius: 'var(--radius-md)',
                backgroundColor: '#0f172a',
                display: 'block',
                margin: '0 auto 0.75rem auto',
              }}
            />
          )}

          <p style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', margin: 0 }}>
            Chrome/Edge Keyboard Lock blocks accidental short Esc presses while fullscreen; browsers
            cannot permanently disable OS shortcuts like Alt+Tab or holding Esc, which immediately
            re-lock this screen and notify your supervisor.
          </p>
        </div>
      </Modal>

      {/* Bounded Technical Failure Pause & Camera Reconnect Modal */}
      <Modal
        isOpen={attempt.status === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT}
        onClose={() => {}}
        title="Examination Paused: Camera Technical Check Required"
        closeOnBackdrop={false}
        dismissible={false}
        hideCloseButton={true}
        footer={
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
            <Button
              variant="ghost"
              disabled={isReconnecting || isCheckingCamera}
              onClick={() => setShowSubmitModal(true)}
            >
              Submit Exam Now
            </Button>
            <Button
              variant="primary"
              isLoading={isReconnecting || isCheckingCamera}
              onClick={() => {
                void handleReconnectAndResume();
              }}
            >
              Reconnect &amp; Verify Camera
            </Button>
          </div>
        }
      >
        <p style={{ color: 'var(--color-text-secondary)', lineHeight: 1.6, marginBottom: '1rem' }}>
          Your examination timer is paused while the platform verifies your camera connection. All
          saved answers remain safely stored. Your remaining time (
          <strong>{formatTime(secondsRemaining)}</strong>) will be restored once the camera check
          succeeds.
        </p>

        {technicalPauseInfo?.incident.explanation && (
          <Alert variant="warning" style={{ marginBottom: '1rem' }}>
            <strong>Diagnostic Detail: </strong>
            {technicalPauseInfo.incident.explanation}
          </Alert>
        )}

        {attempt.technical_recovery_deadline_at && (
          <p
            style={{
              fontSize: '0.8125rem',
              color: 'var(--color-text-muted)',
              marginBottom: '0.75rem',
            }}
          >
            Bounded recovery deadline:{' '}
            <strong>{new Date(attempt.technical_recovery_deadline_at).toLocaleTimeString()}</strong>
            . If the camera cannot be restored, your instructor can arrange an extension or
            alternative assessment.
          </p>
        )}

        {reconnectError && (
          <Alert variant="danger" style={{ marginBottom: 0 }}>
            {reconnectError}
          </Alert>
        )}
      </Modal>
    </div>
  );
};
