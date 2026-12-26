import { useEffect, useRef, useCallback, useState } from 'react';
import { RISK_SCORING_CONSTANTS, TelemetryEventInput, TelemetryEventType } from '@safe-exam/shared';
import { api, ApiClientError } from '../../services/api.js';

const STORAGE_KEY_PREFIX = 'safe_exam_telemetry_queue_';

function createClientUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Standard UUIDv4 fallback for older environments
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
    const rand = (Math.random() * 16) | 0;
    const val = char === 'x' ? rand : (rand & 0x3) | 0x8;
    return val.toString(16);
  });
}

export function getTelemetryStorageKey(attemptId: string, studentId?: string): string {
  const accountScope = studentId && studentId.trim().length > 0 ? studentId.trim() : 'anon';
  return `${STORAGE_KEY_PREFIX}${accountScope}_${attemptId}`;
}

/**
 * Purges all persisted behavioral telemetry queues across all attempts/accounts
 * from localStorage (invoked on user sign-out or session invalidation).
 */
export function purgeAllTelemetryQueues(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(STORAGE_KEY_PREFIX)) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // Ignore storage access errors
  }
}

function resolveTargetElement(target: EventTarget | null): 'input' | 'stem' {
  if (!target || typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) {
    return 'stem';
  }
  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || target.isContentEditable) {
    return 'input';
  }
  return 'stem';
}

interface UseAttemptTelemetryOptions {
  attemptId?: string;
  studentId?: string;
  currentQuestionId?: string;
  enabled: boolean;
  requireFullscreen?: boolean;
  awayWarningSeconds?: number;
  blockClipboardAndShortcuts?: boolean;
  onServerHeartbeat?: (remainingSeconds: number) => void;
  onAttemptUnavailable?: () => void;
  onViolationEvent?: (
    eventType: TelemetryEventInput['event_type'],
    metadata?: Record<string, unknown>
  ) => void;
}

export function useAttemptTelemetry({
  attemptId,
  studentId,
  currentQuestionId,
  enabled,
  requireFullscreen = false,
  awayWarningSeconds = 20,
  blockClipboardAndShortcuts = false,
  onServerHeartbeat,
  onAttemptUnavailable,
  onViolationEvent,
}: UseAttemptTelemetryOptions) {
  const [bufferedCount, setBufferedCount] = useState(0);
  const [awayWarningActive, setAwayWarningActive] = useState(false);
  const [awayElapsedSeconds, setAwayElapsedSeconds] = useState(0);
  const [awayWarningCount, setAwayWarningCount] = useState(0);
  const [multiMonitorDetected, setMultiMonitorDetected] = useState(false);
  const awayWarnedThisIntervalRef = useRef<boolean>(false);
  const multiMonitorReportedRef = useRef<boolean>(false);

  const awayWarningActiveRef = useRef<boolean>(false);
  const awayElapsedSecondsRef = useRef<number>(0);

  const dismissAwayWarning = useCallback(() => {
    awayWarningActiveRef.current = false;
    setAwayWarningActive(false);
  }, []);
  const queueRef = useRef<TelemetryEventInput[]>([]);
  const seqRef = useRef<number>(0);
  const flushingRef = useRef<boolean>(false);
  const inFlightFlushRef = useRef<Promise<void> | null>(null);
  const inFlightHeartbeatRef = useRef<Promise<void> | null>(null);
  const currentQuestionIdRef = useRef<string | undefined>(currentQuestionId);
  const blurStartRef = useRef<number | null>(null);
  const hiddenStartRef = useRef<number | null>(null);
  const interruptionCountRef = useRef<number>(0);
  const activeAttemptIdRef = useRef<string | undefined>(attemptId);
  const onServerHeartbeatRef = useRef(onServerHeartbeat);
  const onAttemptUnavailableRef = useRef(onAttemptUnavailable);
  const onViolationEventRef = useRef(onViolationEvent);

  useEffect(() => {
    activeAttemptIdRef.current = attemptId;
  }, [attemptId]);

  useEffect(() => {
    currentQuestionIdRef.current = currentQuestionId;
  }, [currentQuestionId]);

  useEffect(() => {
    onServerHeartbeatRef.current = onServerHeartbeat;
  }, [onServerHeartbeat]);

  useEffect(() => {
    onAttemptUnavailableRef.current = onAttemptUnavailable;
  }, [onAttemptUnavailable]);

  useEffect(() => {
    onViolationEventRef.current = onViolationEvent;
  }, [onViolationEvent]);

  const persistQueue = useCallback(() => {
    if (!attemptId || typeof window === 'undefined') return;
    try {
      const key = getTelemetryStorageKey(attemptId, studentId);
      if (queueRef.current.length === 0) {
        window.localStorage.removeItem(key);
      } else {
        window.localStorage.setItem(key, JSON.stringify(queueRef.current));
      }
      setBufferedCount(queueRef.current.length);
    } catch {
      // Ignore storage quota issues cleanly
    }
  }, [attemptId, studentId]);

  const isStoppedRef = useRef<boolean>(false);

  const flushEvents = useCallback(async () => {
    if (inFlightFlushRef.current) {
      await inFlightFlushRef.current;
    }
    if (!attemptId || !enabled || flushingRef.current || queueRef.current.length === 0) {
      return;
    }

    flushingRef.current = true;
    const flushingAttemptId = attemptId;
    const run = (async () => {
      try {
        while (queueRef.current.length > 0 && activeAttemptIdRef.current === flushingAttemptId) {
          const batch = queueRef.current.slice(0, 50);
          await api.ingestTelemetryEvents(flushingAttemptId, batch);
          if (activeAttemptIdRef.current !== flushingAttemptId) {
            return;
          }
          const ids = new Set(batch.map(b => b.client_event_id));
          queueRef.current = queueRef.current.filter(ev => !ids.has(ev.client_event_id));
          persistQueue();
        }
      } catch (err) {
        if (activeAttemptIdRef.current !== flushingAttemptId) {
          return;
        }
        if (err instanceof ApiClientError && [403, 404, 409].includes(err.status)) {
          // Attempt is concluded, expired, or inaccessible: purge local queue and stop telemetry
          queueRef.current = [];
          persistQueue();
          isStoppedRef.current = true;
          onAttemptUnavailableRef.current?.();
        }
        // For transient network errors, retain unsent queue in memory and localStorage for retry
      } finally {
        flushingRef.current = false;
        inFlightFlushRef.current = null;
      }
    })();
    inFlightFlushRef.current = run;
    await run;
  }, [attemptId, enabled, persistQueue]);

  const enqueueEvent = useCallback(
    (
      eventType: TelemetryEventInput['event_type'],
      options?: {
        durationMs?: number;
        metadata?: TelemetryEventInput['metadata'];
        flushImmediately?: boolean;
      }
    ) => {
      if (!attemptId || !enabled) return;

      const event: TelemetryEventInput = {
        client_event_id: createClientUuid(),
        seq_num: seqRef.current++,
        event_type: eventType,
        question_id: currentQuestionIdRef.current || null,
        client_timestamp: new Date().toISOString(),
        duration_ms: options?.durationMs ?? null,
        metadata: options?.metadata || {},
      };

      queueRef.current.push(event);
      persistQueue();

      if (options?.flushImmediately || queueRef.current.length >= 5) {
        void flushEvents();
      }
    },
    [attemptId, enabled, flushEvents, persistQueue]
  );

  // Restore persisted queue on mount/reload (isolating memory state per attempt & student)
  useEffect(() => {
    queueRef.current = [];
    seqRef.current = 0;
    blurStartRef.current = null;
    hiddenStartRef.current = null;
    interruptionCountRef.current = 0;
    setBufferedCount(0);

    if (!attemptId || !enabled || typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(getTelemetryStorageKey(attemptId, studentId));
      if (raw) {
        const parsed = JSON.parse(raw) as TelemetryEventInput[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          queueRef.current = parsed;
          const maxSeq = parsed.reduce((max, item) => Math.max(max, item.seq_num || 0), -1);
          seqRef.current = maxSeq + 1;
          setBufferedCount(parsed.length);
          void flushEvents();
        }
      }
    } catch {
      // Ignore malformed stored queue
    }
  }, [attemptId, studentId, enabled, flushEvents]);

  // Attach behavioral listeners & periodic flush/heartbeat
  useEffect(() => {
    if (
      !attemptId ||
      !enabled ||
      typeof window === 'undefined' ||
      typeof document === 'undefined'
    ) {
      return;
    }

    const handleBlur = () => {
      if (blurStartRef.current === null) {
        blurStartRef.current = Date.now();
        interruptionCountRef.current += 1;
        enqueueEvent(TelemetryEventType.WINDOW_BLUR, {
          metadata: {
            event_source: 'blur',
            visibility_state:
              document.visibilityState === 'hidden' || document.visibilityState === 'visible'
                ? document.visibilityState
                : 'visible',
            away_streak_count: interruptionCountRef.current,
          },
          flushImmediately: true,
        });
        onViolationEventRef.current?.(TelemetryEventType.WINDOW_BLUR, {
          away_streak_count: interruptionCountRef.current,
        });
      }
    };

    const handleFocus = () => {
      if (blurStartRef.current !== null) {
        const durationMs = Math.max(0, Date.now() - blurStartRef.current);
        const microBlur = durationMs < RISK_SCORING_CONSTANTS.MICRO_BLUR_THRESHOLD_MS;
        const isProlonged = durationMs >= RISK_SCORING_CONSTANTS.PROLONGED_INTERRUPTION_MS;
        const isRepeated =
          interruptionCountRef.current >=
          RISK_SCORING_CONSTANTS.REPEATED_INTERRUPTION_COUNT_THRESHOLD;
        const durSec = Math.floor(durationMs / 1000);
        blurStartRef.current = null;
        awayWarnedThisIntervalRef.current = false;
        if (durSec >= awayWarningSeconds) {
          awayWarningActiveRef.current = true;
          awayElapsedSecondsRef.current = durSec;
          setAwayWarningActive(true);
          setAwayElapsedSeconds(durSec);
        } else if (!awayWarningActiveRef.current) {
          awayElapsedSecondsRef.current = durSec;
          setAwayElapsedSeconds(durSec);
        }
        enqueueEvent(TelemetryEventType.WINDOW_FOCUS, {
          durationMs,
          metadata: {
            duration_ms: durationMs,
            micro_blur: microBlur,
            event_source: 'focus',
            visibility_state: 'visible',
            away_streak_count: interruptionCountRef.current,
            reason: isProlonged
              ? 'PROLONGED_INTERRUPTION'
              : isRepeated
                ? 'REPEATED_INTERRUPTION'
                : undefined,
          },
        });
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        if (hiddenStartRef.current === null) {
          hiddenStartRef.current = Date.now();
          interruptionCountRef.current += 1;
          enqueueEvent(TelemetryEventType.TAB_HIDDEN, {
            metadata: {
              event_source: 'visibilitychange',
              visibility_state: 'hidden',
              away_streak_count: interruptionCountRef.current,
            },
            flushImmediately: true,
          });
          onViolationEventRef.current?.(TelemetryEventType.TAB_HIDDEN, {
            away_streak_count: interruptionCountRef.current,
          });
        }
      } else if (hiddenStartRef.current !== null) {
        const durationMs = Math.max(0, Date.now() - hiddenStartRef.current);
        const isProlonged = durationMs >= RISK_SCORING_CONSTANTS.PROLONGED_INTERRUPTION_MS;
        const isRepeated =
          interruptionCountRef.current >=
          RISK_SCORING_CONSTANTS.REPEATED_INTERRUPTION_COUNT_THRESHOLD;
        const durSec = Math.floor(durationMs / 1000);
        hiddenStartRef.current = null;
        awayWarnedThisIntervalRef.current = false;
        if (durSec >= awayWarningSeconds) {
          awayWarningActiveRef.current = true;
          awayElapsedSecondsRef.current = durSec;
          setAwayWarningActive(true);
          setAwayElapsedSeconds(durSec);
        }
        enqueueEvent(TelemetryEventType.TAB_VISIBLE, {
          durationMs,
          metadata: {
            duration_ms: durationMs,
            event_source: 'visibilitychange',
            visibility_state: 'visible',
            away_streak_count: interruptionCountRef.current,
            reason: isProlonged
              ? 'PROLONGED_INTERRUPTION'
              : isRepeated
                ? 'REPEATED_INTERRUPTION'
                : undefined,
          },
        });
      }
    };

    const handleFullscreenChange = () => {
      const isFullscreen = Boolean(document.fullscreenElement);
      if (!isFullscreen && requireFullscreen) {
        interruptionCountRef.current += 1;
        enqueueEvent(TelemetryEventType.FULLSCREEN_EXIT, {
          metadata: {
            event_source: 'fullscreenchange',
            fullscreen_active: false,
            away_streak_count: interruptionCountRef.current,
            reason:
              interruptionCountRef.current >=
              RISK_SCORING_CONSTANTS.REPEATED_INTERRUPTION_COUNT_THRESHOLD
                ? 'REPEATED_FULLSCREEN_EXIT'
                : 'FULLSCREEN_EXITED',
          },
          flushImmediately: true,
        });
        onViolationEventRef.current?.(TelemetryEventType.FULLSCREEN_EXIT, {
          away_streak_count: interruptionCountRef.current,
        });
      } else if (isFullscreen && requireFullscreen) {
        enqueueEvent(TelemetryEventType.FULLSCREEN_ENTER, {
          metadata: {
            event_source: 'fullscreenchange',
            fullscreen_active: true,
          },
        });
      }
    };

    // Zero-payload clipboard monitoring & optional strict copy/cut/paste blocking
    const handleCopy = (e: ClipboardEvent) => {
      if (blockClipboardAndShortcuts) {
        e.preventDefault();
      }
      const targetElement = resolveTargetElement(e.target);
      enqueueEvent(TelemetryEventType.CLIPBOARD_COPY, {
        metadata: { target_element: targetElement, blocked: blockClipboardAndShortcuts },
        flushImmediately: blockClipboardAndShortcuts,
      });
      if (blockClipboardAndShortcuts) {
        onViolationEventRef.current?.(TelemetryEventType.CLIPBOARD_COPY, {
          target_element: targetElement,
          blocked: true,
        });
      }
    };

    const handlePaste = (e: ClipboardEvent) => {
      if (blockClipboardAndShortcuts) {
        e.preventDefault();
      }
      const targetElement = resolveTargetElement(e.target);
      enqueueEvent(TelemetryEventType.CLIPBOARD_PASTE, {
        metadata: { target_element: targetElement, blocked: blockClipboardAndShortcuts },
        flushImmediately: blockClipboardAndShortcuts,
      });
      if (blockClipboardAndShortcuts) {
        onViolationEventRef.current?.(TelemetryEventType.CLIPBOARD_PASTE, {
          target_element: targetElement,
          blocked: true,
        });
      }
    };

    const handleCut = (e: ClipboardEvent) => {
      if (blockClipboardAndShortcuts) {
        e.preventDefault();
      }
      const targetElement = resolveTargetElement(e.target);
      enqueueEvent(TelemetryEventType.CLIPBOARD_CUT, {
        metadata: { target_element: targetElement, blocked: blockClipboardAndShortcuts },
        flushImmediately: blockClipboardAndShortcuts,
      });
      if (blockClipboardAndShortcuts) {
        onViolationEventRef.current?.(TelemetryEventType.CLIPBOARD_CUT, {
          target_element: targetElement,
          blocked: true,
        });
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const ctrlOrMeta = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const targetElement = resolveTargetElement(e.target);
      let detected: string | null = null;
      let shouldBlock = false;

      if (ctrlOrMeta && ['c', 'v', 'x', 'p', 's', 'u'].includes(key)) {
        detected = `${e.metaKey ? 'Meta' : 'Ctrl'}+${key.toUpperCase()}`;
        shouldBlock = blockClipboardAndShortcuts;
      } else if (ctrlOrMeta && key === 'a' && targetElement !== 'input') {
        detected = `${e.metaKey ? 'Meta' : 'Ctrl'}+A`;
        shouldBlock = blockClipboardAndShortcuts;
      } else if (ctrlOrMeta && key === 'f') {
        detected = `${e.metaKey ? 'Meta' : 'Ctrl'}+F`;
      } else if (ctrlOrMeta && e.shiftKey && ['i', 'j', 'c'].includes(key)) {
        detected = `Ctrl+Shift+${key.toUpperCase()}`;
        shouldBlock = blockClipboardAndShortcuts;
      } else if (e.key === 'F12' || e.key === 'PrintScreen') {
        detected = e.key;
        shouldBlock = blockClipboardAndShortcuts;
      }

      if (detected) {
        if (shouldBlock) {
          e.preventDefault();
        }
        enqueueEvent(TelemetryEventType.KEYBOARD_SHORTCUT, {
          metadata: { shortcut: detected, blocked: shouldBlock },
          flushImmediately: shouldBlock,
        });
        if (shouldBlock) {
          onViolationEventRef.current?.(TelemetryEventType.KEYBOARD_SHORTCUT, {
            shortcut: detected,
            blocked: true,
          });
        }
      }
    };

    window.addEventListener('blur', handleBlur);
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('copy', handleCopy);
    document.addEventListener('paste', handlePaste);
    document.addEventListener('cut', handleCut);
    document.addEventListener('keydown', handleKeyDown);

    isStoppedRef.current = false;

    let flushTimer = 0;
    let heartbeatTimer = 0;

    const sendHeartbeat = () => {
      if (isStoppedRef.current) return;
      const promise = api
        .sendAttemptHeartbeat(attemptId)
        .then(res => onServerHeartbeatRef.current?.(res.remaining_seconds))
        .catch(err => {
          if (err instanceof ApiClientError && [403, 404, 409].includes(err.status)) {
            isStoppedRef.current = true;
            window.clearInterval(flushTimer);
            window.clearInterval(heartbeatTimer);
            onAttemptUnavailableRef.current?.();
          }
        })
        .finally(() => {
          if (inFlightHeartbeatRef.current === promise) {
            inFlightHeartbeatRef.current = null;
          }
        });
      inFlightHeartbeatRef.current = promise;
    };

    // Send an immediate initial heartbeat so COMPLETE telemetry is established on session load
    sendHeartbeat();

    flushTimer = window.setInterval(() => {
      if (!isStoppedRef.current) {
        void flushEvents();
      }
    }, 10_000);

    heartbeatTimer = window.setInterval(() => {
      if (!isStoppedRef.current) {
        sendHeartbeat();
      }
    }, RISK_SCORING_CONSTANTS.HEARTBEAT_INTERVAL_SECONDS * 1000);

    // Feature-detected multi-monitor hint (graceful no-op when unsupported)
    if (
      !multiMonitorReportedRef.current &&
      typeof window.screen === 'object' &&
      'isExtended' in window.screen &&
      (window.screen as Screen & { isExtended?: boolean }).isExtended === true
    ) {
      multiMonitorReportedRef.current = true;
      setMultiMonitorDetected(true);
      enqueueEvent(TelemetryEventType.MULTI_MONITOR_DETECTED, {
        metadata: { event_source: 'screen_detection' },
        flushImmediately: true,
      });
    }

    const awayCheckTimer = window.setInterval(() => {
      const startMs = hiddenStartRef.current ?? blurStartRef.current;
      if (startMs === null) {
        return;
      }
      const elapsedSec = Math.floor((Date.now() - startMs) / 1000);
      setAwayElapsedSeconds(elapsedSec);
      if (elapsedSec >= awayWarningSeconds && !awayWarnedThisIntervalRef.current) {
        awayWarnedThisIntervalRef.current = true;
        awayWarningActiveRef.current = true;
        awayElapsedSecondsRef.current = elapsedSec;
        setAwayWarningActive(true);
        setAwayElapsedSeconds(elapsedSec);
        setAwayWarningCount(prev => prev + 1);
        enqueueEvent(TelemetryEventType.AWAY_TIMEOUT_WARNING, {
          durationMs: elapsedSec * 1000,
          metadata: {
            event_source: hiddenStartRef.current !== null ? 'visibilitychange' : 'blur',
            duration_ms: elapsedSec * 1000,
          },
          flushImmediately: true,
        });
        onViolationEventRef.current?.(TelemetryEventType.AWAY_TIMEOUT_WARNING, {
          duration_ms: elapsedSec * 1000,
        });
      }
    }, 1000);

    return () => {
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('copy', handleCopy);
      document.removeEventListener('paste', handlePaste);
      document.removeEventListener('cut', handleCut);
      document.removeEventListener('keydown', handleKeyDown);
      window.clearInterval(flushTimer);
      window.clearInterval(heartbeatTimer);
      window.clearInterval(awayCheckTimer);
    };
  }, [
    attemptId,
    enabled,
    requireFullscreen,
    awayWarningSeconds,
    blockClipboardAndShortcuts,
    enqueueEvent,
    flushEvents,
  ]);

  const flushAndClear = useCallback(async () => {
    isStoppedRef.current = true;
    if (inFlightHeartbeatRef.current) {
      await inFlightHeartbeatRef.current;
    }
    if (inFlightFlushRef.current) {
      await inFlightFlushRef.current;
    }
    await flushEvents();
    if (attemptId && typeof window !== 'undefined') {
      try {
        window.localStorage.removeItem(getTelemetryStorageKey(attemptId, studentId));
      } catch {
        // Ignore cleanup errors
      }
    }
  }, [attemptId, studentId, flushEvents]);

  const emitDiagnosticEvent = useCallback(
    (eventType: TelemetryEventInput['event_type'], metadata?: TelemetryEventInput['metadata']) => {
      enqueueEvent(eventType, { metadata, flushImmediately: true });
    },
    [enqueueEvent]
  );

  return {
    bufferedCount,
    awayWarningActive,
    awayElapsedSeconds,
    awayWarningCount,
    multiMonitorDetected,
    dismissAwayWarning,
    flushTelemetry: flushAndClear,
    emitDiagnosticEvent,
  };
}
