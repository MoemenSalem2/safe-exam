import { RISK_SCORING_CONSTANTS } from '@safe-exam/shared';

/**
 * Privacy-Gated On-Device Face Presence & Secondary-Device (Phone) Analyzer.
 *
 * Model Architecture (loaded strictly lazily after Institutional DPO approval):
 * - Face Presence: MediaPipe FaceDetector (BlazeFace short-range TFLite, Apache-2.0)
 * - Object / Phone Detection: MediaPipe ObjectDetector (EfficientDet-Lite0 COCO, Apache-2.0)
 *   detecting label 'cell phone' strictly inside the visible camera field of view.
 *
 * Privacy & Fairness Constraints:
 * - Zero raw video frames leave browser memory; inference executes via local WASM/WebGL assets.
 * - Cannot detect devices positioned outside the camera's field of view or obscured from view.
 * - Never performs facial identification, emotion inference, or voice transcription.
 * - Requires multiple consecutive detections above confidence thresholds; low-confidence
 *   detections are marked inconclusive and never trigger automated punishment.
 */
export type HeadPoseDirection = 'CENTER' | 'LEFT' | 'RIGHT' | 'UP' | 'DOWN';

export interface PresenceObservation {
  faceCount: number | null;
  secondaryDeviceDetected: boolean;
  secondaryDeviceConfidence: number;
  confidence: number;
  inconclusive: boolean;
  gazeDirection?: HeadPoseDirection;
  uncertaintyReason?: string;
  detectedAtIso: string;
  detectorEngine:
    | 'MEDIAPIPE_VISION_WASM'
    | 'BROWSER_FACE_DETECTOR'
    | 'CUSTOM_INJECTED'
    | 'UNAVAILABLE_IN_BROWSER';
}

export interface ConsecutivePresenceDecision {
  emitFaceAbsent: boolean;
  emitMultipleFaces: boolean;
  emitPhoneDetected: boolean;
  emitInconclusivePhoneIndicator: boolean;
  emitLookingAway: boolean;
  gazeDirection?: Exclude<HeadPoseDirection, 'CENTER'>;
  consecutiveFaceAbsent: number;
  consecutivePhoneDetections: number;
  consecutiveLookingAway: number;
}

export interface OnDevicePresenceDetector {
  analyzeVideoElement(video: HTMLVideoElement, timestampMs?: number): Promise<PresenceObservation>;
  dispose?: () => void;
}

/**
 * Tracks consecutive presence & phone detections across polling intervals so single-frame
 * false positives never trigger review indicators.
 */
export class ConsecutivePresenceTracker {
  private faceAbsentStreak = 0;
  private multipleFacesStreak = 0;
  private phoneDetectedStreak = 0;
  private lookingAwayStreak = 0;

  private readonly faceAbsentThreshold = RISK_SCORING_CONSTANTS.FACE_ABSENT_CONSECUTIVE_THRESHOLD;
  private readonly phoneStreakThreshold = RISK_SCORING_CONSTANTS.PHONE_CONSECUTIVE_SAMPLE_THRESHOLD;
  private readonly lookingAwayStreakThreshold = 3;
  private readonly phoneMinConfidence = RISK_SCORING_CONSTANTS.PHONE_CONFIDENCE_THRESHOLD;
  private readonly phoneUncertainMin = RISK_SCORING_CONSTANTS.PHONE_UNCERTAIN_MIN_CONFIDENCE;

  public reset(): void {
    this.faceAbsentStreak = 0;
    this.multipleFacesStreak = 0;
    this.phoneDetectedStreak = 0;
    this.lookingAwayStreak = 0;
  }

  public record(obs: PresenceObservation): ConsecutivePresenceDecision {
    let emitFaceAbsent = false;
    let emitMultipleFaces = false;
    let emitPhoneDetected = false;
    let emitInconclusivePhoneIndicator = false;
    let emitLookingAway = false;
    let gazeDirection: Exclude<HeadPoseDirection, 'CENTER'> | undefined;

    if (obs.faceCount === 0) {
      this.faceAbsentStreak++;
      this.multipleFacesStreak = 0;
      this.lookingAwayStreak = 0;
      if (this.faceAbsentStreak >= this.faceAbsentThreshold) {
        emitFaceAbsent = true;
      }
    } else if (obs.faceCount !== null && obs.faceCount > 1) {
      this.faceAbsentStreak = 0;
      this.lookingAwayStreak = 0;
      this.multipleFacesStreak++;
      if (this.multipleFacesStreak >= 3) {
        emitMultipleFaces = true;
      }
    } else if (obs.faceCount === 1) {
      this.faceAbsentStreak = 0;
      this.multipleFacesStreak = 0;
      if (obs.gazeDirection && obs.gazeDirection !== 'CENTER') {
        this.lookingAwayStreak++;
        if (this.lookingAwayStreak >= this.lookingAwayStreakThreshold) {
          emitLookingAway = true;
          gazeDirection = obs.gazeDirection;
        }
      } else {
        this.lookingAwayStreak = 0;
      }
    }

    if (obs.secondaryDeviceDetected && obs.secondaryDeviceConfidence >= this.phoneMinConfidence) {
      this.phoneDetectedStreak++;
      if (this.phoneDetectedStreak >= this.phoneStreakThreshold) {
        emitPhoneDetected = true;
      }
    } else if (
      obs.secondaryDeviceConfidence >= this.phoneUncertainMin &&
      obs.secondaryDeviceConfidence < this.phoneMinConfidence
    ) {
      // Uncertain classification is explicitly marked inconclusive without escalating to PHONE_DETECTED
      this.phoneDetectedStreak = 0;
      emitInconclusivePhoneIndicator = true;
    } else {
      this.phoneDetectedStreak = 0;
    }

    return {
      emitFaceAbsent,
      emitMultipleFaces,
      emitPhoneDetected,
      emitInconclusivePhoneIndicator,
      emitLookingAway,
      gazeDirection,
      consecutiveFaceAbsent: this.faceAbsentStreak,
      consecutivePhoneDetections: this.phoneDetectedStreak,
      consecutiveLookingAway: this.lookingAwayStreak,
    };
  }
}

interface BrowserFaceDetectorCtor {
  new (options?: { fastMode?: boolean; maxDetectedFaces?: number }): {
    detect: (input: HTMLVideoElement) => Promise<Array<{ boundingBox?: DOMRectReadOnly }>>;
  };
}

interface Keypoint {
  x?: number;
  y?: number;
}

interface FaceDetectionItem {
  categories?: Array<{ score?: number }>;
  keypoints?: Keypoint[];
  boundingBox?: {
    originX?: number;
    originY?: number;
    width?: number;
    height?: number;
  };
}

/**
 * Estimates coarse head direction from BlazeFace 6-keypoint output:
 * [0] rightEye, [1] leftEye, [2] noseTip, [3] mouthCenter, [4] rightEar, [5] leftEar.
 * Runs purely in memory; zero biometric templates or face identities are stored.
 */
export function estimateHeadPoseDirection(keypoints?: Keypoint[]): HeadPoseDirection {
  if (!keypoints || keypoints.length < 4) return 'CENTER';
  const [rightEye, leftEye, nose, mouth] = keypoints;
  if (
    rightEye?.x === undefined ||
    leftEye?.x === undefined ||
    nose?.x === undefined ||
    rightEye?.y === undefined ||
    leftEye?.y === undefined ||
    nose?.y === undefined ||
    mouth?.y === undefined
  ) {
    return 'CENTER';
  }

  const eyeDist = Math.abs(leftEye.x - rightEye.x);
  if (eyeDist < 0.01) return 'CENTER';

  const eyeMidX = (rightEye.x + leftEye.x) / 2;
  const eyeMidY = (rightEye.y + leftEye.y) / 2;
  const yawRatio = (nose.x - eyeMidX) / eyeDist;

  // Threshold tuned so natural reading glances stay CENTER while sustained head turns flag
  if (yawRatio <= -0.3) return 'RIGHT';
  if (yawRatio >= 0.3) return 'LEFT';

  const eyeToMouth = mouth.y - eyeMidY;
  if (eyeToMouth > 0.01) {
    const pitchRatio = (nose.y - eyeMidY) / eyeToMouth;
    if (pitchRatio >= 0.8) return 'DOWN';
    if (pitchRatio <= 0.32) return 'UP';
  }

  return 'CENTER';
}

function computeIoU(
  a: NonNullable<FaceDetectionItem['boundingBox']>,
  b: NonNullable<FaceDetectionItem['boundingBox']>
): number {
  const ax1 = a.originX ?? 0;
  const ay1 = a.originY ?? 0;
  const ax2 = ax1 + (a.width ?? 0);
  const ay2 = ay1 + (a.height ?? 0);
  const bx1 = b.originX ?? 0;
  const by1 = b.originY ?? 0;
  const bx2 = bx1 + (b.width ?? 0);
  const by2 = by1 + (b.height ?? 0);
  const interX = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1));
  const interY = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
  const interArea = interX * interY;
  const unionArea = (a.width ?? 0) * (a.height ?? 0) + (b.width ?? 0) * (b.height ?? 0) - interArea;
  return unionArea > 0 ? interArea / unionArea : 0;
}

/**
 * Deduplicates overlapping BlazeFace boxes and filters tiny low-confidence
 * background false positives (posters, reflections, shoulder/ear duplicates).
 */
export function filterRealFaceDetections(raw: FaceDetectionItem[]): FaceDetectionItem[] {
  const confident = raw
    .filter(d => (d.categories?.[0]?.score ?? 0) >= 0.72)
    .sort((a, b) => (b.categories?.[0]?.score ?? 0) - (a.categories?.[0]?.score ?? 0));

  if (confident.length <= 1) return confident;

  const largestArea = Math.max(
    ...confident.map(d => (d.boundingBox?.width ?? 0) * (d.boundingBox?.height ?? 0))
  );

  const kept: FaceDetectionItem[] = [];
  for (const det of confident) {
    const box = det.boundingBox;
    const score = det.categories?.[0]?.score ?? 0;
    const area = (box?.width ?? 0) * (box?.height ?? 0);

    // Ignore tiny background shapes (posters/reflections) unless score is very high
    if (largestArea > 0 && area > 0 && area < largestArea * 0.35 && score < 0.85) {
      continue;
    }

    const overlapsExisting = kept.some(prev => {
      if (!box || !prev.boundingBox) return false;
      if (computeIoU(box, prev.boundingBox) >= 0.25) return true;
      const cx = (box.originX ?? 0) + (box.width ?? 0) / 2;
      const cy = (box.originY ?? 0) + (box.height ?? 0) / 2;
      const px1 = prev.boundingBox.originX ?? 0;
      const py1 = prev.boundingBox.originY ?? 0;
      const px2 = px1 + (prev.boundingBox.width ?? 0);
      const py2 = py1 + (prev.boundingBox.height ?? 0);
      return cx >= px1 && cx <= px2 && cy >= py1 && cy <= py2;
    });

    if (!overlapsExisting) {
      kept.push(det);
    }
  }
  return kept;
}

interface MediaPipeVisionHandles {
  faceDetector: {
    detectForVideo: (
      video: HTMLVideoElement,
      timestampMs: number
    ) => { detections?: FaceDetectionItem[] };
    close?: () => void;
  };
  objectDetector: {
    detectForVideo: (
      video: HTMLVideoElement,
      timestampMs: number
    ) => {
      detections?: Array<{
        categories?: Array<{ categoryName?: string; displayName?: string; score?: number }>;
      }>;
    };
    close?: () => void;
  };
}

export interface MediaPipeDetectorOptions {
  wasmBasePath?: string;
  faceModelPath?: string;
  objectModelPath?: string;
  minPhoneScore?: number;
}

/**
 * Local MediaPipe Tasks Vision WASM + TFLite detector.
 * Evaluates BlazeFace face presence and EfficientDet-Lite0 'cell phone' visibility on-device.
 */
export class MediaPipeOnDeviceDetector implements OnDevicePresenceDetector {
  private readonly wasmBasePath: string;
  private readonly faceModelPath: string;
  private readonly objectModelPath: string;
  private readonly minPhoneScore: number;

  private handles: MediaPipeVisionHandles | null = null;
  private initPromise: Promise<MediaPipeVisionHandles | null> | null = null;
  private fallbackFaceDetector: InstanceType<BrowserFaceDetectorCtor> | null = null;
  private lastInitError: string | null = null;

  public getLastInitError(): string | null {
    return this.lastInitError;
  }

  constructor(options: MediaPipeDetectorOptions = {}) {
    this.wasmBasePath = options.wasmBasePath ?? '/mediapipe/wasm';
    this.faceModelPath = options.faceModelPath ?? '/mediapipe/models/blaze_face_short_range.tflite';
    this.objectModelPath = options.objectModelPath ?? '/mediapipe/models/efficientdet_lite0.tflite';
    this.minPhoneScore =
      options.minPhoneScore ?? RISK_SCORING_CONSTANTS.PHONE_UNCERTAIN_MIN_CONFIDENCE;

    if (typeof window !== 'undefined' && 'FaceDetector' in window) {
      try {
        const Ctor = (window as unknown as { FaceDetector: BrowserFaceDetectorCtor }).FaceDetector;
        this.fallbackFaceDetector = new Ctor({ fastMode: true, maxDetectedFaces: 3 });
      } catch {
        this.fallbackFaceDetector = null;
      }
    }
  }

  private async ensureModelsLoaded(): Promise<MediaPipeVisionHandles | null> {
    if (this.handles) return this.handles;
    if (this.initPromise) return this.initPromise;

    if (typeof window === 'undefined' || typeof WebAssembly === 'undefined') {
      return null;
    }

    this.initPromise = (async () => {
      try {
        const vision = await import('@mediapipe/tasks-vision');
        const fileset = await vision.FilesetResolver.forVisionTasks(this.wasmBasePath);

        const [faceDetector, objectDetector] = await Promise.all([
          vision.FaceDetector.createFromOptions(fileset, {
            baseOptions: {
              modelAssetPath: this.faceModelPath,
              delegate: 'CPU',
            },
            runningMode: 'VIDEO',
            minDetectionConfidence: 0.72,
            minSuppressionThreshold: 0.3,
          }),
          vision.ObjectDetector.createFromOptions(fileset, {
            baseOptions: {
              modelAssetPath: this.objectModelPath,
              delegate: 'CPU',
            },
            runningMode: 'VIDEO',
            scoreThreshold: this.minPhoneScore,
            maxResults: 8,
            categoryAllowlist: ['cell phone'],
          }),
        ]);

        this.handles = { faceDetector, objectDetector };
        this.lastInitError = null;
        return this.handles;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.lastInitError = message;
        console.error('[MediaPipeOnDeviceDetector] Failed to load vision models:', message);
        return null;
      }
    })();

    return this.initPromise;
  }

  public async analyzeVideoElement(
    video: HTMLVideoElement,
    timestampMs = Date.now()
  ): Promise<PresenceObservation> {
    const detectedAtIso = new Date(timestampMs).toISOString();
    if (video.videoWidth <= 0 || video.videoHeight <= 0) {
      return {
        faceCount: null,
        secondaryDeviceDetected: false,
        secondaryDeviceConfidence: 0,
        confidence: 0,
        inconclusive: true,
        uncertaintyReason: 'Video element has zero pixel dimensions during sampling.',
        detectedAtIso,
        detectorEngine: 'UNAVAILABLE_IN_BROWSER',
      };
    }

    const loaded = await this.ensureModelsLoaded();
    if (loaded) {
      try {
        const faceRes = loaded.faceDetector.detectForVideo(video, timestampMs);
        const objRes = loaded.objectDetector.detectForVideo(video, timestampMs);

        const faces = filterRealFaceDetections(faceRes.detections || []);
        const faceConfidence =
          faces.length > 0 ? Number((faces[0]?.categories?.[0]?.score ?? 0.78).toFixed(3)) : 0.72;

        let maxPhoneScore = 0;
        for (const det of objRes.detections || []) {
          for (const cat of det.categories || []) {
            const label = (cat.categoryName || cat.displayName || '').toLowerCase();
            if (label === 'cell phone' && typeof cat.score === 'number') {
              maxPhoneScore = Math.max(maxPhoneScore, cat.score);
            }
          }
        }

        const phoneConf = Number(maxPhoneScore.toFixed(3));
        const phoneConfirmedAboveThreshold =
          phoneConf >= RISK_SCORING_CONSTANTS.PHONE_CONFIDENCE_THRESHOLD;
        const phoneUncertain =
          phoneConf >= RISK_SCORING_CONSTANTS.PHONE_UNCERTAIN_MIN_CONFIDENCE &&
          !phoneConfirmedAboveThreshold;

        const gazeDirection: HeadPoseDirection | undefined =
          faces.length === 1 ? estimateHeadPoseDirection(faces[0]?.keypoints) : undefined;

        return {
          faceCount: faces.length,
          secondaryDeviceDetected: phoneConfirmedAboveThreshold,
          secondaryDeviceConfidence: phoneConf,
          confidence: faces.length > 0 ? faceConfidence : Math.max(faceConfidence, phoneConf),
          inconclusive:
            phoneUncertain ||
            faces.length !== 1 ||
            Boolean(gazeDirection && gazeDirection !== 'CENTER'),
          gazeDirection,
          uncertaintyReason: phoneUncertain
            ? `Borderline mobile phone score (${(phoneConf * 100).toFixed(0)}%); classified as inconclusive pending sustained detections or human review.`
            : phoneConfirmedAboveThreshold
              ? 'On-device EfficientDet COCO cell-phone indicator is limited to camera FOV and subject to handheld object reflections.'
              : faces.length === 0
                ? 'Face presence inference is sensitive to low light and posture.'
                : faces.length > 1
                  ? 'Multiple face contours detected; verify against posters/reflections.'
                  : gazeDirection && gazeDirection !== 'CENTER'
                    ? `Head turned ${gazeDirection} (coarse keypoint estimate; not medical eye-tracking).`
                    : undefined,
          detectedAtIso,
          detectorEngine: 'MEDIAPIPE_VISION_WASM',
        };
      } catch {
        // Fall through cleanly to browser fallback if runtime frame read throws
      }
    }

    if (this.fallbackFaceDetector) {
      try {
        const faces = await this.fallbackFaceDetector.detect(video);
        return {
          faceCount: faces.length,
          secondaryDeviceDetected: false,
          secondaryDeviceConfidence: 0,
          confidence: faces.length === 1 ? 0.82 : 0.68,
          inconclusive: faces.length !== 1,
          uncertaintyReason:
            'MediaPipe object detector unavailable in this browser runtime; phone detection skipped cleanly.',
          detectedAtIso,
          detectorEngine: 'BROWSER_FACE_DETECTOR',
        };
      } catch {
        // Ignore transient fallback exception
      }
    }

    return {
      faceCount: null,
      secondaryDeviceDetected: false,
      secondaryDeviceConfidence: 0,
      confidence: 0,
      inconclusive: true,
      uncertaintyReason: this.lastInitError
        ? `Vision model failed to load: ${this.lastInitError}`
        : 'Local WASM/WebGL vision runtime unavailable; technical camera health remains active without fabricated biometric or phone alerts.',
      detectedAtIso,
      detectorEngine: 'UNAVAILABLE_IN_BROWSER',
    };
  }

  public dispose(): void {
    this.handles?.faceDetector.close?.();
    this.handles?.objectDetector.close?.();
    this.handles = null;
    this.initPromise = null;
  }
}
