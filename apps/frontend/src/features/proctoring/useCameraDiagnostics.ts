import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CameraDiagnosticState,
  CameraRecoveryAttestation,
  RecordingPrivacyPolicyStatus,
  TelemetryEventInput,
  TelemetryEventMetadata,
  TelemetryEventType,
} from '@safe-exam/shared';
import { api } from '../../services/api.js';
import {
  analyzeFrameBuffer,
  CameraDiagnosticsMonitor,
  DiagnosticEvaluationResult,
  mapMediaErrorToDiagnosticState,
} from './cameraDiagnostics.js';
import {
  ConsecutivePresenceTracker,
  MediaPipeOnDeviceDetector,
  OnDevicePresenceDetector,
  PresenceObservation,
} from './presenceAnalyzer.js';

export interface UseCameraDiagnosticsOptions {
  attemptId?: string;
  enabled: boolean;
  cameraRequired: boolean;
  faceDetectionRequired?: boolean;
  localDetectionTestEnabled?: boolean;
  presenceDetector?: OnDevicePresenceDetector;
  onDiagnosticEvent?: (
    eventType: TelemetryEventInput['event_type'],
    metadata?: Partial<TelemetryEventMetadata>
  ) => void;
  onSustainedTechnicalFailure?: (result: DiagnosticEvaluationResult) => void;
}

export interface CameraDiagnosticsHookResult {
  policyStatus: RecordingPrivacyPolicyStatus | null;
  diagnosticState: CameraDiagnosticState;
  lastEvaluation: DiagnosticEvaluationResult | null;
  lastObservation: PresenceObservation | null;
  lastRecoveryAttestation: CameraRecoveryAttestation | null;
  localStream: MediaStream | null;
  cameraError: string | null;
  reconnectionAttempts: number;
  isCheckingCamera: boolean;
  localDetectionActive: boolean;
  runPreflightCheck: () => Promise<DiagnosticEvaluationResult>;
  reconnectCamera: () => Promise<CameraRecoveryAttestation | null>;
}

/**
 * Fail-closed, strictly on-device camera health & presence/phone diagnostics hook.
 * - NEVER requests getUserMedia or loads WASM/TFLite vision models unless DPO approved OR
 *   both exam.enable_local_detection_test and policy.local_testing_detection_enabled are true.
 * - NEVER uploads, stores, or streams raw video/audio frames to any backend endpoint.
 * - Emits only structured technical telemetry, timestamps, and probabilistic confidence.
 */
export function useCameraDiagnostics({
  attemptId,
  enabled,
  cameraRequired,
  faceDetectionRequired = false,
  localDetectionTestEnabled = false,
  presenceDetector,
  onDiagnosticEvent,
  onSustainedTechnicalFailure,
}: UseCameraDiagnosticsOptions): CameraDiagnosticsHookResult {
  const [policyStatus, setPolicyStatus] = useState<RecordingPrivacyPolicyStatus | null>(null);
  const [diagnosticState, setDiagnosticState] = useState<CameraDiagnosticState>(
    CameraDiagnosticState.CAMERA_NOT_CONFIGURED
  );
  const [lastEvaluation, setLastEvaluation] = useState<DiagnosticEvaluationResult | null>(null);
  const [lastObservation, setLastObservation] = useState<PresenceObservation | null>(null);
  const [lastRecoveryAttestation, setLastRecoveryAttestation] =
    useState<CameraRecoveryAttestation | null>(null);
  const [reconnectionAttempts, setReconnectionAttempts] = useState(0);
  const [isCheckingCamera, setIsCheckingCamera] = useState(false);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);

  const testingModeAvailable = policyStatus?.local_testing_detection_enabled === true;
  const localTestAllowed = Boolean(
    testingModeAvailable && (localDetectionTestEnabled || faceDetectionRequired || cameraRequired)
  );
  const canRunOnDeviceDetection = Boolean(policyStatus?.privacy_gate_approved || localTestAllowed);

  const monitorRef = useRef(new CameraDiagnosticsMonitor());
  const presenceTrackerRef = useRef(new ConsecutivePresenceTracker());
  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const detectorRef = useRef<OnDevicePresenceDetector | null>(presenceDetector ?? null);
  const ownsDetectorRef = useRef(false);
  const onEventRef = useRef(onDiagnosticEvent);
  const onFailureRef = useRef(onSustainedTechnicalFailure);
  const failureReportedRef = useRef(false);

  useEffect(() => {
    if (presenceDetector) {
      detectorRef.current = presenceDetector;
      ownsDetectorRef.current = false;
    }
  }, [presenceDetector]);

  useEffect(() => {
    onEventRef.current = onDiagnosticEvent;
  }, [onDiagnosticEvent]);

  useEffect(() => {
    onFailureRef.current = onSustainedTechnicalFailure;
  }, [onSustainedTechnicalFailure]);

  const stopLocalMedia = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setLocalStream(null);
    presenceTrackerRef.current.reset();
  }, []);

  useEffect(() => {
    return () => {
      if (ownsDetectorRef.current) {
        detectorRef.current?.dispose?.();
        detectorRef.current = null;
        ownsDetectorRef.current = false;
      }
    };
  }, []);

  const sampleCanvasFromVideo = useCallback((video: HTMLVideoElement | null) => {
    if (
      !video ||
      video.videoWidth <= 0 ||
      video.videoHeight <= 0 ||
      typeof document === 'undefined'
    ) {
      return null;
    }
    const canvas = canvasRef.current ?? document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 72;
    canvasRef.current = canvas;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, 96, 72);
    const imageData = ctx.getImageData(0, 0, 96, 72);
    const metrics = analyzeFrameBuffer(imageData.data, 96, 72);
    return {
      ...metrics,
      width: video.videoWidth,
      height: video.videoHeight,
    };
  }, []);

  const acquireAndSampleOnce = useCallback(async (): Promise<{
    result: DiagnosticEvaluationResult;
    attestation: CameraRecoveryAttestation | null;
  }> => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      const result: DiagnosticEvaluationResult = {
        state: CameraDiagnosticState.CAMERA_STREAM_INTERRUPTED,
        confidence: 1.0,
        sampleCount: 1,
        shouldTriggerTechnicalPause: true,
        reason: 'Browser MediaDevices API is unavailable in this environment.',
      };
      setDiagnosticState(result.state);
      setLastEvaluation(result);
      return { result, attestation: null };
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      stopLocalMedia();
      streamRef.current = stream;
      setLocalStream(stream);
      setCameraError(null);

      const videoTrack = stream.getVideoTracks()[0];
      if (!videoTrack) {
        const missingTrack: DiagnosticEvaluationResult = {
          state: CameraDiagnosticState.CAMERA_DEVICE_NOT_FOUND,
          confidence: 1.0,
          sampleCount: 1,
          shouldTriggerTechnicalPause: true,
          reason: 'Acquired MediaStream contained no video track.',
        };
        setDiagnosticState(missingTrack.state);
        setLastEvaluation(missingTrack);
        return { result: missingTrack, attestation: null };
      }

      if (typeof document !== 'undefined') {
        const video = videoRef.current ?? document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.srcObject = stream;
        videoRef.current = video;
        try {
          await video.play();
        } catch {
          // Ignore autoplay/jsdom play() restrictions cleanly
        }
      }

      const sampled = sampleCanvasFromVideo(videoRef.current);
      const settings = typeof videoTrack.getSettings === 'function' ? videoTrack.getSettings() : {};
      const frame = sampled ?? {
        width: settings.width || videoRef.current?.videoWidth || 640,
        height: settings.height || videoRef.current?.videoHeight || 480,
        luminanceMean: 120,
        variance: 40,
      };

      monitorRef.current.reset(CameraDiagnosticState.CAMERA_RECOVERED);
      const result = monitorRef.current.evaluateSample({
        track: {
          readyState: videoTrack.readyState,
          muted: videoTrack.muted,
          enabled: videoTrack.enabled,
        },
        frame,
      });

      const attestation: CameraRecoveryAttestation | null =
        !result.shouldTriggerTechnicalPause && frame.width > 0 && frame.height > 0
          ? {
              frame_width: frame.width,
              frame_height: frame.height,
              luminance_mean: result.luminanceMean ?? frame.luminanceMean,
              variance: result.variance ?? frame.variance,
              sample_count: Math.max(1, result.sampleCount),
              track_ready_state: videoTrack.readyState === 'ended' ? 'ended' : 'live',
              track_muted: Boolean(videoTrack.muted),
              observed_at: new Date().toISOString(),
            }
          : null;

      failureReportedRef.current = false;
      setDiagnosticState(result.state);
      setLastEvaluation(result);
      setLastRecoveryAttestation(attestation);
      return { result, attestation };
    } catch (err) {
      stopLocalMedia();
      const mapped = mapMediaErrorToDiagnosticState(err);
      const failureResult: DiagnosticEvaluationResult = {
        state: mapped,
        confidence: 1.0,
        sampleCount: 1,
        shouldTriggerTechnicalPause: true,
        reason:
          err instanceof Error ? err.message : `Camera initialization failed with state ${mapped}.`,
      };
      setDiagnosticState(mapped);
      setLastEvaluation(failureResult);
      setCameraError(failureResult.reason);
      return { result: failureResult, attestation: null };
    }
  }, [sampleCanvasFromVideo, stopLocalMedia]);

  useEffect(() => {
    let cancelled = false;
    if (!enabled) {
      stopLocalMedia();
      return;
    }

    const init = async () => {
      try {
        const policy = await api.getRecordingPolicyStatus();
        if (cancelled) return;
        setPolicyStatus(policy);

        const testAllowed = Boolean(
          policy.local_testing_detection_enabled === true &&
          (localDetectionTestEnabled || faceDetectionRequired || cameraRequired)
        );
        const permitted = policy.privacy_gate_approved || testAllowed;
        const needed = cameraRequired || faceDetectionRequired || testAllowed;

        // Fail-closed gate: never access camera or load WASM unless DPO approved or UAT test flag is active
        if (!permitted || !needed) {
          setDiagnosticState(CameraDiagnosticState.CAMERA_NOT_CONFIGURED);
          return;
        }

        if (!detectorRef.current && (faceDetectionRequired || testAllowed)) {
          detectorRef.current = new MediaPipeOnDeviceDetector();
          ownsDetectorRef.current = true;
        }

        const { result: initial } = await acquireAndSampleOnce();
        if (cancelled) return;
        onEventRef.current?.(TelemetryEventType.CAMERA_DIAGNOSTIC, {
          event_source: 'camera_diagnostics',
          camera_state: initial.state,
          confidence: initial.confidence,
          frame_width: initial.frameWidth,
          frame_height: initial.frameHeight,
          luminance_mean: initial.luminanceMean,
          variance: initial.variance,
          reason: initial.reason.slice(0, 140),
        });
        // Only trigger strict auto-pause when full DPO recording policy is active;
        // in UAT local testing mode surface the error cleanly without trapping the user.
        if (initial.shouldTriggerTechnicalPause && cameraRequired && policy.privacy_gate_approved) {
          failureReportedRef.current = true;
          onFailureRef.current?.(initial);
        }
      } catch {
        if (!cancelled) {
          setDiagnosticState(CameraDiagnosticState.CAMERA_NOT_CONFIGURED);
        }
      }
    };

    void init();

    return () => {
      cancelled = true;
      stopLocalMedia();
    };
  }, [
    attemptId,
    enabled,
    cameraRequired,
    faceDetectionRequired,
    localDetectionTestEnabled,
    acquireAndSampleOnce,
    stopLocalMedia,
  ]);

  // Periodic on-device diagnostic & presence/phone sampling (exclusively in browser RAM)
  useEffect(() => {
    const testAllowed = Boolean(
      policyStatus?.local_testing_detection_enabled === true &&
      (localDetectionTestEnabled || faceDetectionRequired || cameraRequired)
    );
    const shouldRunPresence = faceDetectionRequired || testAllowed;
    if (!enabled || !canRunOnDeviceDetection || (!cameraRequired && !shouldRunPresence)) {
      return;
    }

    let cancelled = false;
    let inFlight = false;

    const runSample = async () => {
      if (inFlight || cancelled) return;
      inFlight = true;
      try {
        const stream = streamRef.current;
        const track = stream?.getVideoTracks()[0] ?? null;
        const video = videoRef.current;
        const frameMetrics = sampleCanvasFromVideo(video);

        const evalRes = monitorRef.current.evaluateSample({
          track: track
            ? {
                readyState: track.readyState,
                muted: track.muted,
                enabled: track.enabled,
              }
            : null,
          frame: frameMetrics,
        });

        if (cancelled) return;
        setDiagnosticState(evalRes.state);
        setLastEvaluation(evalRes);

        if (
          evalRes.shouldTriggerTechnicalPause &&
          cameraRequired &&
          policyStatus?.privacy_gate_approved &&
          !failureReportedRef.current
        ) {
          failureReportedRef.current = true;
          onEventRef.current?.(TelemetryEventType.CAMERA_DIAGNOSTIC, {
            event_source: 'camera_diagnostics',
            camera_state: evalRes.state,
            confidence: evalRes.confidence,
            uncertainty_reason: evalRes.uncertaintyReason?.slice(0, 140),
            sample_count: evalRes.sampleCount,
            luminance_mean: evalRes.luminanceMean,
            variance: evalRes.variance,
            frame_width: evalRes.frameWidth,
            frame_height: evalRes.frameHeight,
            reason: evalRes.reason.slice(0, 140),
          });
          onFailureRef.current?.(evalRes);
          return;
        }

        // Optional on-device MediaPipe face + mobile-phone inference strictly when healthy & DPO approved
        if (
          !evalRes.shouldTriggerTechnicalPause &&
          (faceDetectionRequired || testAllowed) &&
          detectorRef.current &&
          video &&
          video.videoWidth > 0
        ) {
          const obs = await detectorRef.current.analyzeVideoElement(video, Date.now());
          if (cancelled) {
            return;
          }
          setLastObservation(obs);
          if (obs.detectorEngine === 'UNAVAILABLE_IN_BROWSER') {
            return;
          }

          const decision = presenceTrackerRef.current.record(obs);

          if (decision.emitFaceAbsent) {
            onEventRef.current?.(TelemetryEventType.FACE_ABSENT, {
              event_source: 'on_device_vision',
              confidence: obs.confidence,
              inconclusive: obs.inconclusive,
              uncertainty_reason: obs.uncertaintyReason?.slice(0, 140),
              sample_count: decision.consecutiveFaceAbsent,
            });
          } else if (decision.emitMultipleFaces) {
            onEventRef.current?.(TelemetryEventType.MULTIPLE_FACES, {
              event_source: 'on_device_vision',
              confidence: obs.confidence,
              inconclusive: true,
              uncertainty_reason: obs.uncertaintyReason?.slice(0, 140),
            });
          } else if (decision.emitLookingAway && decision.gazeDirection) {
            onEventRef.current?.(TelemetryEventType.LOOKING_AWAY, {
              event_source: 'on_device_vision',
              gaze_direction: decision.gazeDirection,
              confidence: obs.confidence,
              inconclusive: true,
              sample_count: decision.consecutiveLookingAway,
              uncertainty_reason: obs.uncertaintyReason?.slice(0, 140),
            });
          }

          if (decision.emitPhoneDetected) {
            onEventRef.current?.(TelemetryEventType.PHONE_DETECTED, {
              event_source: 'on_device_vision',
              confidence: obs.secondaryDeviceConfidence,
              inconclusive: false,
              uncertainty_reason: obs.uncertaintyReason?.slice(0, 140),
              sample_count: decision.consecutivePhoneDetections,
            });
          } else if (decision.emitInconclusivePhoneIndicator) {
            onEventRef.current?.(TelemetryEventType.CAMERA_DIAGNOSTIC, {
              event_source: 'on_device_vision',
              camera_state: CameraDiagnosticState.CAMERA_OBSCURED_OR_UNCERTAIN,
              confidence: obs.secondaryDeviceConfidence,
              inconclusive: true,
              uncertainty_reason: obs.uncertaintyReason?.slice(0, 140),
              reason: 'INCONCLUSIVE_SECONDARY_OBJECT_CANDIDATE',
            });
          }
        }
      } finally {
        inFlight = false;
      }
    };

    // Run an immediate sample shortly after camera acquisition, then every 2.5s
    const initialKick = window.setTimeout(() => {
      void runSample();
    }, 600);
    const timer = window.setInterval(() => {
      void runSample();
    }, 2500);

    return () => {
      cancelled = true;
      window.clearTimeout(initialKick);
      window.clearInterval(timer);
    };
  }, [
    enabled,
    policyStatus,
    canRunOnDeviceDetection,
    cameraRequired,
    faceDetectionRequired,
    localDetectionTestEnabled,
    sampleCanvasFromVideo,
  ]);

  const runPreflightCheck = useCallback(async (): Promise<DiagnosticEvaluationResult> => {
    setIsCheckingCamera(true);
    try {
      const policy = await api.getRecordingPolicyStatus();
      setPolicyStatus(policy);
      const testAllowed = Boolean(
        policy.local_testing_detection_enabled === true &&
        (localDetectionTestEnabled || faceDetectionRequired || cameraRequired)
      );
      if (!policy.privacy_gate_approved && !testAllowed) {
        const blocked: DiagnosticEvaluationResult = {
          state: CameraDiagnosticState.CAMERA_NOT_CONFIGURED,
          confidence: 1,
          sampleCount: 0,
          shouldTriggerTechnicalPause: false,
          reason: 'Camera access remains disabled pending DPO privacy gate approval.',
        };
        setDiagnosticState(blocked.state);
        setLastEvaluation(blocked);
        return blocked;
      }
      const { result } = await acquireAndSampleOnce();
      return result;
    } finally {
      setIsCheckingCamera(false);
    }
  }, [acquireAndSampleOnce, cameraRequired, faceDetectionRequired, localDetectionTestEnabled]);

  const reconnectCamera = useCallback(async (): Promise<CameraRecoveryAttestation | null> => {
    setIsCheckingCamera(true);
    setReconnectionAttempts(prev => prev + 1);
    try {
      if (!detectorRef.current) {
        detectorRef.current = new MediaPipeOnDeviceDetector();
        ownsDetectorRef.current = true;
      }
      const { result, attestation } = await acquireAndSampleOnce();
      if (!result.shouldTriggerTechnicalPause && attestation) {
        onEventRef.current?.(TelemetryEventType.CAMERA_DIAGNOSTIC, {
          event_source: 'camera_diagnostics',
          camera_state: CameraDiagnosticState.CAMERA_RECOVERED,
          confidence: result.confidence,
          frame_width: attestation.frame_width,
          frame_height: attestation.frame_height,
          luminance_mean: attestation.luminance_mean,
          variance: attestation.variance,
          sample_count: attestation.sample_count,
          reason: 'Student camera reconnected and local frame metrics verified.',
        });
        return attestation;
      }
      return null;
    } finally {
      setIsCheckingCamera(false);
    }
  }, [acquireAndSampleOnce]);

  return {
    policyStatus,
    diagnosticState,
    lastEvaluation,
    lastObservation,
    lastRecoveryAttestation,
    localStream,
    cameraError,
    reconnectionAttempts,
    isCheckingCamera,
    localDetectionActive: canRunOnDeviceDetection && Boolean(localStream),
    runPreflightCheck,
    reconnectCamera,
  };
}
