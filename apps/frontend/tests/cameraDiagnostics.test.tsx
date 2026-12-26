import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, renderHook, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import {
  CameraCoverage,
  CameraDiagnosticState,
  CameraStatus,
  ExamAttemptStatus,
  INTEGRITY_RISK_DISCLAIMER,
  IncidentClassification,
  IncidentRecoveryStatus,
  IncidentResolutionAction,
  RiskBand,
  TelemetryCompleteness,
  TelemetryEventType,
} from '@safe-exam/shared';
import {
  analyzeFrameBuffer,
  CameraDiagnosticsMonitor,
  computeSignatureDelta,
  mapMediaErrorToDiagnosticState,
} from '../src/features/proctoring/cameraDiagnostics.js';
import { ConsecutivePresenceTracker } from '../src/features/proctoring/presenceAnalyzer.js';
import { useCameraDiagnostics } from '../src/features/proctoring/useCameraDiagnostics.js';
import { useAttemptTelemetry } from '../src/features/telemetry/useAttemptTelemetry.js';
import { AttemptWatermarkOverlay } from '../src/components/exam/AttemptWatermarkOverlay.js';
import { AttemptInvestigationPage } from '../src/pages/instructor/AttemptInvestigationPage.js';
import { api } from '../src/services/api.js';

vi.mock('../src/services/api.js', async () => {
  const actual =
    await vi.importActual<typeof import('../src/services/api.js')>('../src/services/api.js');
  return {
    ...actual,
    api: {
      ...actual.api,
      getRecordingPolicyStatus: vi.fn(),
      ingestTelemetryEvents: vi.fn(),
      sendAttemptHeartbeat: vi.fn(),
      getAttemptInvestigation: vi.fn(),
      resolveTechnicalIncident: vi.fn(),
    },
  };
});

describe('Phase 6 — On-Device Camera Diagnostics, Fail-Closed Privacy Gate & Proctoring UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('analyzes synthetic pixel luminance/variance and debounces single dark frames before emitting black/obscured failure', () => {
    // 1. Dark RGBA frame -> luminance near 0
    const blackFrame = new Uint8ClampedArray(64 * 4).fill(0);
    for (let i = 3; i < blackFrame.length; i += 4) blackFrame[i] = 255;
    const darkMetrics = analyzeFrameBuffer(blackFrame, 8, 8);
    expect(darkMetrics.luminanceMean).toBeLessThan(16);

    // 2. Covered/uniform medium grey lens -> high luminance (~128) but ~0 variance
    const flatFrame = new Uint8ClampedArray(64 * 4);
    for (let i = 0; i < 64; i++) {
      flatFrame[i * 4] = 128;
      flatFrame[i * 4 + 1] = 128;
      flatFrame[i * 4 + 2] = 128;
      flatFrame[i * 4 + 3] = 255;
    }
    const flatMetrics = analyzeFrameBuffer(flatFrame, 8, 8);
    expect(flatMetrics.luminanceMean).toBeCloseTo(128, 1);
    expect(flatMetrics.variance).toBe(0);

    // 3. Multi-sample debounce: single dark frame does NOT trigger pause
    const monitor = new CameraDiagnosticsMonitor({ consecutiveThreshold: 4 });
    const liveTrack = { readyState: 'live', muted: false, enabled: true };
    const healthyMetrics = { width: 640, height: 480, luminanceMean: 125, variance: 420 };

    const init = monitor.evaluateSample({ track: liveTrack, frame: healthyMetrics });
    expect(init.state).toBe(CameraDiagnosticState.CAMERA_RECOVERED);
    expect(init.shouldTriggerTechnicalPause).toBe(false);

    const transientDark = monitor.evaluateSample({ track: liveTrack, frame: darkMetrics });
    expect(transientDark.shouldTriggerTechnicalPause).toBe(false);
    expect(transientDark.state).toBe(CameraDiagnosticState.CAMERA_RECOVERED);

    // Recovery after single transient dark frame resets debounce counter cleanly
    const backToNormal = monitor.evaluateSample({ track: liveTrack, frame: healthyMetrics });
    expect(backToNormal.shouldTriggerTechnicalPause).toBe(false);

    // Sustained 4 consecutive dark samples trigger CAMERA_BLACK_OR_LOW_LIGHT + pause
    let lastEval = backToNormal;
    for (let i = 0; i < 4; i++) {
      lastEval = monitor.evaluateSample({ track: liveTrack, frame: darkMetrics });
    }
    expect(lastEval.state).toBe(CameraDiagnosticState.CAMERA_BLACK_OR_LOW_LIGHT);
    expect(lastEval.shouldTriggerTechnicalPause).toBe(true);

    // Sustained obscured uniform frames trigger CAMERA_OBSCURED_OR_UNCERTAIN
    monitor.reset(CameraDiagnosticState.CAMERA_RECOVERED);
    for (let i = 0; i < 4; i++) {
      lastEval = monitor.evaluateSample({ track: liveTrack, frame: flatMetrics });
    }
    expect(lastEval.state).toBe(CameraDiagnosticState.CAMERA_OBSCURED_OR_UNCERTAIN);
    expect(lastEval.shouldTriggerTechnicalPause).toBe(true);

    // Recovery restores CAMERA_RECOVERED
    const recovered = monitor.evaluateSample({ track: liveTrack, frame: healthyMetrics });
    expect(recovered.state).toBe(CameraDiagnosticState.CAMERA_RECOVERED);
    expect(recovered.shouldTriggerTechnicalPause).toBe(false);
  });

  it('detects synthetic hardware track ended, muted, zero dimensions, and DOMException error states', () => {
    expect(mapMediaErrorToDiagnosticState({ name: 'NotAllowedError' })).toBe(
      CameraDiagnosticState.CAMERA_PERMISSION_DENIED
    );
    expect(mapMediaErrorToDiagnosticState({ name: 'NotFoundError' })).toBe(
      CameraDiagnosticState.CAMERA_DEVICE_NOT_FOUND
    );
    expect(mapMediaErrorToDiagnosticState({ name: 'AbortError' })).toBe(
      CameraDiagnosticState.CAMERA_STREAM_INTERRUPTED
    );

    const monitor = new CameraDiagnosticsMonitor({ consecutiveThreshold: 2 });
    const endedRes = monitor.evaluateSample({
      track: { readyState: 'ended', muted: false, enabled: true },
      frame: { width: 640, height: 480, luminanceMean: 100, variance: 50 },
    });
    expect(endedRes.state).toBe(CameraDiagnosticState.CAMERA_TRACK_ENDED);
    expect(endedRes.shouldTriggerTechnicalPause).toBe(true);

    monitor.reset(CameraDiagnosticState.CAMERA_RECOVERED);
    monitor.evaluateSample({
      track: { readyState: 'live', muted: true, enabled: true },
    });
    const mutedRes = monitor.evaluateSample({
      track: { readyState: 'live', muted: true, enabled: true },
    });
    expect(mutedRes.state).toBe(CameraDiagnosticState.CAMERA_TRACK_MUTED);
    expect(mutedRes.shouldTriggerTechnicalPause).toBe(true);

    monitor.reset(CameraDiagnosticState.CAMERA_RECOVERED);
    monitor.evaluateSample({
      track: { readyState: 'live', muted: false, enabled: true },
      frame: { width: 0, height: 0, luminanceMean: 0, variance: 0 },
    });
    const noFrameRes = monitor.evaluateSample({
      track: { readyState: 'live', muted: false, enabled: true },
      frame: { width: 0, height: 0, luminanceMean: 0, variance: 0 },
    });
    expect(noFrameRes.state).toBe(CameraDiagnosticState.CAMERA_NO_FRAMES);
    expect(noFrameRes.shouldTriggerTechnicalPause).toBe(true);
  });

  it('keeps camera hardware strictly fail-closed when Institutional DPO privacy gate is unapproved', async () => {
    const getUserMediaSpy = vi.fn();
    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      value: { getUserMedia: getUserMediaSpy },
      configurable: true,
    });

    vi.mocked(api.getRecordingPolicyStatus).mockResolvedValue({
      privacy_gate_approved: false,
      status_code: 'DISABLED_PENDING_DPO_APPROVAL',
      status_message: 'Pending DPO approval.',
      lawful_basis_reference: null,
      dpia_reference: null,
      system_retention_days: 30,
      required_dpo_decisions: [],
      updated_at: null,
    });

    const { result } = renderHook(() =>
      useCameraDiagnostics({
        attemptId: 'att-locked-1',
        enabled: true,
        cameraRequired: true,
        faceDetectionRequired: true,
      })
    );

    await waitFor(() => {
      expect(result.current.policyStatus?.status_code).toBe('DISABLED_PENDING_DPO_APPROVAL');
    });

    expect(result.current.diagnosticState).toBe(CameraDiagnosticState.CAMERA_NOT_CONFIGURED);
    expect(getUserMediaSpy).not.toHaveBeenCalled();

    await act(async () => {
      const preflight = await result.current.runPreflightCheck();
      expect(preflight.state).toBe(CameraDiagnosticState.CAMERA_NOT_CONFIGURED);
    });
    expect(getUserMediaSpy).not.toHaveBeenCalled();
  });

  it('captures tab/blur/fullscreen exit events with event_source and visibility_state metadata', async () => {
    vi.mocked(api.sendAttemptHeartbeat).mockResolvedValue({
      attempt_id: 'att-fs-1',
      server_time: '2026-11-30T00:00:00.000Z',
      expires_at: '2026-11-30T01:00:00.000Z',
      remaining_seconds: 3600,
      status: ExamAttemptStatus.IN_PROGRESS,
    });
    vi.mocked(api.ingestTelemetryEvents).mockResolvedValue({
      attempt_id: 'att-fs-1',
      accepted: 1,
      deduplicated: 0,
      server_received_at: '2026-11-30T00:00:05.000Z',
    });

    renderHook(() =>
      useAttemptTelemetry({
        attemptId: 'att-fs-1',
        studentId: 'stu-fs-1',
        enabled: true,
        requireFullscreen: true,
      })
    );

    fireEvent(document, new Event('fullscreenchange'));
    fireEvent(window, new Event('blur'));
    fireEvent(window, new Event('focus'));

    const storedRaw = window.localStorage.getItem('safe_exam_telemetry_queue_stu-fs-1_att-fs-1');
    expect(storedRaw).toBeTruthy();
    const events = JSON.parse(storedRaw || '[]') as Array<{
      event_type: string;
      metadata: Record<string, unknown>;
    }>;
    const fsExit = events.find(e => e.event_type === TelemetryEventType.FULLSCREEN_EXIT);
    expect(fsExit).toBeDefined();
    expect(fsExit?.metadata.event_source).toBe('fullscreenchange');
    expect(fsExit?.metadata.fullscreen_active).toBe(false);

    const focusEv = events.find(e => e.event_type === TelemetryEventType.WINDOW_FOCUS);
    expect(focusEv).toBeDefined();
    expect(focusEv?.metadata.event_source).toBe('focus');
  });

  it('renders non-intrusive student watermark overlay and instructor technical incident controls with zero video playback', async () => {
    render(
      <AttemptWatermarkOverlay
        studentId="11111111-2222-3333-4444-555555555555"
        attemptId="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
        examId="99999999-8888-7777-6666-555555555555"
      />
    );
    const watermark = screen.getByTestId('attempt-watermark-overlay');
    expect(watermark).toBeInTheDocument();
    expect(watermark).toHaveTextContent(/STU-11111111/);
    expect(watermark).toHaveTextContent(/ATT-AAAAAAAA/);

    vi.mocked(api.getRecordingPolicyStatus).mockResolvedValue({
      privacy_gate_approved: false,
      status_code: 'DISABLED_PENDING_DPO_APPROVAL',
      status_message: 'Pending Institutional DPO approval.',
      lawful_basis_reference: null,
      dpia_reference: null,
      system_retention_days: 30,
      required_dpo_decisions: [],
      updated_at: null,
    });

    vi.mocked(api.getAttemptInvestigation).mockResolvedValue({
      attempt: {
        id: 'att-inc-1',
        exam_id: 'exam-inc-1',
        exam_title: 'Security Systems Final',
        student_id: 'stu-inc-1',
        student_name: 'Alan Turing',
        student_email: 'alan@student.edu',
        attempt_number: 1,
        status: ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT,
        started_at: '2026-11-30T00:00:00.000Z',
        expires_at: '2026-11-30T01:00:00.000Z',
        submitted_at: null,
        total_paused_seconds: 90,
        total_score: null,
        percentage_score: null,
      },
      disclaimer: INTEGRITY_RISK_DISCLAIMER,
      risk_assessment: {
        id: 'ra-inc-1',
        attempt_id: 'att-inc-1',
        common_risk_score: 0,
        common_risk_band: RiskBand.LOW,
        telemetry_completeness: TelemetryCompleteness.COMPLETE,
        tab_score: 0,
        clipboard_score: 0,
        time_score: 0,
        camera_coverage: CameraCoverage.UNAVAILABLE,
        camera_status: CameraStatus.NOT_MONITORED,
        camera_score: null,
        camera_risk_band: null,
        reference_composite_score: null,
        evaluation_summary: {
          disclaimer: INTEGRITY_RISK_DISCLAIMER,
          away_interval_count: 0,
          away_duration_ms: 0,
          micro_blur_count: 0,
          clipboard_events_count: 0,
          copy_blur_correlated_count: 0,
          shortcut_count: 0,
          rapid_answer_count: 0,
          stream_gap_count: 0,
          heartbeat_count: 3,
          computed_at: '2026-11-30T00:10:00.000Z',
        },
        calculated_at: '2026-11-30T00:10:00.000Z',
        factors: [],
      },
      events: [],
      reviews: [],
      technical_incidents: [
        {
          id: 'inc-uuid-1',
          attempt_id: 'att-inc-1',
          incident_type: 'CAMERA_TECHNICAL_FAILURE',
          classification: IncidentClassification.CONFIRMED_TECHNICAL_FAILURE,
          severity: 'MEDIUM',
          camera_state: CameraDiagnosticState.CAMERA_BLACK_OR_LOW_LIGHT,
          confidence: 0.92,
          uncertainty_reason: 'Low luminance cannot distinguish shutter vs dark lighting.',
          explanation: 'Sustained dark frames detected.',
          reconnection_attempts: 1,
          recovery_status: IncidentRecoveryStatus.PAUSED,
          paused_at: '2026-11-30T00:05:00.000Z',
          resumed_at: null,
          paused_seconds: 90,
          resolution_action: null,
          resolved_by: null,
          resolution_notes: null,
          resolved_at: null,
          metadata: {},
          created_at: '2026-11-30T00:05:00.000Z',
        },
      ],
    });

    vi.mocked(api.resolveTechnicalIncident).mockResolvedValue({
      id: 'inc-uuid-1',
      attempt_id: 'att-inc-1',
      incident_type: 'CAMERA_TECHNICAL_FAILURE',
      classification: IncidentClassification.CONFIRMED_TECHNICAL_FAILURE,
      severity: 'MEDIUM',
      camera_state: CameraDiagnosticState.CAMERA_BLACK_OR_LOW_LIGHT,
      confidence: 0.92,
      uncertainty_reason: 'Low luminance cannot distinguish shutter vs dark lighting.',
      explanation: 'Sustained dark frames detected.',
      reconnection_attempts: 1,
      recovery_status: IncidentRecoveryStatus.RECOVERED,
      paused_at: '2026-11-30T00:05:00.000Z',
      resumed_at: '2026-11-30T00:07:00.000Z',
      paused_seconds: 120,
      resolution_action: IncidentResolutionAction.EXTEND_BOUNDED_TIME,
      resolved_by: 'inst-1',
      resolved_by_name: 'Prof. Hopper',
      resolution_notes: 'Verified hardware glitch; extended by 5 min.',
      resolved_at: '2026-11-30T00:07:00.000Z',
      metadata: {},
      created_at: '2026-11-30T00:05:00.000Z',
    });

    render(
      <MemoryRouter initialEntries={['/instructor/attempts/att-inc-1/investigation']}>
        <Routes>
          <Route
            path="/instructor/attempts/:attemptId/investigation"
            element={<AttemptInvestigationPage />}
          />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText(/Integrity Investigation: Alan Turing/i)).toBeInTheDocument();
    });

    // Zero raw video playback controls rendered for instructor
    expect(screen.queryByText(/Open Audited Video Playback/i)).not.toBeInTheDocument();
    expect(screen.getByText('Raw Video Storage: Disabled')).toBeInTheDocument();
    expect(screen.getByText('CONFIRMED_TECHNICAL_FAILURE')).toBeInTheDocument();
    expect(screen.getByText('CAMERA_BLACK_OR_LOW_LIGHT')).toBeInTheDocument();

    const noteInput = screen.getByPlaceholderText('Audited resolution note (required)...');
    fireEvent.change(noteInput, {
      target: { value: 'Verified hardware glitch; extended by 5 min.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Extend Bounded Time' }));

    await waitFor(() => {
      expect(api.resolveTechnicalIncident).toHaveBeenCalledWith('att-inc-1', 'inc-uuid-1', {
        action: IncidentResolutionAction.EXTEND_BOUNDED_TIME,
        classification: undefined,
        extend_minutes: 5,
        notes: 'Verified hardware glitch; extended by 5 min.',
      });
    });
  });

  it('detects frozen frames via pixel signature delta and enforces consecutive presence/phone debouncing', () => {
    // 1. Frozen-frame detection via pixel signature stability across 4 samples
    const sigA = Array.from({ length: 32 }, (_, idx) => 80 + (idx % 20));
    const sigB = Array.from({ length: 32 }, (_, idx) => 110 + (idx % 25));
    expect(computeSignatureDelta(sigA, sigB)).toBeGreaterThan(5);
    expect(computeSignatureDelta(sigA, sigA)).toBe(0);

    const monitor = new CameraDiagnosticsMonitor({ consecutiveThreshold: 4 });
    const liveTrack = { readyState: 'live', muted: false, enabled: true };
    const frameA = {
      width: 640,
      height: 480,
      luminanceMean: 115,
      variance: 220,
      sampleSignature: sigA,
    };
    const frameB = {
      width: 640,
      height: 480,
      luminanceMean: 122,
      variance: 240,
      sampleSignature: sigB,
    };

    expect(
      monitor.evaluateSample({ track: liveTrack, frame: frameA }).shouldTriggerTechnicalPause
    ).toBe(false);
    expect(
      monitor.evaluateSample({ track: liveTrack, frame: frameB }).shouldTriggerTechnicalPause
    ).toBe(false);

    // Repeat identical frameB 4 times -> frozen frame trigger on 4th
    for (let i = 0; i < 3; i++) {
      const transientStatic = monitor.evaluateSample({ track: liveTrack, frame: frameB });
      expect(transientStatic.shouldTriggerTechnicalPause).toBe(false);
    }
    const frozenTrigger = monitor.evaluateSample({ track: liveTrack, frame: frameB });
    expect(frozenTrigger.state).toBe(CameraDiagnosticState.CAMERA_FROZEN_FRAME);
    expect(frozenTrigger.shouldTriggerTechnicalPause).toBe(true);

    // Movement recovers back to CAMERA_RECOVERED
    const resumed = monitor.evaluateSample({ track: liveTrack, frame: frameA });
    expect(resumed.state).toBe(CameraDiagnosticState.CAMERA_RECOVERED);
    expect(resumed.shouldTriggerTechnicalPause).toBe(false);

    // 2. ConsecutivePresenceTracker: debounces single absent face and classifies borderline phone scores inconclusive
    const tracker = new ConsecutivePresenceTracker();
    const singleAbsent = tracker.record({
      faceCount: 0,
      secondaryDeviceDetected: false,
      secondaryDeviceConfidence: 0,
      confidence: 0.8,
      inconclusive: true,
      detectedAtIso: '2026-11-30T00:00:00.000Z',
      detectorEngine: 'MEDIAPIPE_VISION_WASM',
    });
    expect(singleAbsent.emitFaceAbsent).toBe(false);
    expect(singleAbsent.consecutiveFaceAbsent).toBe(1);

    tracker.record({
      faceCount: 0,
      secondaryDeviceDetected: false,
      secondaryDeviceConfidence: 0,
      confidence: 0.8,
      inconclusive: true,
      detectedAtIso: '2026-11-30T00:00:03.000Z',
      detectorEngine: 'MEDIAPIPE_VISION_WASM',
    });
    const sustainedAbsent = tracker.record({
      faceCount: 0,
      secondaryDeviceDetected: false,
      secondaryDeviceConfidence: 0,
      confidence: 0.82,
      inconclusive: true,
      detectedAtIso: '2026-11-30T00:00:06.000Z',
      detectorEngine: 'MEDIAPIPE_VISION_WASM',
    });
    expect(sustainedAbsent.emitFaceAbsent).toBe(true);
    expect(sustainedAbsent.consecutiveFaceAbsent).toBe(3);

    // Uncertain phone confidence (0.42) triggers inconclusive indicator without emitting PHONE_DETECTED
    const uncertainPhone = tracker.record({
      faceCount: 1,
      secondaryDeviceDetected: false,
      secondaryDeviceConfidence: 0.42,
      confidence: 0.85,
      inconclusive: true,
      detectedAtIso: '2026-11-30T00:00:09.000Z',
      detectorEngine: 'MEDIAPIPE_VISION_WASM',
    });
    expect(uncertainPhone.emitPhoneDetected).toBe(false);
    expect(uncertainPhone.emitInconclusivePhoneIndicator).toBe(true);
    expect(uncertainPhone.consecutiveFaceAbsent).toBe(0);

    // 3 consecutive detections >= 0.55 emit PHONE_DETECTED review indicator
    for (let i = 0; i < 2; i++) {
      const pre = tracker.record({
        faceCount: 1,
        secondaryDeviceDetected: true,
        secondaryDeviceConfidence: 0.81,
        confidence: 0.88,
        inconclusive: false,
        detectedAtIso: `2026-11-30T00:00:1${i}.000Z`,
        detectorEngine: 'MEDIAPIPE_VISION_WASM',
      });
      expect(pre.emitPhoneDetected).toBe(false);
    }
    const confirmedPhone = tracker.record({
      faceCount: 1,
      secondaryDeviceDetected: true,
      secondaryDeviceConfidence: 0.84,
      confidence: 0.9,
      inconclusive: false,
      detectedAtIso: '2026-11-30T00:00:18.000Z',
      detectorEngine: 'MEDIAPIPE_VISION_WASM',
    });
    expect(confirmedPhone.emitPhoneDetected).toBe(true);
    expect(confirmedPhone.consecutivePhoneDetections).toBe(3);
  });

  it('acquires local camera and emits attestation metrics only when DPO privacy gate is explicitly approved', async () => {
    const stopSpy = vi.fn();
    const fakeTrack = {
      readyState: 'live',
      muted: false,
      enabled: true,
      stop: stopSpy,
      getSettings: () => ({ width: 640, height: 480 }),
    };
    const fakeStream = {
      getTracks: () => [fakeTrack],
      getVideoTracks: () => [fakeTrack],
    } as unknown as MediaStream;

    const getUserMediaSpy = vi.fn().mockResolvedValue(fakeStream);
    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      value: { getUserMedia: getUserMediaSpy },
      configurable: true,
    });

    vi.mocked(api.getRecordingPolicyStatus).mockResolvedValue({
      privacy_gate_approved: true,
      status_code: 'ENABLED_BY_DPO',
      status_message: 'Approved for controlled test.',
      lawful_basis_reference: 'GDPR Art. 6',
      dpia_reference: 'DPIA-TEST-1',
      system_retention_days: 30,
      required_dpo_decisions: [],
      updated_at: '2026-11-30T00:00:00.000Z',
    });

    const emittedEvents: Array<{ eventType: string; cameraState?: unknown }> = [];
    const { result, unmount } = renderHook(() =>
      useCameraDiagnostics({
        attemptId: 'att-unlocked-1',
        enabled: true,
        cameraRequired: true,
        faceDetectionRequired: false,
        onDiagnosticEvent: (eventType, meta) => {
          emittedEvents.push({ eventType, cameraState: meta?.camera_state });
        },
      })
    );

    await waitFor(() => {
      expect(getUserMediaSpy).toHaveBeenCalledTimes(1);
      expect(result.current.diagnosticState).toBe(CameraDiagnosticState.CAMERA_RECOVERED);
    });

    expect(emittedEvents.some(e => e.cameraState === CameraDiagnosticState.CAMERA_RECOVERED)).toBe(
      true
    );

    await act(async () => {
      const att = await result.current.reconnectCamera();
      expect(att).not.toBeNull();
      expect(att?.frame_width).toBe(640);
      expect(att?.track_ready_state).toBe('live');
    });

    unmount();
    expect(stopSpy).toHaveBeenCalled();
  });
});
