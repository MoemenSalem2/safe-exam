import { CameraDiagnosticState, RISK_SCORING_CONSTANTS } from '@safe-exam/shared';

export interface FrameMetrics {
  width: number;
  height: number;
  luminanceMean: number;
  variance: number;
  sampleSignature?: number[];
}

export interface DiagnosticEvaluationResult {
  state: CameraDiagnosticState;
  confidence: number;
  uncertaintyReason?: string;
  sampleCount: number;
  luminanceMean?: number;
  variance?: number;
  frameWidth?: number;
  frameHeight?: number;
  shouldTriggerTechnicalPause: boolean;
  reason: string;
}

/**
 * Computes luminance mean, luminance variance, and a compact 32-point in-RAM signature
 * for frozen-frame delta detection. Never persists or transmits raw image pixels.
 */
export function analyzeFrameBuffer(
  rgba: Uint8ClampedArray | number[],
  width: number,
  height: number
): FrameMetrics {
  if (width <= 0 || height <= 0 || rgba.length < 4) {
    return { width: 0, height: 0, luminanceMean: 0, variance: 0, sampleSignature: [] };
  }

  const totalPixels = Math.min(Math.floor(rgba.length / 4), width * height);
  const stride = Math.max(1, Math.floor(totalPixels / 1024));
  const signatureStride = Math.max(1, Math.floor(totalPixels / 32));
  const signature: number[] = [];

  let sum = 0;
  let sumSq = 0;
  let count = 0;

  for (let i = 0; i < totalPixels; i += stride) {
    const offset = i * 4;
    const r = rgba[offset] ?? 0;
    const g = rgba[offset + 1] ?? 0;
    const b = rgba[offset + 2] ?? 0;
    const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
    sum += luminance;
    sumSq += luminance * luminance;
    count++;
  }

  for (let i = 0; i < totalPixels && signature.length < 32; i += signatureStride) {
    const offset = i * 4;
    const luminance =
      0.299 * (rgba[offset] ?? 0) +
      0.587 * (rgba[offset + 1] ?? 0) +
      0.114 * (rgba[offset + 2] ?? 0);
    signature.push(Number(luminance.toFixed(1)));
  }

  if (count === 0) {
    return { width, height, luminanceMean: 0, variance: 0, sampleSignature: [] };
  }

  const mean = sum / count;
  const variance = Math.max(0, sumSq / count - mean * mean);

  return {
    width,
    height,
    luminanceMean: Number(mean.toFixed(2)),
    variance: Number(variance.toFixed(2)),
    sampleSignature: signature,
  };
}

export function computeSignatureDelta(prev?: number[], next?: number[]): number | null {
  if (!prev || !next || prev.length === 0 || prev.length !== next.length) {
    return null;
  }
  let totalDiff = 0;
  for (let i = 0; i < prev.length; i++) {
    totalDiff += Math.abs(prev[i] - next[i]);
  }
  return Number((totalDiff / prev.length).toFixed(3));
}

/**
 * Maps browser MediaDevices.getUserMedia DOMException names into deterministic camera states.
 */
export function mapMediaErrorToDiagnosticState(err: unknown): CameraDiagnosticState {
  const errName =
    err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
  if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
    return CameraDiagnosticState.CAMERA_PERMISSION_DENIED;
  }
  if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
    return CameraDiagnosticState.CAMERA_DEVICE_NOT_FOUND;
  }
  return CameraDiagnosticState.CAMERA_STREAM_INTERRUPTED;
}

export interface TrackSnapshot {
  readyState: string;
  muted: boolean;
  enabled: boolean;
}

export interface MonitorConfig {
  consecutiveThreshold?: number;
  blackLuminanceThreshold?: number;
  obscuredVarianceThreshold?: number;
  frozenFrameDiffThreshold?: number;
  frameStaleMs?: number;
}

/**
 * Multi-sample debounced state machine for on-device camera technical diagnostics.
 * Covers permission denial, disconnection, ended/muted tracks, missing frames,
 * frozen frames, black/low-light images, obscured lens, and healthy recovery.
 */
export class CameraDiagnosticsMonitor {
  private readonly consecutiveThreshold: number;
  private readonly blackLuminanceThreshold: number;
  private readonly obscuredVarianceThreshold: number;
  private readonly frozenFrameDiffThreshold: number;
  private readonly frameStaleMs: number;

  private consecutiveDarkSamples = 0;
  private consecutiveObscuredSamples = 0;
  private consecutiveFrozenSamples = 0;
  private consecutiveMutedSamples = 0;
  private consecutiveNoFrameSamples = 0;
  private consecutiveHealthySamples = 0;
  private previousSignature: number[] | undefined;
  private currentState: CameraDiagnosticState = CameraDiagnosticState.CAMERA_NOT_CONFIGURED;
  private lastHealthyFrameAt: number | null = null;
  private lastMetrics: FrameMetrics | null = null;

  constructor(config: MonitorConfig = {}) {
    this.consecutiveThreshold =
      config.consecutiveThreshold ?? RISK_SCORING_CONSTANTS.CAMERA_CONSECUTIVE_SAMPLE_THRESHOLD;
    this.blackLuminanceThreshold =
      config.blackLuminanceThreshold ?? RISK_SCORING_CONSTANTS.BLACK_FRAME_LUMINANCE_THRESHOLD;
    this.obscuredVarianceThreshold =
      config.obscuredVarianceThreshold ?? RISK_SCORING_CONSTANTS.OBSCURED_VARIANCE_THRESHOLD;
    this.frozenFrameDiffThreshold =
      config.frozenFrameDiffThreshold ?? RISK_SCORING_CONSTANTS.FROZEN_FRAME_DIFF_THRESHOLD;
    this.frameStaleMs = config.frameStaleMs ?? 6000;
  }

  public getState(): CameraDiagnosticState {
    return this.currentState;
  }

  public getLastMetrics(): FrameMetrics | null {
    return this.lastMetrics;
  }

  public reset(initialState = CameraDiagnosticState.CAMERA_NOT_CONFIGURED): void {
    this.consecutiveDarkSamples = 0;
    this.consecutiveObscuredSamples = 0;
    this.consecutiveFrozenSamples = 0;
    this.consecutiveMutedSamples = 0;
    this.consecutiveNoFrameSamples = 0;
    this.consecutiveHealthySamples = 0;
    this.previousSignature = undefined;
    this.lastHealthyFrameAt = null;
    this.lastMetrics = null;
    this.currentState = initialState;
  }

  public evaluateSample(params: {
    track: TrackSnapshot | null;
    frame?: FrameMetrics | null;
    nowMs?: number;
    timeSinceLastFrameMs?: number;
  }): DiagnosticEvaluationResult {
    const nowMs = params.nowMs ?? Date.now();
    const { track, frame } = params;

    if (!track) {
      this.currentState = CameraDiagnosticState.CAMERA_STREAM_INTERRUPTED;
      return {
        state: this.currentState,
        confidence: 1.0,
        sampleCount: 1,
        shouldTriggerTechnicalPause: true,
        reason: 'Active video track disconnected or missing from local media stream.',
      };
    }

    if (track.readyState === 'ended') {
      this.currentState = CameraDiagnosticState.CAMERA_TRACK_ENDED;
      return {
        state: this.currentState,
        confidence: 1.0,
        sampleCount: 1,
        shouldTriggerTechnicalPause: true,
        reason: 'Camera hardware track transitioned to readyState ended.',
      };
    }

    if (track.muted || !track.enabled) {
      this.consecutiveMutedSamples++;
      this.consecutiveHealthySamples = 0;
      const reached = this.consecutiveMutedSamples >= this.consecutiveThreshold;
      if (reached) {
        this.currentState = CameraDiagnosticState.CAMERA_TRACK_MUTED;
      }
      return {
        state: reached ? CameraDiagnosticState.CAMERA_TRACK_MUTED : this.currentState,
        confidence: Math.min(1, this.consecutiveMutedSamples / this.consecutiveThreshold),
        uncertaintyReason: reached
          ? undefined
          : 'Awaiting sustained muted sample confirmation before pausing.',
        sampleCount: this.consecutiveMutedSamples,
        shouldTriggerTechnicalPause: reached,
        reason: reached
          ? `Camera track remained muted for ${this.consecutiveMutedSamples} consecutive checks.`
          : 'Transient muted track observed; waiting for confirmation threshold.',
      };
    }
    this.consecutiveMutedSamples = 0;

    const elapsedNoFrame =
      params.timeSinceLastFrameMs ??
      (this.lastHealthyFrameAt !== null ? Math.max(0, nowMs - this.lastHealthyFrameAt) : 0);

    if (!frame || frame.width <= 0 || frame.height <= 0 || elapsedNoFrame > this.frameStaleMs) {
      this.consecutiveNoFrameSamples++;
      this.consecutiveHealthySamples = 0;
      const reached = this.consecutiveNoFrameSamples >= this.consecutiveThreshold;
      if (reached) {
        this.currentState = CameraDiagnosticState.CAMERA_NO_FRAMES;
      }
      return {
        state: reached ? CameraDiagnosticState.CAMERA_NO_FRAMES : this.currentState,
        confidence: Math.min(1, this.consecutiveNoFrameSamples / this.consecutiveThreshold),
        uncertaintyReason: reached
          ? undefined
          : 'Verifying whether missing/stale frames persist across multiple sample ticks.',
        sampleCount: this.consecutiveNoFrameSamples,
        frameWidth: frame?.width,
        frameHeight: frame?.height,
        shouldTriggerTechnicalPause: reached,
        reason: reached
          ? `No valid live video frames received across ${this.consecutiveNoFrameSamples} checks.`
          : 'Temporary zero-dimension or stale frame observed.',
      };
    }
    this.consecutiveNoFrameSamples = 0;
    this.lastMetrics = frame;

    // Very dark image classification (hardware shutter vs dark lighting) with debounce
    if (frame.luminanceMean < this.blackLuminanceThreshold) {
      this.consecutiveDarkSamples++;
      this.consecutiveObscuredSamples = 0;
      this.consecutiveFrozenSamples = 0;
      this.consecutiveHealthySamples = 0;
      this.previousSignature = frame.sampleSignature;
      const reached = this.consecutiveDarkSamples >= this.consecutiveThreshold;
      if (reached) {
        this.currentState = CameraDiagnosticState.CAMERA_BLACK_OR_LOW_LIGHT;
      }
      return {
        state: reached ? CameraDiagnosticState.CAMERA_BLACK_OR_LOW_LIGHT : this.currentState,
        confidence: Math.min(1, this.consecutiveDarkSamples / this.consecutiveThreshold),
        uncertaintyReason:
          'Low luminance cannot automatically distinguish hardware shutter vs dark room.',
        sampleCount: this.consecutiveDarkSamples,
        luminanceMean: frame.luminanceMean,
        variance: frame.variance,
        frameWidth: frame.width,
        frameHeight: frame.height,
        shouldTriggerTechnicalPause: reached,
        reason: reached
          ? `Sustained dark frames detected (mean luminance ${frame.luminanceMean} < ${this.blackLuminanceThreshold} for ${this.consecutiveDarkSamples} samples).`
          : `Single/brief dark frame (${this.consecutiveDarkSamples}/${this.consecutiveThreshold}); debounced.`,
      };
    }
    this.consecutiveDarkSamples = 0;

    // Flat non-black covered lens / uniform obstacle (low pixel variance)
    if (frame.variance < this.obscuredVarianceThreshold) {
      this.consecutiveObscuredSamples++;
      this.consecutiveFrozenSamples = 0;
      this.consecutiveHealthySamples = 0;
      this.previousSignature = frame.sampleSignature;
      const reached = this.consecutiveObscuredSamples >= this.consecutiveThreshold;
      if (reached) {
        this.currentState = CameraDiagnosticState.CAMERA_OBSCURED_OR_UNCERTAIN;
      }
      return {
        state: reached ? CameraDiagnosticState.CAMERA_OBSCURED_OR_UNCERTAIN : this.currentState,
        confidence: Math.min(1, this.consecutiveObscuredSamples / this.consecutiveThreshold),
        uncertaintyReason: 'Low spatial contrast may indicate a covered lens or flat wall.',
        sampleCount: this.consecutiveObscuredSamples,
        luminanceMean: frame.luminanceMean,
        variance: frame.variance,
        frameWidth: frame.width,
        frameHeight: frame.height,
        shouldTriggerTechnicalPause: reached,
        reason: reached
          ? `Sustained uniform/obscured image (variance ${frame.variance} < ${this.obscuredVarianceThreshold} for ${this.consecutiveObscuredSamples} samples).`
          : `Brief low-contrast frame (${this.consecutiveObscuredSamples}/${this.consecutiveThreshold}); debounced.`,
      };
    }
    this.consecutiveObscuredSamples = 0;

    // Frozen-frame detection (identical frame repeating across consecutive samples despite live track)
    const sigDelta = computeSignatureDelta(this.previousSignature, frame.sampleSignature);
    this.previousSignature = frame.sampleSignature;

    if (sigDelta !== null && sigDelta < this.frozenFrameDiffThreshold) {
      this.consecutiveFrozenSamples++;
      this.consecutiveHealthySamples = 0;
      const reached = this.consecutiveFrozenSamples >= this.consecutiveThreshold;
      if (reached) {
        this.currentState = CameraDiagnosticState.CAMERA_FROZEN_FRAME;
      }
      return {
        state: reached ? CameraDiagnosticState.CAMERA_FROZEN_FRAME : this.currentState,
        confidence: Math.min(1, this.consecutiveFrozenSamples / this.consecutiveThreshold),
        uncertaintyReason:
          'Static image could result from a frozen camera driver or motionless synthetic feed.',
        sampleCount: this.consecutiveFrozenSamples,
        luminanceMean: frame.luminanceMean,
        variance: frame.variance,
        frameWidth: frame.width,
        frameHeight: frame.height,
        shouldTriggerTechnicalPause: reached,
        reason: reached
          ? `Sustained frozen frames detected (pixel delta ${sigDelta} < ${this.frozenFrameDiffThreshold} for ${this.consecutiveFrozenSamples} checks).`
          : `Static frame candidate (${this.consecutiveFrozenSamples}/${this.consecutiveThreshold}); debounced.`,
      };
    }
    this.consecutiveFrozenSamples = 0;

    // Healthy live non-frozen frame observed
    this.lastHealthyFrameAt = nowMs;
    this.consecutiveHealthySamples++;
    const hadPreviousFailure =
      this.currentState !== CameraDiagnosticState.CAMERA_NOT_CONFIGURED &&
      this.currentState !== CameraDiagnosticState.CAMERA_RECOVERED;

    if (this.currentState === CameraDiagnosticState.CAMERA_NOT_CONFIGURED || hadPreviousFailure) {
      this.currentState = CameraDiagnosticState.CAMERA_RECOVERED;
    }

    return {
      state: this.currentState,
      confidence: 1.0,
      sampleCount: this.consecutiveHealthySamples,
      luminanceMean: frame.luminanceMean,
      variance: frame.variance,
      frameWidth: frame.width,
      frameHeight: frame.height,
      shouldTriggerTechnicalPause: false,
      reason: hadPreviousFailure
        ? 'Camera recovered with live changing luminance and contrast.'
        : 'Camera stream healthy.',
    };
  }
}
