import { isIP } from 'node:net';
import { PoolClient } from 'pg';
import {
  AttemptTelemetryEventRecord,
  CameraCoverage,
  CameraStatus,
  ExamAttemptStatus,
  INTEGRITY_RISK_DISCLAIMER,
  IncidentClassification,
  IncidentRecoveryStatus,
  IncidentResolutionAction,
  InstructorAttemptInvestigationDetail,
  InstructorAttemptsQueryParams,
  InstructorExamAttemptIntegrityRow,
  InstructorExamIntegrityListResponse,
  InstructorIntegrityOverviewResponse,
  IntegrityDisposition,
  IntegrityReviewAuditEntry,
  RISK_SCORING_CONSTANTS,
  ResolveTechnicalIncidentInput,
  ReviewIntegrityInput,
  RiskAssessmentSummary,
  RiskBand,
  RiskEvaluationSummary,
  RiskFactorCategory,
  RiskFactorDetail,
  Role,
  TechnicalIncidentRecord,
  TelemetryCompleteness,
  TelemetryEventType,
} from '@safe-exam/shared';
import { pool } from '../../config/database.js';
import { AppError } from '../../middleware/errorHandler.js';
import { publishProctoringEvent } from '../proctoring/proctoring.ws.js';
import { serializeCsv } from '../../services/csv.util.js';
import type { AttemptActivityReport } from '@safe-exam/shared';

interface AwayInterval {
  startMs: number;
  endMs: number;
  correlatedCopyBlur: boolean;
}

function sanitizeRiskIp(ip?: string): string {
  if (!ip) return '127.0.0.1';
  const trimmed = ip.trim();
  if (trimmed === '::1' || trimmed === '::ffff:127.0.0.1') return '127.0.0.1';
  const normalized = trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
  return isIP(normalized) !== 0 ? normalized : '127.0.0.1';
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function classifyBand(score: number, lowUpper: number, mediumUpper: number): RiskBand {
  if (score < lowUpper) {
    return RiskBand.LOW;
  }
  if (score < mediumUpper) {
    return RiskBand.MEDIUM;
  }
  return RiskBand.HIGH;
}

function countWords(text: string | null | undefined): number {
  if (!text) return 0;
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export class RiskService {
  /**
   * Computes deterministic, bounded behavioral risk assessment from raw attempt_events
   * and persists both risk_assessments and explainable risk_assessment_factors atomically.
   */
  public async computeAndPersistRiskAssessment(
    client: PoolClient,
    attemptId: string
  ): Promise<RiskAssessmentSummary> {
    const attemptRes = await client.query<{
      id: string;
      exam_id: string;
      status: ExamAttemptStatus;
      started_at: Date;
      expires_at: Date;
      submitted_at: Date | null;
    }>(
      `
      SELECT id, exam_id, status, started_at, expires_at, submitted_at
      FROM exam_attempts
      WHERE id = $1;
    `,
      [attemptId]
    );

    if (attemptRes.rows.length === 0) {
      throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Examination attempt not found');
    }

    const attempt = attemptRes.rows[0];
    const eventsRes = await client.query<{
      id: string;
      event_type: TelemetryEventType;
      question_id: string | null;
      client_timestamp: Date;
      server_received_at: Date;
      duration_ms: number | null;
      metadata: Record<string, unknown>;
    }>(
      `
      SELECT id, event_type, question_id, client_timestamp, server_received_at, duration_ms, metadata
      FROM attempt_events
      WHERE attempt_id = $1
      ORDER BY client_timestamp ASC, seq_num ASC, server_received_at ASC;
    `,
      [attemptId]
    );

    const answersRes = await client.query<{
      question_id: string;
      question_text: string;
      saved_at: Date;
    }>(
      `
      SELECT aa.question_id, q.question_text, aa.saved_at
      FROM attempt_answers aa
      JOIN questions q ON q.id = aa.question_id
      WHERE aa.attempt_id = $1
        AND (
          jsonb_array_length(aa.selected_options) > 0
          OR NULLIF(BTRIM(COALESCE(aa.text_answer, '')), '') IS NOT NULL
        )
      ORDER BY aa.saved_at ASC;
    `,
      [attemptId]
    );

    const events = eventsRes.rows;
    const attemptStartMs = new Date(attempt.started_at).getTime();
    const effectiveEndMs = attempt.submitted_at
      ? new Date(attempt.submitted_at).getTime()
      : Math.min(Date.now(), new Date(attempt.expires_at).getTime());

    const getEventTs = (ev: { client_timestamp: Date; server_received_at: Date }): number => {
      const sTs = new Date(ev.server_received_at).getTime();
      const cTs = new Date(ev.client_timestamp).getTime();
      if (!Number.isFinite(cTs) || cTs <= 0) {
        return sTs;
      }
      // Prevent client clock manipulation: disallow future timestamps (> sTs + 5s)
      // and bound retroactive drift to at most 5 minutes before server receipt.
      const maxFutureMs = sTs + 5_000;
      const minPastMs = sTs - 300_000;
      if (cTs > maxFutureMs) {
        return sTs;
      }
      if (cTs < minPastMs) {
        return minPastMs;
      }
      return cTs;
    };

    // 1. Pair focus & visibility transitions and build away intervals
    const rawIntervals: Array<{ startMs: number; endMs: number }> = [];
    let openBlur: { clientTs: number; serverTs: number } | null = null;
    let openHidden: { clientTs: number; serverTs: number } | null = null;

    const awayTriggerTimestamps: number[] = [];
    const awayReturnTimestamps: number[] = [];
    const copyEvents: Array<{ ts: number }> = [];
    const pasteEvents: Array<{ ts: number }> = [];
    const cutEvents: Array<{ ts: number }> = [];
    const shortcutEvents: Array<{ ts: number; shortcut?: string }> = [];
    const fullscreenExitEvents: number[] = [];
    const faceAbsentEvents: number[] = [];
    const multipleFacesEvents: number[] = [];
    const phoneDetectedEvents: Array<{ ts: number; confidence?: number; uncertainty?: string }> =
      [];
    const cameraDiagnosticEvents: Array<{ state?: string; reason?: string }> = [];
    const technicalIncidentEvents: number[] = [];
    let heartbeatCount = 0;
    let streamGapCount = 0;

    // Track per-question dwell reported via telemetry metadata
    const questionDwellMs = new Map<string, number>();

    for (const ev of events) {
      const ts = getEventTs(ev);
      const sTs = new Date(ev.server_received_at).getTime();
      const meta = ev.metadata || {};

      if (ev.question_id && typeof meta.dwell_ms === 'number' && meta.dwell_ms >= 0) {
        questionDwellMs.set(
          ev.question_id,
          (questionDwellMs.get(ev.question_id) || 0) + meta.dwell_ms
        );
      }

      switch (ev.event_type) {
        case TelemetryEventType.WINDOW_BLUR: {
          awayTriggerTimestamps.push(ts);
          if (openBlur === null) {
            openBlur = { clientTs: ts, serverTs: sTs };
          }
          break;
        }
        case TelemetryEventType.WINDOW_FOCUS: {
          awayReturnTimestamps.push(ts);
          if (openBlur !== null) {
            const clientDurMs = Math.max(0, ts - openBlur.clientTs);
            const serverDeltaMs = Math.max(0, sTs - openBlur.serverTs);
            // Enforce server-observed duration floor (accounting for 10s batching window)
            const effectiveDurMs = Math.max(clientDurMs, serverDeltaMs - 10_000);
            rawIntervals.push({
              startMs: openBlur.clientTs,
              endMs: openBlur.clientTs + effectiveDurMs,
            });
            openBlur = null;
          } else if (typeof ev.duration_ms === 'number' && ev.duration_ms > 0) {
            rawIntervals.push({ startMs: ts - ev.duration_ms, endMs: ts });
          }
          break;
        }
        case TelemetryEventType.TAB_HIDDEN: {
          awayTriggerTimestamps.push(ts);
          if (openHidden === null) {
            openHidden = { clientTs: ts, serverTs: sTs };
          }
          break;
        }
        case TelemetryEventType.TAB_VISIBLE: {
          awayReturnTimestamps.push(ts);
          if (openHidden !== null) {
            const clientDurMs = Math.max(0, ts - openHidden.clientTs);
            const serverDeltaMs = Math.max(0, sTs - openHidden.serverTs);
            const effectiveDurMs = Math.max(clientDurMs, serverDeltaMs - 10_000);
            rawIntervals.push({
              startMs: openHidden.clientTs,
              endMs: openHidden.clientTs + effectiveDurMs,
            });
            openHidden = null;
          } else if (typeof ev.duration_ms === 'number' && ev.duration_ms > 0) {
            rawIntervals.push({ startMs: ts - ev.duration_ms, endMs: ts });
          }
          break;
        }
        case TelemetryEventType.CLIPBOARD_COPY:
          copyEvents.push({ ts });
          break;
        case TelemetryEventType.CLIPBOARD_PASTE:
          pasteEvents.push({ ts });
          break;
        case TelemetryEventType.CLIPBOARD_CUT:
          cutEvents.push({ ts });
          break;
        case TelemetryEventType.KEYBOARD_SHORTCUT:
          shortcutEvents.push({
            ts,
            shortcut: typeof meta.shortcut === 'string' ? meta.shortcut : undefined,
          });
          break;
        case TelemetryEventType.FULLSCREEN_EXIT:
          fullscreenExitEvents.push(ts);
          break;
        case TelemetryEventType.FACE_ABSENT:
          faceAbsentEvents.push(ts);
          break;
        case TelemetryEventType.MULTIPLE_FACES:
          multipleFacesEvents.push(ts);
          break;
        case TelemetryEventType.PHONE_DETECTED:
          phoneDetectedEvents.push({
            ts,
            confidence: typeof meta.confidence === 'number' ? meta.confidence : undefined,
            uncertainty:
              typeof meta.uncertainty_reason === 'string' ? meta.uncertainty_reason : undefined,
          });
          break;
        case TelemetryEventType.CAMERA_DIAGNOSTIC:
          cameraDiagnosticEvents.push({
            state: typeof meta.camera_state === 'string' ? meta.camera_state : undefined,
            reason: typeof meta.reason === 'string' ? meta.reason : undefined,
          });
          break;
        case TelemetryEventType.TECHNICAL_INCIDENT:
          technicalIncidentEvents.push(ts);
          break;
        case TelemetryEventType.HEARTBEAT:
          heartbeatCount++;
          break;
        case TelemetryEventType.TELEMETRY_STREAM_GAP:
          streamGapCount++;
          break;
      }
    }

    // Close trailing open intervals when concluded
    if (attempt.status !== ExamAttemptStatus.IN_PROGRESS) {
      if (openBlur !== null) {
        rawIntervals.push({
          startMs: openBlur.clientTs,
          endMs: Math.max(openBlur.clientTs, effectiveEndMs),
        });
      }
      if (openHidden !== null) {
        rawIntervals.push({
          startMs: openHidden.clientTs,
          endMs: Math.max(openHidden.clientTs, effectiveEndMs),
        });
      }
    }

    // Interval Union Merging (prevents double-counting simultaneous blur + visibility hidden)
    rawIntervals.sort((a, b) => a.startMs - b.startMs);
    const mergedIntervals: AwayInterval[] = [];
    for (const iv of rawIntervals) {
      if (mergedIntervals.length === 0) {
        mergedIntervals.push({ ...iv, correlatedCopyBlur: false });
      } else {
        const last = mergedIntervals[mergedIntervals.length - 1];
        if (iv.startMs <= last.endMs) {
          last.endMs = Math.max(last.endMs, iv.endMs);
        } else {
          mergedIntervals.push({ ...iv, correlatedCopyBlur: false });
        }
      }
    }

    // 2. Copy -> Blur/Hidden Correlation within 10s (1.5x multiplier)
    let copyBlurCorrelatedCount = 0;
    const correlatedCopyIndices = new Set<number>();

    copyEvents.forEach((copyEv, idx) => {
      const matchedAwayTs = awayTriggerTimestamps.find(
        awayTs =>
          awayTs >= copyEv.ts &&
          awayTs - copyEv.ts <= RISK_SCORING_CONSTANTS.COPY_BLUR_CORRELATION_WINDOW_MS
      );
      if (matchedAwayTs !== undefined) {
        correlatedCopyIndices.add(idx);
        copyBlurCorrelatedCount++;
        const matchedInterval = mergedIntervals.find(
          iv =>
            (matchedAwayTs >= iv.startMs && matchedAwayTs <= iv.endMs) ||
            Math.abs(iv.startMs - matchedAwayTs) <= 1000
        );
        if (matchedInterval) {
          matchedInterval.correlatedCopyBlur = true;
        }
      }
    });

    const correlatedPasteIndices = new Set<number>();
    pasteEvents.forEach((pasteEv, idx) => {
      const matchedReturn = awayReturnTimestamps.some(
        retTs => pasteEv.ts >= retTs && pasteEv.ts - retTs <= 15_000
      );
      if (matchedReturn) {
        correlatedPasteIndices.add(idx);
      }
    });

    // 3. Score Categories & Explainable Factors
    const factors: RiskFactorDetail[] = [];

    // 3a. TAB_WINDOW (Cap = 35.0)
    let microBlurCount = 0;
    let regularAwayCount = 0;
    let totalAwayDurationMs = 0;
    let microBlurPoints = 0;
    let regularAwayBasePoints = 0;
    let regularAwayDurationPoints = 0;
    let correlatedBlurExtraPoints = 0;

    for (const iv of mergedIntervals) {
      const durMs = Math.max(0, iv.endMs - iv.startMs);
      totalAwayDurationMs += durMs;

      if (durMs < RISK_SCORING_CONSTANTS.MICRO_BLUR_THRESHOLD_MS) {
        microBlurCount++;
        microBlurPoints += 4.0 * RISK_SCORING_CONSTANTS.MICRO_BLUR_MULTIPLIER;
      } else {
        regularAwayCount++;
        regularAwayBasePoints += 4.0;
        if (iv.correlatedCopyBlur) {
          correlatedBlurExtraPoints += 4.0 * (RISK_SCORING_CONSTANTS.COPY_BLUR_MULTIPLIER - 1.0);
        }
        regularAwayDurationPoints += Math.min(8.0, (durMs / 1000 / 10) * 1.5);
      }
    }

    const shortcutPoints = Math.min(9.0, shortcutEvents.length * 1.5);
    const fullscreenExitPoints = Math.min(8.0, fullscreenExitEvents.length * 2.5);

    const rawTabTotal =
      microBlurPoints +
      regularAwayBasePoints +
      regularAwayDurationPoints +
      correlatedBlurExtraPoints +
      shortcutPoints +
      fullscreenExitPoints;

    const tabScore = round2(Math.min(RISK_SCORING_CONSTANTS.CAP_TAB_WINDOW, rawTabTotal));

    if (regularAwayCount > 0) {
      const ratio = rawTabTotal > 0 ? tabScore / rawTabTotal : 1;
      const pts = round2((regularAwayBasePoints + regularAwayDurationPoints) * ratio);
      factors.push({
        category: RiskFactorCategory.TAB_WINDOW,
        factor_key: 'FOCUS_LOSS_INTERVALS',
        severity_multiplier: 1.0,
        points_added: pts,
        details: {
          interval_count: regularAwayCount,
          total_away_seconds: round2(totalAwayDurationMs / 1000),
          raw_points: round2(regularAwayBasePoints + regularAwayDurationPoints),
        },
      });
    }

    if (microBlurCount > 0) {
      const ratio = rawTabTotal > 0 ? tabScore / rawTabTotal : 1;
      factors.push({
        category: RiskFactorCategory.TAB_WINDOW,
        factor_key: 'MICRO_BLUR_DISCOUNTED',
        severity_multiplier: RISK_SCORING_CONSTANTS.MICRO_BLUR_MULTIPLIER,
        points_added: round2(microBlurPoints * ratio),
        details: {
          micro_blur_count: microBlurCount,
          threshold_ms: RISK_SCORING_CONSTANTS.MICRO_BLUR_THRESHOLD_MS,
        },
      });
    }

    if (correlatedBlurExtraPoints > 0) {
      const ratio = rawTabTotal > 0 ? tabScore / rawTabTotal : 1;
      factors.push({
        category: RiskFactorCategory.TAB_WINDOW,
        factor_key: 'COPY_THEN_BLUR_COUPLING',
        severity_multiplier: RISK_SCORING_CONSTANTS.COPY_BLUR_MULTIPLIER,
        points_added: round2(correlatedBlurExtraPoints * ratio),
        details: {
          correlated_count: copyBlurCorrelatedCount,
          window_ms: RISK_SCORING_CONSTANTS.COPY_BLUR_CORRELATION_WINDOW_MS,
        },
      });
    }

    if (shortcutEvents.length > 0) {
      const ratio = rawTabTotal > 0 ? tabScore / rawTabTotal : 1;
      factors.push({
        category: RiskFactorCategory.TAB_WINDOW,
        factor_key: 'RESTRICTED_SHORTCUTS',
        severity_multiplier: 1.0,
        points_added: round2(shortcutPoints * ratio),
        details: {
          shortcut_count: shortcutEvents.length,
          shortcuts: Array.from(new Set(shortcutEvents.map(s => s.shortcut).filter(Boolean))).slice(
            0,
            10
          ),
        },
      });
    }

    if (fullscreenExitEvents.length > 0) {
      const ratio = rawTabTotal > 0 ? tabScore / rawTabTotal : 1;
      factors.push({
        category: RiskFactorCategory.TAB_WINDOW,
        factor_key: 'FULLSCREEN_EXIT_OBSERVED',
        severity_multiplier: 1.0,
        points_added: round2(fullscreenExitPoints * ratio),
        details: {
          fullscreen_exit_count: fullscreenExitEvents.length,
          classification: IncidentClassification.BEHAVIORAL_ANOMALY,
        },
      });
    }

    const prolongedInterruptionCount = mergedIntervals.filter(
      iv => iv.endMs - iv.startMs >= RISK_SCORING_CONSTANTS.PROLONGED_INTERRUPTION_MS
    ).length;
    const totalInterruptionCount = regularAwayCount + fullscreenExitEvents.length;
    if (
      prolongedInterruptionCount > 0 ||
      totalInterruptionCount >= RISK_SCORING_CONSTANTS.REPEATED_INTERRUPTION_COUNT_THRESHOLD
    ) {
      factors.push({
        category: RiskFactorCategory.TAB_WINDOW,
        factor_key: 'REPEATED_OR_PROLONGED_INTERRUPTIONS',
        severity_multiplier: 0.0,
        points_added: 0.0,
        details: {
          total_interruptions: totalInterruptionCount,
          prolonged_interruptions: prolongedInterruptionCount,
          prolonged_threshold_ms: RISK_SCORING_CONSTANTS.PROLONGED_INTERRUPTION_MS,
          repeated_threshold_count: RISK_SCORING_CONSTANTS.REPEATED_INTERRUPTION_COUNT_THRESHOLD,
        },
      });
    }

    // 3b. CLIPBOARD (Cap = 20.0)
    const correlatedCopies = correlatedCopyIndices.size;
    const uncorrelatedCopies = copyEvents.length - correlatedCopies;
    const correlatedPastes = correlatedPasteIndices.size;
    const uncorrelatedPastes = pasteEvents.length - correlatedPastes;

    const copyRawPts =
      uncorrelatedCopies * 2.0 +
      correlatedCopies * 2.0 * RISK_SCORING_CONSTANTS.COPY_BLUR_MULTIPLIER;
    const pasteRawPts =
      uncorrelatedPastes * 3.5 +
      correlatedPastes * 3.5 * RISK_SCORING_CONSTANTS.COPY_BLUR_MULTIPLIER;
    const cutRawPts = cutEvents.length * 2.0;

    const rawClipTotal = copyRawPts + pasteRawPts + cutRawPts;
    const clipboardScore = round2(Math.min(RISK_SCORING_CONSTANTS.CAP_CLIPBOARD, rawClipTotal));

    if (copyEvents.length > 0) {
      const ratio = rawClipTotal > 0 ? clipboardScore / rawClipTotal : 1;
      factors.push({
        category: RiskFactorCategory.CLIPBOARD,
        factor_key: correlatedCopies > 0 ? 'CLIPBOARD_COPY_CORRELATED' : 'CLIPBOARD_COPY',
        severity_multiplier:
          correlatedCopies > 0 ? RISK_SCORING_CONSTANTS.COPY_BLUR_MULTIPLIER : 1.0,
        points_added: round2(copyRawPts * ratio),
        details: {
          copy_count: copyEvents.length,
          correlated_copy_blur_count: correlatedCopies,
          zero_payload_enforced: true,
        },
      });
    }

    if (pasteEvents.length > 0) {
      const ratio = rawClipTotal > 0 ? clipboardScore / rawClipTotal : 1;
      factors.push({
        category: RiskFactorCategory.CLIPBOARD,
        factor_key: correlatedPastes > 0 ? 'CLIPBOARD_PASTE_POST_RETURN' : 'CLIPBOARD_PASTE',
        severity_multiplier:
          correlatedPastes > 0 ? RISK_SCORING_CONSTANTS.COPY_BLUR_MULTIPLIER : 1.0,
        points_added: round2(pasteRawPts * ratio),
        details: {
          paste_count: pasteEvents.length,
          post_return_correlated_count: correlatedPastes,
          zero_payload_enforced: true,
        },
      });
    }

    if (cutEvents.length > 0) {
      const ratio = rawClipTotal > 0 ? clipboardScore / rawClipTotal : 1;
      factors.push({
        category: RiskFactorCategory.CLIPBOARD,
        factor_key: 'CLIPBOARD_CUT',
        severity_multiplier: 1.0,
        points_added: round2(cutRawPts * ratio),
        details: {
          cut_count: cutEvents.length,
          zero_payload_enforced: true,
        },
      });
    }

    // 3c. TIMING (Cap = 15.0)
    let rapidAnswerCount = 0;
    const answers = answersRes.rows;

    for (let i = 0; i < answers.length; i++) {
      const ans = answers[i];
      const words = countWords(ans.question_text);
      if (words >= RISK_SCORING_CONSTANTS.RAPID_ANSWER_MIN_WORDS) {
        const recordedDwell = questionDwellMs.get(ans.question_id);
        const estimatedDwell =
          recordedDwell !== undefined
            ? recordedDwell
            : i === 0
              ? new Date(ans.saved_at).getTime() - attemptStartMs
              : new Date(ans.saved_at).getTime() - new Date(answers[i - 1].saved_at).getTime();

        if (
          estimatedDwell >= 0 &&
          estimatedDwell < RISK_SCORING_CONSTANTS.RAPID_ANSWER_THRESHOLD_MS
        ) {
          rapidAnswerCount++;
        }
      }
    }

    const totalAttemptMs = Math.max(0, effectiveEndMs - attemptStartMs);
    const hasRapidCompletionBurst =
      attempt.status !== ExamAttemptStatus.IN_PROGRESS &&
      answers.length >= 3 &&
      totalAttemptMs < 15_000 &&
      rapidAnswerCount > 0;

    const rapidAnsRawPts = rapidAnswerCount * 5.0;
    const rapidBurstRawPts = hasRapidCompletionBurst ? 5.0 : 0.0;
    const rawTimeTotal = rapidAnsRawPts + rapidBurstRawPts;
    const timeScore = round2(Math.min(RISK_SCORING_CONSTANTS.CAP_TIMING, rawTimeTotal));

    if (rapidAnswerCount > 0) {
      const ratio = rawTimeTotal > 0 ? timeScore / rawTimeTotal : 1;
      factors.push({
        category: RiskFactorCategory.TIMING,
        factor_key: 'RAPID_ANSWER_ON_LONG_PROMPT',
        severity_multiplier: 1.0,
        points_added: round2(rapidAnsRawPts * ratio),
        details: {
          rapid_answer_count: rapidAnswerCount,
          min_word_threshold: RISK_SCORING_CONSTANTS.RAPID_ANSWER_MIN_WORDS,
          dwell_threshold_ms: RISK_SCORING_CONSTANTS.RAPID_ANSWER_THRESHOLD_MS,
        },
      });
    }

    if (hasRapidCompletionBurst) {
      const ratio = rawTimeTotal > 0 ? timeScore / rawTimeTotal : 1;
      factors.push({
        category: RiskFactorCategory.TIMING,
        factor_key: 'RAPID_SUBMISSION_BURST',
        severity_multiplier: 1.0,
        points_added: round2(rapidBurstRawPts * ratio),
        details: {
          answered_count: answers.length,
          attempt_duration_seconds: round2(totalAttemptMs / 1000),
        },
      });
    }

    if (streamGapCount > 0) {
      // Strictly non-punitive (0 risk points added)
      factors.push({
        category: RiskFactorCategory.TIMING,
        factor_key: 'TELEMETRY_STREAM_GAP_OBSERVED',
        severity_multiplier: 0.0,
        points_added: 0.0,
        details: {
          gap_count: streamGapCount,
          note: 'Heartbeat silence (>45s) observed while answers were saved; 0 penalty points assigned.',
        },
      });
    }

    if (cameraDiagnosticEvents.length > 0 || technicalIncidentEvents.length > 0) {
      // Strictly non-punitive: confirmed or logged camera technical failures add 0 penalty points
      factors.push({
        category: RiskFactorCategory.FACE_PRESENCE,
        factor_key: 'CAMERA_TECHNICAL_DIAGNOSTIC_OBSERVED',
        severity_multiplier: 0.0,
        points_added: 0.0,
        details: {
          diagnostic_event_count: cameraDiagnosticEvents.length,
          technical_incident_count: technicalIncidentEvents.length,
          classification: IncidentClassification.CONFIRMED_TECHNICAL_FAILURE,
          note: 'Technical camera diagnostics and pause events assign 0 behavioral penalty points.',
        },
      });
    }

    // 4. Common Risk Index & Completeness
    const commonRiskScore = round2(
      Math.min(RISK_SCORING_CONSTANTS.COMMON_RISK_INDEX_MAX, tabScore + clipboardScore + timeScore)
    );
    const commonRiskBand = classifyBand(
      commonRiskScore,
      RISK_SCORING_CONSTANTS.THRESHOLD_LOW_UPPER,
      RISK_SCORING_CONSTANTS.THRESHOLD_MEDIUM_UPPER
    );

    const clientEvents = events.filter(
      ev => ev.event_type !== TelemetryEventType.TELEMETRY_STREAM_GAP
    );

    let telemetryCompleteness = TelemetryCompleteness.COMPLETE;
    if (clientEvents.length === 0) {
      telemetryCompleteness = TelemetryCompleteness.UNAVAILABLE;
    } else if (
      streamGapCount > 0 ||
      (totalAttemptMs >= RISK_SCORING_CONSTANTS.HEARTBEAT_GAP_WATCHDOG_SECONDS * 1000 &&
        heartbeatCount === 0 &&
        attempt.status !== ExamAttemptStatus.IN_PROGRESS &&
        attempt.status !== ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT)
    ) {
      telemetryCompleteness = TelemetryCompleteness.PARTIAL;
    }

    // 5. Decoupled Camera Coverage (never conflated into R_common)
    const hasCameraTelemetry =
      faceAbsentEvents.length > 0 ||
      multipleFacesEvents.length > 0 ||
      phoneDetectedEvents.length > 0;
    const cameraCoverage = hasCameraTelemetry
      ? CameraCoverage.AVAILABLE
      : CameraCoverage.UNAVAILABLE;
    const cameraStatus = hasCameraTelemetry ? CameraStatus.MONITORED : CameraStatus.NOT_MONITORED;

    let cameraScore: number | null = null;
    let cameraRiskBand: RiskBand | null = null;
    let referenceCompositeScore: number | null = null;

    if (hasCameraTelemetry) {
      const phoneRawPts = phoneDetectedEvents.reduce((acc, ev) => {
        const conf = typeof ev.confidence === 'number' ? ev.confidence : 0.7;
        return acc + (conf >= 0.65 ? 5.0 * conf : 1.5);
      }, 0);
      cameraScore = round2(
        Math.min(
          RISK_SCORING_CONSTANTS.FACE_PRESENCE_MAX,
          faceAbsentEvents.length * 3.0 + multipleFacesEvents.length * 8.0 + phoneRawPts
        )
      );
      cameraRiskBand = classifyBand(cameraScore, 9.0, 21.0);
      referenceCompositeScore = round2(Math.min(100.0, commonRiskScore + cameraScore));

      if (cameraScore > 0) {
        factors.push({
          category: RiskFactorCategory.FACE_PRESENCE,
          factor_key:
            multipleFacesEvents.length > 0
              ? 'MULTIPLE_FACES_DETECTED'
              : phoneDetectedEvents.length > 0
                ? 'SECONDARY_DEVICE_PROBABILISTIC_INDICATOR'
                : 'FACE_ABSENCE_OBSERVED',
          severity_multiplier: 1.0,
          points_added: cameraScore,
          details: {
            face_absent_count: faceAbsentEvents.length,
            multiple_faces_count: multipleFacesEvents.length,
            phone_detected_count: phoneDetectedEvents.length,
            probabilistic_notice:
              phoneDetectedEvents.length > 0
                ? 'On-device phone detection is probabilistic and requires human verification.'
                : undefined,
          },
        });
      }
    }

    const evaluationSummary: RiskEvaluationSummary = {
      disclaimer: INTEGRITY_RISK_DISCLAIMER,
      away_interval_count: mergedIntervals.length,
      away_duration_ms: totalAwayDurationMs,
      micro_blur_count: microBlurCount,
      clipboard_events_count: copyEvents.length + pasteEvents.length + cutEvents.length,
      copy_blur_correlated_count: copyBlurCorrelatedCount,
      shortcut_count: shortcutEvents.length,
      rapid_answer_count: rapidAnswerCount,
      stream_gap_count: streamGapCount,
      heartbeat_count: heartbeatCount,
      computed_at: new Date().toISOString(),
    };

    const upsertRes = await client.query<{ id: string; assessed_at: Date }>(
      `
      INSERT INTO risk_assessments (
        attempt_id,
        common_risk_score,
        common_risk_band,
        telemetry_completeness,
        tab_score,
        clipboard_score,
        time_score,
        camera_coverage,
        camera_status,
        camera_score,
        camera_risk_band,
        reference_composite_score,
        evaluation_summary,
        assessed_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, NOW())
      ON CONFLICT (attempt_id) DO UPDATE SET
        common_risk_score = EXCLUDED.common_risk_score,
        common_risk_band = EXCLUDED.common_risk_band,
        telemetry_completeness = EXCLUDED.telemetry_completeness,
        tab_score = EXCLUDED.tab_score,
        clipboard_score = EXCLUDED.clipboard_score,
        time_score = EXCLUDED.time_score,
        camera_coverage = EXCLUDED.camera_coverage,
        camera_status = EXCLUDED.camera_status,
        camera_score = EXCLUDED.camera_score,
        camera_risk_band = EXCLUDED.camera_risk_band,
        reference_composite_score = EXCLUDED.reference_composite_score,
        evaluation_summary = EXCLUDED.evaluation_summary,
        assessed_at = NOW()
      RETURNING id, assessed_at;
    `,
      [
        attemptId,
        commonRiskScore,
        commonRiskBand,
        telemetryCompleteness,
        tabScore,
        clipboardScore,
        timeScore,
        cameraCoverage,
        cameraStatus,
        cameraScore,
        cameraRiskBand,
        referenceCompositeScore,
        JSON.stringify(evaluationSummary),
      ]
    );

    const riskAssessmentId = upsertRes.rows[0].id;
    const calculatedAt = upsertRes.rows[0].assessed_at.toISOString();

    await client.query(`DELETE FROM risk_assessment_factors WHERE assessment_id = $1;`, [
      riskAssessmentId,
    ]);

    for (const factor of factors) {
      const inserted = await client.query<{ id: string }>(
        `
        INSERT INTO risk_assessment_factors (
          assessment_id,
          category,
          factor_key,
          severity_multiplier,
          points_added,
          details
        )
        VALUES ($1, $2, $3, $4, $5, $6::jsonb)
        RETURNING id;
      `,
        [
          riskAssessmentId,
          factor.category,
          factor.factor_key,
          factor.severity_multiplier,
          factor.points_added,
          JSON.stringify(factor.details),
        ]
      );
      factor.id = inserted.rows[0].id;
    }

    void publishProctoringEvent(attempt.exam_id, {
      type: 'RISK_UPDATED',
      exam_id: attempt.exam_id,
      attempt_id: attemptId,
      timestamp: calculatedAt,
      payload: {
        common_risk_score: commonRiskScore,
        common_risk_band: commonRiskBand,
        camera_risk_band: cameraRiskBand,
      },
    });

    return {
      id: riskAssessmentId,
      attempt_id: attemptId,
      common_risk_score: commonRiskScore,
      common_risk_band: commonRiskBand,
      telemetry_completeness: telemetryCompleteness,
      tab_score: tabScore,
      clipboard_score: clipboardScore,
      time_score: timeScore,
      camera_coverage: cameraCoverage,
      camera_status: cameraStatus,
      camera_score: cameraScore,
      camera_risk_band: cameraRiskBand,
      reference_composite_score: referenceCompositeScore,
      evaluation_summary: evaluationSummary,
      calculated_at: calculatedAt,
      factors,
    };
  }

  /**
   * Lists all examinations owned by the instructor with aggregate behavioral risk counts.
   */
  public async listInstructorIntegrityOverview(
    actorId: string,
    roles: Role[]
  ): Promise<InstructorIntegrityOverviewResponse> {
    const isAdmin = roles.includes(Role.ADMINISTRATOR);
    const params: unknown[] = [];
    let ownerClause = '';
    if (!isAdmin) {
      params.push(actorId);
      ownerClause = 'WHERE e.instructor_id = $1';
    }

    const res = await pool.query<{
      exam_id: string;
      exam_title: string;
      is_published: boolean;
      end_window: Date;
      total_attempts: string;
      high_risk_count: string;
      medium_risk_count: string;
      low_risk_count: string;
      reviewed_count: string;
      latest_activity_at: Date | null;
    }>(
      `
      SELECT
        e.id AS exam_id,
        e.title AS exam_title,
        e.is_published,
        e.end_window,
        COUNT(DISTINCT ea.id)::text AS total_attempts,
        COUNT(DISTINCT CASE WHEN ra.common_risk_band = 'HIGH' THEN ea.id END)::text AS high_risk_count,
        COUNT(DISTINCT CASE WHEN ra.common_risk_band = 'MEDIUM' THEN ea.id END)::text AS medium_risk_count,
        COUNT(DISTINCT CASE WHEN ra.common_risk_band = 'LOW' THEN ea.id END)::text AS low_risk_count,
        COUNT(DISTINCT CASE WHEN EXISTS (
          SELECT 1 FROM audit_logs al
          WHERE al.target_type = 'ATTEMPT'
            AND al.target_id = ea.id::text
            AND al.diff_payload->>'event' = 'INTEGRITY_REVIEW_RECORDED'
        ) THEN ea.id END)::text AS reviewed_count,
        MAX(COALESCE(ea.submitted_at, ea.started_at)) AS latest_activity_at
      FROM exams e
      LEFT JOIN exam_attempts ea ON ea.exam_id = e.id
      LEFT JOIN risk_assessments ra ON ra.attempt_id = ea.id
      ${ownerClause}
      GROUP BY e.id, e.title, e.is_published, e.end_window, e.created_at
      ORDER BY COALESCE(MAX(COALESCE(ea.submitted_at, ea.started_at)), e.created_at) DESC;
    `,
      params
    );

    const now = new Date();
    return {
      disclaimer: INTEGRITY_RISK_DISCLAIMER,
      exams: res.rows.map(row => ({
        exam_id: row.exam_id,
        exam_title: row.exam_title,
        status: !row.is_published ? 'DRAFT' : now > row.end_window ? 'CLOSED' : 'PUBLISHED',
        total_attempts: parseInt(row.total_attempts, 10),
        high_risk_count: parseInt(row.high_risk_count, 10),
        medium_risk_count: parseInt(row.medium_risk_count, 10),
        low_risk_count: parseInt(row.low_risk_count, 10),
        reviewed_count: parseInt(row.reviewed_count, 10),
        latest_activity_at: row.latest_activity_at ? row.latest_activity_at.toISOString() : null,
      })),
    };
  }

  /**
   * Ensures every attempt for the exam has a fresh risk_assessment when events exist or assessment is missing.
   */
  private async ensureExamAssessmentsFresh(examId: string): Promise<void> {
    const staleRes = await pool.query<{ attempt_id: string }>(
      `
      SELECT ea.id AS attempt_id
      FROM exam_attempts ea
      LEFT JOIN risk_assessments ra ON ra.attempt_id = ea.id
      WHERE ea.exam_id = $1
        AND (
          ra.id IS NULL
          OR EXISTS (
            SELECT 1 FROM attempt_events ae
            WHERE ae.attempt_id = ea.id
              AND ae.server_received_at > ra.assessed_at
          )
        );
    `,
      [examId]
    );

    if (staleRes.rows.length === 0) return;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const row of staleRes.rows) {
        await this.computeAndPersistRiskAssessment(client, row.attempt_id);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  private async verifyExamOwnership(
    actorId: string,
    roles: Role[],
    examId: string
  ): Promise<{ id: string; title: string; instructor_id: string }> {
    const examRes = await pool.query<{ id: string; title: string; instructor_id: string }>(
      `SELECT id, title, instructor_id FROM exams WHERE id = $1;`,
      [examId]
    );

    if (examRes.rows.length === 0) {
      throw new AppError(404, 'EXAM_NOT_FOUND', 'Examination not found');
    }

    const exam = examRes.rows[0];
    if (exam.instructor_id !== actorId && !roles.includes(Role.ADMINISTRATOR)) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to review this examination');
    }

    return exam;
  }

  /**
   * Lists examination attempts with behavioral risk profiles for Instructor review.
   */
  public async listExamAttemptsIntegrity(
    actorId: string,
    roles: Role[],
    examId: string,
    query: InstructorAttemptsQueryParams
  ): Promise<InstructorExamIntegrityListResponse> {
    const exam = await this.verifyExamOwnership(actorId, roles, examId);
    await this.ensureExamAssessmentsFresh(examId);

    const summaryRes = await pool.query<{
      total_attempts: string;
      high_risk_count: string;
      medium_risk_count: string;
      low_risk_count: string;
      reviewed_count: string;
    }>(
      `
      SELECT
        COUNT(ea.id)::text AS total_attempts,
        COUNT(CASE WHEN ra.common_risk_band = 'HIGH' THEN 1 END)::text AS high_risk_count,
        COUNT(CASE WHEN ra.common_risk_band = 'MEDIUM' THEN 1 END)::text AS medium_risk_count,
        COUNT(CASE WHEN ra.common_risk_band = 'LOW' THEN 1 END)::text AS low_risk_count,
        COUNT(CASE WHEN EXISTS (
          SELECT 1 FROM audit_logs al
          WHERE al.target_type = 'ATTEMPT'
            AND al.target_id = ea.id::text
            AND al.diff_payload->>'event' = 'INTEGRITY_REVIEW_RECORDED'
        ) THEN 1 END)::text AS reviewed_count
      FROM exam_attempts ea
      LEFT JOIN risk_assessments ra ON ra.attempt_id = ea.id
      WHERE ea.exam_id = $1;
    `,
      [examId]
    );

    const params: unknown[] = [examId];
    const whereClauses: string[] = ['ea.exam_id = $1'];

    if (query.risk_tier) {
      params.push(query.risk_tier);
      whereClauses.push(`ra.common_risk_band = $${params.length}`);
    }

    if (query.search && query.search.trim().length > 0) {
      params.push(`%${query.search.trim()}%`);
      whereClauses.push(
        `(u.email ILIKE $${params.length} OR CONCAT(u.first_name, ' ', u.last_name) ILIKE $${params.length})`
      );
    }

    const whereSql = whereClauses.join(' AND ');
    const countRes = await pool.query<{ total: string }>(
      `
      SELECT COUNT(*)::text AS total
      FROM exam_attempts ea
      JOIN users u ON u.id = ea.student_id
      LEFT JOIN risk_assessments ra ON ra.attempt_id = ea.id
      WHERE ${whereSql};
    `,
      params
    );

    const total = parseInt(countRes.rows[0]?.total || '0', 10);
    const totalPages = Math.max(1, Math.ceil(total / query.limit));
    const offset = (query.page - 1) * query.limit;

    const rowsRes = await pool.query<{
      attempt_id: string;
      exam_id: string;
      student_id: string;
      student_email: string;
      first_name: string;
      last_name: string;
      attempt_number: number;
      status: ExamAttemptStatus;
      started_at: Date;
      submitted_at: Date | null;
      common_risk_score: string | null;
      common_risk_band: RiskBand | null;
      telemetry_completeness: TelemetryCompleteness | null;
      camera_coverage: CameraCoverage | null;
      camera_status: CameraStatus | null;
      tab_score: string | null;
      clipboard_score: string | null;
      time_score: string | null;
      event_count: string;
      last_review_disposition: IntegrityDisposition | null;
      last_reviewed_at: Date | null;
    }>(
      `
      SELECT
        ea.id AS attempt_id,
        ea.exam_id,
        ea.student_id,
        u.email AS student_email,
        u.first_name,
        u.last_name,
        ea.attempt_number,
        ea.status,
        ea.started_at,
        ea.submitted_at,
        ra.common_risk_score,
        ra.common_risk_band,
        ra.telemetry_completeness,
        ra.camera_coverage,
        ra.camera_status,
        ra.tab_score,
        ra.clipboard_score,
        ra.time_score,
        (SELECT COUNT(*)::text FROM attempt_events ae WHERE ae.attempt_id = ea.id) AS event_count,
        (
          SELECT al.diff_payload->>'disposition'
          FROM audit_logs al
          WHERE al.target_type = 'ATTEMPT'
            AND al.target_id = ea.id::text
            AND al.diff_payload->>'event' = 'INTEGRITY_REVIEW_RECORDED'
          ORDER BY al.created_at DESC
          LIMIT 1
        ) AS last_review_disposition,
        (
          SELECT al.created_at
          FROM audit_logs al
          WHERE al.target_type = 'ATTEMPT'
            AND al.target_id = ea.id::text
            AND al.diff_payload->>'event' = 'INTEGRITY_REVIEW_RECORDED'
          ORDER BY al.created_at DESC
          LIMIT 1
        ) AS last_reviewed_at
      FROM exam_attempts ea
      JOIN users u ON u.id = ea.student_id
      LEFT JOIN risk_assessments ra ON ra.attempt_id = ea.id
      WHERE ${whereSql}
      ORDER BY COALESCE(ra.common_risk_score, 0) DESC, ea.started_at DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2};
    `,
      [...params, query.limit, offset]
    );

    const attempts: InstructorExamAttemptIntegrityRow[] = rowsRes.rows.map(r => ({
      attempt_id: r.attempt_id,
      exam_id: r.exam_id,
      student_id: r.student_id,
      student_email: r.student_email,
      student_name: `${r.first_name} ${r.last_name}`.trim(),
      attempt_number: r.attempt_number,
      status: r.status,
      started_at: r.started_at.toISOString(),
      submitted_at: r.submitted_at ? r.submitted_at.toISOString() : null,
      common_risk_score: parseFloat(r.common_risk_score || '0'),
      common_risk_band: r.common_risk_band || RiskBand.LOW,
      telemetry_completeness: r.telemetry_completeness || TelemetryCompleteness.UNAVAILABLE,
      camera_coverage: r.camera_coverage || CameraCoverage.UNAVAILABLE,
      camera_status: r.camera_status || CameraStatus.NOT_MONITORED,
      tab_score: parseFloat(r.tab_score || '0'),
      clipboard_score: parseFloat(r.clipboard_score || '0'),
      time_score: parseFloat(r.time_score || '0'),
      event_count: parseInt(r.event_count, 10),
      last_review_disposition: r.last_review_disposition,
      last_reviewed_at: r.last_reviewed_at ? r.last_reviewed_at.toISOString() : null,
    }));

    const sumRow = summaryRes.rows[0];
    return {
      exam_id: exam.id,
      exam_title: exam.title,
      disclaimer: INTEGRITY_RISK_DISCLAIMER,
      summary: {
        total_attempts: parseInt(sumRow?.total_attempts || '0', 10),
        high_risk_count: parseInt(sumRow?.high_risk_count || '0', 10),
        medium_risk_count: parseInt(sumRow?.medium_risk_count || '0', 10),
        low_risk_count: parseInt(sumRow?.low_risk_count || '0', 10),
        reviewed_count: parseInt(sumRow?.reviewed_count || '0', 10),
      },
      attempts,
      pagination: {
        total,
        page: query.page,
        limit: query.limit,
        total_pages: totalPages,
      },
    };
  }

  /**
   * Returns complete investigation detail for a single attempt:
   * - Attempt identity & metadata
   * - Bounded RiskAssessmentSummary + RiskAssessmentFactors + Disclaimer
   * - Chronological attempt_events timeline
   * - Prior human integrity review entries
   */
  public async getAttemptInvestigation(
    actorId: string,
    roles: Role[],
    attemptId: string
  ): Promise<InstructorAttemptInvestigationDetail> {
    const attemptRes = await pool.query<{
      id: string;
      exam_id: string;
      exam_title: string;
      instructor_id: string;
      student_id: string;
      first_name: string;
      last_name: string;
      student_email: string;
      attempt_number: number;
      status: ExamAttemptStatus;
      started_at: Date;
      expires_at: Date;
      submitted_at: Date | null;
      paused_at: Date | null;
      total_paused_seconds: number;
      technical_recovery_deadline_at: Date | null;
      alternative_assessment_arranged: boolean;
      total_score: string | null;
      percentage_score: string | null;
    }>(
      `
      SELECT
        ea.id, ea.exam_id, e.title AS exam_title, e.instructor_id,
        ea.student_id, u.first_name, u.last_name, u.email AS student_email,
        ea.attempt_number, ea.status, ea.started_at, ea.expires_at, ea.submitted_at,
        ea.paused_at, ea.total_paused_seconds, ea.technical_recovery_deadline_at,
        ea.alternative_assessment_arranged,
        ea.total_score, ea.percentage_score
      FROM exam_attempts ea
      JOIN exams e ON e.id = ea.exam_id
      JOIN users u ON u.id = ea.student_id
      WHERE ea.id = $1;
    `,
      [attemptId]
    );

    if (attemptRes.rows.length === 0) {
      throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Examination attempt not found');
    }

    const row = attemptRes.rows[0];
    if (row.instructor_id !== actorId && !roles.includes(Role.ADMINISTRATOR)) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'You do not have permission to investigate this attempt'
      );
    }

    // Recompute if missing or stale so timeline & score match 1:1
    const client = await pool.connect();
    let riskAssessment: RiskAssessmentSummary;
    try {
      await client.query('BEGIN');
      riskAssessment = await this.computeAndPersistRiskAssessment(client, attemptId);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    const eventsRes = await pool.query<{
      id: string;
      client_event_id: string;
      seq_num: string;
      event_type: TelemetryEventType;
      question_id: string | null;
      question_order: number | null;
      client_timestamp: Date;
      server_received_at: Date;
      duration_ms: number | null;
      metadata: Record<string, unknown>;
    }>(
      `
      SELECT
        ae.id,
        ae.client_event_id,
        ae.seq_num::text,
        ae.event_type,
        ae.question_id,
        q.question_order,
        ae.client_timestamp,
        ae.server_received_at,
        ae.duration_ms,
        ae.metadata
      FROM attempt_events ae
      LEFT JOIN questions q ON q.id = ae.question_id
      WHERE ae.attempt_id = $1
      ORDER BY ae.client_timestamp ASC, ae.seq_num ASC, ae.server_received_at ASC;
    `,
      [attemptId]
    );

    const reviewsRes = await pool.query<{
      id: string;
      actor_id: string | null;
      first_name: string | null;
      last_name: string | null;
      actor_email: string | null;
      diff_payload: { disposition?: IntegrityDisposition; notes?: string };
      created_at: Date;
    }>(
      `
      SELECT
        al.id,
        al.actor_id,
        u.first_name,
        u.last_name,
        u.email AS actor_email,
        al.diff_payload,
        al.created_at
      FROM audit_logs al
      LEFT JOIN users u ON u.id = al.actor_id
      WHERE al.target_type = 'ATTEMPT'
        AND al.target_id = $1
        AND al.diff_payload->>'event' IN ('INTEGRITY_REVIEW_RECORDED', 'TECHNICAL_INCIDENT_RESOLVED')
      ORDER BY al.created_at DESC;
    `,
      [attemptId]
    );

    const incidentsRes = await pool.query<{
      id: string;
      attempt_id: string;
      incident_type: string;
      classification: IncidentClassification;
      severity: 'LOW' | 'MEDIUM' | 'HIGH';
      camera_state: string | null;
      confidence: string | null;
      uncertainty_reason: string | null;
      explanation: string;
      reconnection_attempts: number;
      recovery_status: IncidentRecoveryStatus;
      paused_at: Date | null;
      resumed_at: Date | null;
      paused_seconds: number;
      resolution_action: IncidentResolutionAction | null;
      resolved_by: string | null;
      resolver_first_name: string | null;
      resolver_last_name: string | null;
      resolution_notes: string | null;
      resolved_at: Date | null;
      metadata: Record<string, unknown>;
      created_at: Date;
    }>(
      `
      SELECT
        ti.*,
        u.first_name AS resolver_first_name,
        u.last_name AS resolver_last_name
      FROM technical_incidents ti
      LEFT JOIN users u ON u.id = ti.resolved_by
      WHERE ti.attempt_id = $1
      ORDER BY ti.created_at DESC;
    `,
      [attemptId]
    );

    const technicalIncidents: TechnicalIncidentRecord[] = incidentsRes.rows.map(inc => ({
      id: inc.id,
      attempt_id: inc.attempt_id,
      incident_type: inc.incident_type,
      classification: inc.classification,
      severity: inc.severity,
      camera_state: inc.camera_state,
      confidence: inc.confidence !== null ? parseFloat(inc.confidence) : null,
      uncertainty_reason: inc.uncertainty_reason,
      explanation: inc.explanation,
      reconnection_attempts: inc.reconnection_attempts,
      recovery_status: inc.recovery_status,
      paused_at: inc.paused_at ? inc.paused_at.toISOString() : null,
      resumed_at: inc.resumed_at ? inc.resumed_at.toISOString() : null,
      paused_seconds: inc.paused_seconds,
      resolution_action: inc.resolution_action,
      resolved_by: inc.resolved_by,
      resolved_by_name:
        inc.resolver_first_name || inc.resolver_last_name
          ? `${inc.resolver_first_name || ''} ${inc.resolver_last_name || ''}`.trim()
          : null,
      resolution_notes: inc.resolution_notes,
      resolved_at: inc.resolved_at ? inc.resolved_at.toISOString() : null,
      metadata: inc.metadata || {},
      created_at: inc.created_at.toISOString(),
    }));

    const events: AttemptTelemetryEventRecord[] = eventsRes.rows.map(e => ({
      id: e.id,
      client_event_id: e.client_event_id,
      seq_num: parseInt(e.seq_num, 10),
      event_type: e.event_type,
      question_id: e.question_id,
      question_order: e.question_order,
      client_timestamp: e.client_timestamp.toISOString(),
      server_received_at: e.server_received_at.toISOString(),
      duration_ms: e.duration_ms,
      metadata: e.metadata || {},
    }));

    const reviews: IntegrityReviewAuditEntry[] = reviewsRes.rows.map(r => ({
      id: r.id,
      actor_id: r.actor_id,
      actor_name:
        r.first_name || r.last_name ? `${r.first_name || ''} ${r.last_name || ''}`.trim() : null,
      actor_email: r.actor_email,
      disposition: r.diff_payload?.disposition || IntegrityDisposition.REVIEWED,
      notes: r.diff_payload?.notes || '',
      created_at: r.created_at.toISOString(),
    }));

    return {
      attempt: {
        id: row.id,
        exam_id: row.exam_id,
        exam_title: row.exam_title,
        student_id: row.student_id,
        student_name: `${row.first_name} ${row.last_name}`.trim(),
        student_email: row.student_email,
        attempt_number: row.attempt_number,
        status: row.status,
        started_at: row.started_at.toISOString(),
        expires_at: row.expires_at.toISOString(),
        submitted_at: row.submitted_at ? row.submitted_at.toISOString() : null,
        paused_at: row.paused_at ? row.paused_at.toISOString() : null,
        total_paused_seconds: row.total_paused_seconds ?? 0,
        technical_recovery_deadline_at: row.technical_recovery_deadline_at
          ? row.technical_recovery_deadline_at.toISOString()
          : null,
        alternative_assessment_arranged: Boolean(row.alternative_assessment_arranged),
        total_score: row.total_score !== null ? parseFloat(row.total_score) : null,
        percentage_score: row.percentage_score !== null ? parseFloat(row.percentage_score) : null,
      },
      disclaimer: INTEGRITY_RISK_DISCLAIMER,
      risk_assessment: riskAssessment,
      events,
      reviews,
      technical_incidents: technicalIncidents,
    };
  }

  /**
   * Records a human instructor's audited integrity review & disposition without
   * altering grades, scores, or attempt outcomes.
   */
  public async recordIntegrityReview(
    actorId: string,
    roles: Role[],
    attemptId: string,
    input: ReviewIntegrityInput,
    ipAddress?: string
  ): Promise<IntegrityReviewAuditEntry> {
    const attemptRes = await pool.query<{ id: string; instructor_id: string }>(
      `
      SELECT ea.id, e.instructor_id
      FROM exam_attempts ea
      JOIN exams e ON e.id = ea.exam_id
      WHERE ea.id = $1;
    `,
      [attemptId]
    );

    if (attemptRes.rows.length === 0) {
      throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Examination attempt not found');
    }

    const row = attemptRes.rows[0];
    if (row.instructor_id !== actorId && !roles.includes(Role.ADMINISTRATOR)) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'You do not have permission to log an integrity review for this attempt'
      );
    }

    const insertRes = await pool.query<{ id: string; created_at: Date }>(
      `
      INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
      VALUES ($1, 'ATTEMPT', $2, 'UPDATE', $3::jsonb, $4::inet)
      RETURNING id, created_at;
    `,
      [
        actorId,
        attemptId,
        JSON.stringify({
          event: 'INTEGRITY_REVIEW_RECORDED',
          disposition: input.disposition,
          notes: input.notes,
        }),
        sanitizeRiskIp(ipAddress),
      ]
    );

    const userRes = await pool.query<{ first_name: string; last_name: string; email: string }>(
      `SELECT first_name, last_name, email FROM users WHERE id = $1;`,
      [actorId]
    );
    const actor = userRes.rows[0];

    return {
      id: insertRes.rows[0].id,
      actor_id: actorId,
      actor_name: actor ? `${actor.first_name} ${actor.last_name}`.trim() : null,
      actor_email: actor?.email || null,
      disposition: input.disposition,
      notes: input.notes,
      created_at: insertRes.rows[0].created_at.toISOString(),
    };
  }

  /**
   * Resolves a technical incident via audited human instructor action
   * (resume, bounded time extension, arrange alternative assessment, or mark inconclusive).
   */
  public async resolveTechnicalIncident(
    actorId: string,
    roles: Role[],
    attemptId: string,
    incidentId: string,
    input: ResolveTechnicalIncidentInput,
    ipAddress?: string
  ): Promise<TechnicalIncidentRecord> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const attemptRes = await client.query<{
        id: string;
        instructor_id: string;
        status: ExamAttemptStatus;
        expires_at: Date;
        paused_at: Date | null;
        remaining_seconds_at_pause: number | null;
        total_paused_seconds: number;
      }>(
        `
        SELECT ea.id, e.instructor_id, ea.status, ea.expires_at, ea.paused_at,
               ea.remaining_seconds_at_pause, ea.total_paused_seconds
        FROM exam_attempts ea
        JOIN exams e ON e.id = ea.exam_id
        WHERE ea.id = $1
        FOR UPDATE;
      `,
        [attemptId]
      );

      if (attemptRes.rows.length === 0) {
        throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Examination attempt not found');
      }

      const attempt = attemptRes.rows[0];
      if (attempt.instructor_id !== actorId && !roles.includes(Role.ADMINISTRATOR)) {
        throw new AppError(
          403,
          'FORBIDDEN',
          'You do not have permission to manage technical incidents for this attempt'
        );
      }

      const incRes = await client.query<{ id: string; recovery_status: IncidentRecoveryStatus }>(
        `
        SELECT id, recovery_status
        FROM technical_incidents
        WHERE id = $1 AND attempt_id = $2
        FOR UPDATE;
      `,
        [incidentId, attemptId]
      );

      if (incRes.rows.length === 0) {
        throw new AppError(404, 'INCIDENT_NOT_FOUND', 'Technical incident not found for attempt');
      }

      const now = new Date();
      let newRecoveryStatus = IncidentRecoveryStatus.RECOVERED;

      if (input.action === IncidentResolutionAction.RESUME_ATTEMPT) {
        if (attempt.status === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT) {
          const pausedAt = attempt.paused_at ? new Date(attempt.paused_at) : now;
          const pausedSeconds = Math.max(
            0,
            Math.round((now.getTime() - pausedAt.getTime()) / 1000)
          );
          const remSeconds = Math.max(1, attempt.remaining_seconds_at_pause ?? 0);
          const newExpiresAt = new Date(now.getTime() + remSeconds * 1000);
          await client.query(
            `
            UPDATE exam_attempts
            SET status = 'IN_PROGRESS',
                paused_at = NULL,
                remaining_seconds_at_pause = NULL,
                pause_reason = NULL,
                technical_recovery_deadline_at = NULL,
                total_paused_seconds = total_paused_seconds + $1,
                expires_at = $2,
                updated_at = NOW()
            WHERE id = $3;
          `,
            [pausedSeconds, newExpiresAt, attemptId]
          );
        }
        newRecoveryStatus = IncidentRecoveryStatus.RECOVERED;
      } else if (input.action === IncidentResolutionAction.EXTEND_BOUNDED_TIME) {
        const extraSeconds = Math.min(
          RISK_SCORING_CONSTANTS.MAX_BOUNDED_EXTENSION_MINUTES * 60,
          (input.extend_minutes ?? 5) * 60
        );
        if (attempt.status === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT) {
          const pausedAt = attempt.paused_at ? new Date(attempt.paused_at) : now;
          const pausedSeconds = Math.max(
            0,
            Math.round((now.getTime() - pausedAt.getTime()) / 1000)
          );
          const remSeconds = Math.max(1, attempt.remaining_seconds_at_pause ?? 0) + extraSeconds;
          const newExpiresAt = new Date(now.getTime() + remSeconds * 1000);
          await client.query(
            `
            UPDATE exam_attempts
            SET status = 'IN_PROGRESS',
                paused_at = NULL,
                remaining_seconds_at_pause = NULL,
                pause_reason = NULL,
                technical_recovery_deadline_at = NULL,
                total_paused_seconds = total_paused_seconds + $1,
                expires_at = $2,
                updated_at = NOW()
            WHERE id = $3;
          `,
            [pausedSeconds, newExpiresAt, attemptId]
          );
        } else if (attempt.status === ExamAttemptStatus.IN_PROGRESS) {
          const baseTime = Math.max(now.getTime(), new Date(attempt.expires_at).getTime());
          const newExpiresAt = new Date(baseTime + extraSeconds * 1000);
          await client.query(
            `
            UPDATE exam_attempts
            SET expires_at = $1,
                updated_at = NOW()
            WHERE id = $2;
          `,
            [newExpiresAt, attemptId]
          );
        }
        newRecoveryStatus = IncidentRecoveryStatus.RECOVERED;
      } else if (input.action === IncidentResolutionAction.ARRANGE_ALTERNATIVE) {
        await client.query(
          `
          UPDATE exam_attempts
          SET alternative_assessment_arranged = TRUE,
              status = CASE
                WHEN status IN ('IN_PROGRESS', 'PAUSED_TECHNICAL_INCIDENT') THEN 'ABANDONED'
                ELSE status
              END,
              updated_at = NOW()
          WHERE id = $1;
        `,
          [attemptId]
        );
        newRecoveryStatus = IncidentRecoveryStatus.ALTERNATIVE_ARRANGED;
      } else if (input.action === IncidentResolutionAction.MARK_INCONCLUSIVE) {
        newRecoveryStatus = IncidentRecoveryStatus.DISMISSED;
      }

      const updatedRes = await client.query<{
        id: string;
        attempt_id: string;
        incident_type: string;
        classification: IncidentClassification;
        severity: 'LOW' | 'MEDIUM' | 'HIGH';
        camera_state: string | null;
        confidence: string | null;
        uncertainty_reason: string | null;
        explanation: string;
        reconnection_attempts: number;
        recovery_status: IncidentRecoveryStatus;
        paused_at: Date | null;
        resumed_at: Date | null;
        paused_seconds: number;
        resolution_action: IncidentResolutionAction | null;
        resolved_by: string | null;
        resolution_notes: string | null;
        resolved_at: Date | null;
        metadata: Record<string, unknown>;
        created_at: Date;
      }>(
        `
        UPDATE technical_incidents
        SET classification = COALESCE($1, classification),
            recovery_status = $2,
            resolution_action = $3,
            resolved_by = $4,
            resolution_notes = $5,
            resolved_at = $6,
            resumed_at = COALESCE(resumed_at, $6),
            updated_at = NOW()
        WHERE id = $7
        RETURNING *;
      `,
        [
          input.classification ?? null,
          newRecoveryStatus,
          input.action,
          actorId,
          input.notes,
          now,
          incidentId,
        ]
      );

      await client.query(
        `
        INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
        VALUES ($1, 'ATTEMPT', $2, 'UPDATE', $3::jsonb, $4::inet);
      `,
        [
          actorId,
          attemptId,
          JSON.stringify({
            event: 'TECHNICAL_INCIDENT_RESOLVED',
            incident_id: incidentId,
            action: input.action,
            classification: input.classification ?? updatedRes.rows[0].classification,
            extend_minutes: input.extend_minutes,
            notes: input.notes,
          }),
          sanitizeRiskIp(ipAddress),
        ]
      );

      const userRes = await client.query<{ first_name: string; last_name: string }>(
        `SELECT first_name, last_name FROM users WHERE id = $1;`,
        [actorId]
      );
      const actor = userRes.rows[0];

      await client.query('COMMIT');

      const row = updatedRes.rows[0];
      return {
        id: row.id,
        attempt_id: row.attempt_id,
        incident_type: row.incident_type,
        classification: row.classification,
        severity: row.severity,
        camera_state: row.camera_state,
        confidence: row.confidence !== null ? parseFloat(row.confidence) : null,
        uncertainty_reason: row.uncertainty_reason,
        explanation: row.explanation,
        reconnection_attempts: row.reconnection_attempts,
        recovery_status: row.recovery_status,
        paused_at: row.paused_at ? row.paused_at.toISOString() : null,
        resumed_at: row.resumed_at ? row.resumed_at.toISOString() : null,
        paused_seconds: row.paused_seconds,
        resolution_action: row.resolution_action,
        resolved_by: row.resolved_by,
        resolved_by_name: actor ? `${actor.first_name} ${actor.last_name}`.trim() : null,
        resolution_notes: row.resolution_notes,
        resolved_at: row.resolved_at ? row.resolved_at.toISOString() : null,
        metadata: row.metadata || {},
        created_at: row.created_at.toISOString(),
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  public async proctorUnlockAttempt(
    actorId: string,
    roles: Role[],
    attemptId: string,
    ipAddress?: string
  ): Promise<{
    attempt_id: string;
    status: ExamAttemptStatus;
    expires_at: string;
    remaining_seconds: number;
  }> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const res = await client.query<{
        id: string;
        exam_id: string;
        instructor_id: string;
        status: ExamAttemptStatus;
        remaining_seconds_at_pause: number | null;
        total_paused_seconds: number;
        paused_at: Date | null;
      }>(
        `
        SELECT ea.id, ea.exam_id, e.instructor_id, ea.status,
               ea.remaining_seconds_at_pause, ea.total_paused_seconds, ea.paused_at
        FROM exam_attempts ea
        JOIN exams e ON e.id = ea.exam_id
        WHERE ea.id = $1
        FOR UPDATE;
      `,
        [attemptId]
      );

      if (res.rows.length === 0) {
        throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Examination attempt not found');
      }

      const row = res.rows[0];
      if (row.instructor_id !== actorId && !roles.includes(Role.ADMINISTRATOR)) {
        throw new AppError(403, 'FORBIDDEN', 'You do not have permission to unlock this attempt');
      }
      if (row.status !== ExamAttemptStatus.LOCKED_PROCTOR_REVIEW) {
        throw new AppError(
          409,
          'ATTEMPT_NOT_LOCKED',
          `Cannot unlock attempt with status ${row.status}`
        );
      }

      const now = new Date();
      const remainingSeconds = Math.max(0, row.remaining_seconds_at_pause ?? 0);
      const newExpiresAt = new Date(now.getTime() + remainingSeconds * 1000);
      const pausedDelta = row.paused_at
        ? Math.max(0, Math.floor((now.getTime() - new Date(row.paused_at).getTime()) / 1000))
        : 0;
      const newTotalPaused = Number(row.total_paused_seconds ?? 0) + pausedDelta;

      await client.query(
        `
        UPDATE exam_attempts
        SET status = 'IN_PROGRESS',
            expires_at = $1,
            paused_at = NULL,
            remaining_seconds_at_pause = NULL,
            total_paused_seconds = $2,
            lock_reason = NULL,
            locked_at = NULL,
            updated_at = NOW()
        WHERE id = $3;
      `,
        [newExpiresAt, newTotalPaused, attemptId]
      );

      await client.query(
        `
        INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
        VALUES ($1, 'ATTEMPT', $2, 'UPDATE', $3::jsonb, $4::inet);
      `,
        [
          actorId,
          attemptId,
          JSON.stringify({
            event: 'ATTEMPT_UNLOCKED_BY_PROCTOR',
            remaining_seconds: remainingSeconds,
            expires_at: newExpiresAt.toISOString(),
          }),
          sanitizeRiskIp(ipAddress),
        ]
      );

      await client.query('COMMIT');

      void publishProctoringEvent(row.exam_id, {
        type: 'ATTEMPT_STATUS',
        exam_id: row.exam_id,
        attempt_id: attemptId,
        timestamp: now.toISOString(),
        payload: {
          status: ExamAttemptStatus.IN_PROGRESS,
          event: 'ATTEMPT_UNLOCKED_BY_PROCTOR',
          remaining_seconds: remainingSeconds,
        },
      });

      return {
        attempt_id: attemptId,
        status: ExamAttemptStatus.IN_PROGRESS,
        expires_at: newExpiresAt.toISOString(),
        remaining_seconds: remainingSeconds,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  public async cancelAttemptByProctor(
    actorId: string,
    roles: Role[],
    attemptId: string,
    reason: string,
    ipAddress?: string
  ): Promise<{
    attempt_id: string;
    status: ExamAttemptStatus;
    cancellation_reason: string;
    cancelled_at: string;
  }> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const res = await client.query<{
        id: string;
        exam_id: string;
        instructor_id: string;
        status: ExamAttemptStatus;
      }>(
        `
        SELECT ea.id, ea.exam_id, e.instructor_id, ea.status
        FROM exam_attempts ea
        JOIN exams e ON e.id = ea.exam_id
        WHERE ea.id = $1
        FOR UPDATE;
      `,
        [attemptId]
      );

      if (res.rows.length === 0) {
        throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Examination attempt not found');
      }

      const row = res.rows[0];
      if (row.instructor_id !== actorId && !roles.includes(Role.ADMINISTRATOR)) {
        throw new AppError(403, 'FORBIDDEN', 'You do not have permission to cancel this attempt');
      }

      const cancellable = [
        ExamAttemptStatus.IN_PROGRESS,
        ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT,
        ExamAttemptStatus.LOCKED_PROCTOR_REVIEW,
      ];
      if (!cancellable.includes(row.status)) {
        throw new AppError(
          409,
          'ATTEMPT_NOT_CANCELLABLE',
          `Cannot cancel attempt with status ${row.status}`
        );
      }

      const now = new Date();
      await client.query(
        `
        UPDATE exam_attempts
        SET status = 'CANCELLED_BY_PROCTOR',
            cancellation_reason = $1,
            cancelled_by = $2,
            cancelled_at = $3,
            paused_at = NULL,
            updated_at = NOW()
        WHERE id = $4;
      `,
        [reason, actorId, now, attemptId]
      );

      await client.query(
        `
        INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
        VALUES ($1, 'ATTEMPT', $2, 'UPDATE', $3::jsonb, $4::inet);
      `,
        [
          actorId,
          attemptId,
          JSON.stringify({
            event: 'ATTEMPT_CANCELLED_BY_PROCTOR',
            previous_status: row.status,
            reason,
          }),
          sanitizeRiskIp(ipAddress),
        ]
      );

      await client.query('COMMIT');

      void publishProctoringEvent(row.exam_id, {
        type: 'ATTEMPT_STATUS',
        exam_id: row.exam_id,
        attempt_id: attemptId,
        timestamp: now.toISOString(),
        payload: {
          status: ExamAttemptStatus.CANCELLED_BY_PROCTOR,
          event: 'ATTEMPT_CANCELLED_BY_PROCTOR',
          reason,
        },
      });

      return {
        attempt_id: attemptId,
        status: ExamAttemptStatus.CANCELLED_BY_PROCTOR,
        cancellation_reason: reason,
        cancelled_at: now.toISOString(),
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  public async buildAttemptActivityReport(
    actorId: string,
    roles: Role[],
    attemptId: string
  ): Promise<AttemptActivityReport> {
    const attRes = await pool.query<{
      id: string;
      exam_id: string;
      exam_title: string;
      instructor_id: string;
      student_id: string;
      first_name: string;
      last_name: string;
      email: string;
      status: ExamAttemptStatus;
      started_at: Date;
      submitted_at: Date | null;
      lock_reason: string | null;
      locked_at: Date | null;
      cancellation_reason: string | null;
      cancelled_at: Date | null;
      violation_count: number;
    }>(
      `
      SELECT ea.id, ea.exam_id, e.title AS exam_title, e.instructor_id,
             ea.student_id, u.first_name, u.last_name, u.email, ea.status,
             ea.started_at, ea.submitted_at, ea.lock_reason, ea.locked_at,
             ea.cancellation_reason, ea.cancelled_at, ea.violation_count
      FROM exam_attempts ea
      JOIN exams e ON e.id = ea.exam_id
      JOIN users u ON u.id = ea.student_id
      WHERE ea.id = $1;
    `,
      [attemptId]
    );

    if (attRes.rows.length === 0) {
      throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Examination attempt not found');
    }

    const att = attRes.rows[0];
    if (att.instructor_id !== actorId && !roles.includes(Role.ADMINISTRATOR)) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'You do not have permission to view this attempt activity report'
      );
    }

    const eventsRes = await pool.query<{
      seq_num: number;
      event_type: string;
      client_timestamp: Date;
      server_received_at: Date;
      duration_ms: number | null;
      metadata: Record<string, unknown> | null;
    }>(
      `
      SELECT seq_num, event_type, client_timestamp, server_received_at, duration_ms, metadata
      FROM attempt_events
      WHERE attempt_id = $1
      ORDER BY server_received_at ASC, seq_num ASC;
    `,
      [attemptId]
    );

    let phoneDetected = 0;
    let faceAbsent = 0;
    let multipleFaces = 0;
    let tabSwitches = 0;
    let totalAwayMs = 0;
    let fullscreenExits = 0;
    let clipboardEvents = 0;
    let keyboardShortcuts = 0;
    let screenShareEvents = 0;
    let screenShareBlocked = 0;
    let lookingAway = 0;
    let multiMonitorEvents = 0;
    let awayTimeoutWarnings = 0;

    const timeline = eventsRes.rows.map(ev => {
      const meta = ev.metadata || {};
      const awayMs =
        typeof meta.away_interval_ms === 'number' ? meta.away_interval_ms : ev.duration_ms || 0;

      switch (ev.event_type) {
        case 'PHONE_DETECTED':
          phoneDetected++;
          break;
        case 'FACE_ABSENT':
          faceAbsent++;
          break;
        case 'MULTIPLE_FACES':
          multipleFaces++;
          break;
        case 'TAB_HIDDEN':
        case 'WINDOW_BLUR':
          tabSwitches++;
          if (awayMs > 0) totalAwayMs += awayMs;
          break;
        case 'TAB_VISIBLE':
        case 'WINDOW_FOCUS':
          if (typeof meta.away_interval_ms === 'number') totalAwayMs += meta.away_interval_ms;
          break;
        case 'FULLSCREEN_EXIT':
          fullscreenExits++;
          break;
        case 'CLIPBOARD_COPY':
        case 'CLIPBOARD_PASTE':
        case 'CLIPBOARD_CUT':
          clipboardEvents++;
          break;
        case 'KEYBOARD_SHORTCUT':
          keyboardShortcuts++;
          break;
        case 'SCREEN_SHARE_STARTED':
        case 'SCREEN_SHARE_STOPPED':
          screenShareEvents++;
          break;
        case 'SCREEN_SHARE_BLOCKED':
          screenShareBlocked++;
          screenShareEvents++;
          break;
        case 'LOOKING_AWAY':
          lookingAway++;
          break;
        case 'MULTI_MONITOR_DETECTED':
          multiMonitorEvents++;
          break;
        case 'AWAY_TIMEOUT_WARNING':
          awayTimeoutWarnings++;
          break;
        default:
          break;
      }

      const reason = typeof meta.reason === 'string' ? ` (${meta.reason})` : '';
      const shortcut = typeof meta.shortcut === 'string' ? ` (${meta.shortcut})` : '';
      const gaze =
        typeof meta.gaze_direction === 'string' ? ` [Looking ${meta.gaze_direction}]` : '';
      return {
        seq_num: ev.seq_num,
        event_type: ev.event_type,
        timestamp: ev.server_received_at.toISOString(),
        duration_ms: ev.duration_ms,
        summary: `${ev.event_type}${gaze}${shortcut}${reason}`,
      };
    });

    return {
      attempt_id: att.id,
      exam_id: att.exam_id,
      exam_title: att.exam_title,
      student_id: att.student_id,
      student_name: `${att.first_name} ${att.last_name}`.trim(),
      student_email: att.email,
      status: att.status,
      started_at: att.started_at.toISOString(),
      submitted_at: att.submitted_at ? att.submitted_at.toISOString() : null,
      lock_reason: att.lock_reason,
      locked_at: att.locked_at ? att.locked_at.toISOString() : null,
      cancellation_reason: att.cancellation_reason,
      cancelled_at: att.cancelled_at ? att.cancelled_at.toISOString() : null,
      violation_count: Number(att.violation_count ?? 0),
      counts: {
        phone_detected: phoneDetected,
        face_absent: faceAbsent,
        multiple_faces: multipleFaces,
        tab_switches: tabSwitches,
        total_away_seconds: Math.round(totalAwayMs / 1000),
        fullscreen_exits: fullscreenExits,
        clipboard_events: clipboardEvents,
        keyboard_shortcuts: keyboardShortcuts,
        screen_share_events: screenShareEvents,
        screen_share_blocked: screenShareBlocked,
        looking_away: lookingAway,
        multi_monitor_events: multiMonitorEvents,
        away_timeout_warnings: awayTimeoutWarnings,
      },
      browser_scope_note:
        'Browser-based proctoring observes activity strictly inside the examination tab, window focus/visibility, fullscreen state, local head-pose/face/phone detections (zero video recorded), and blocked in-tab screen-capture attempts. It cannot detect external OS screen-sharing apps or read other browser tab URLs.',
      timeline,
    };
  }

  public async exportAttemptActivityReportCsv(
    actorId: string,
    roles: Role[],
    attemptId: string
  ): Promise<string> {
    const report = await this.buildAttemptActivityReport(actorId, roles, attemptId);
    const headers = [
      'attempt_id',
      'student_name',
      'student_email',
      'status',
      'seq_num',
      'event_type',
      'timestamp',
      'duration_ms',
      'summary',
    ];
    const rows = report.timeline.map(item => [
      report.attempt_id,
      report.student_name,
      report.student_email,
      report.status,
      item.seq_num,
      item.event_type,
      item.timestamp,
      item.duration_ms ?? '',
      item.summary,
    ]);
    return serializeCsv(headers, rows);
  }
}

export const riskService = new RiskService();
