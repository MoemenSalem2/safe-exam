import { describe, it, expect } from 'vitest';
import {
  ConsecutivePresenceTracker,
  estimateHeadPoseDirection,
  filterRealFaceDetections,
} from '../src/features/proctoring/presenceAnalyzer.js';

describe('Face detection deduplication & false-positive filtering', () => {
  it('merges overlapping duplicate boxes on the same person into 1 face', () => {
    const kept = filterRealFaceDetections([
      {
        categories: [{ score: 0.94 }],
        boundingBox: { originX: 100, originY: 100, width: 160, height: 180 },
      },
      {
        categories: [{ score: 0.78 }],
        boundingBox: { originX: 112, originY: 108, width: 148, height: 165 },
      },
    ]);
    expect(kept).toHaveLength(1);
    expect(kept[0].categories?.[0]?.score).toBe(0.94);
  });

  it('ignores tiny background posters/reflections while keeping 2 real nearby faces', () => {
    const withPoster = filterRealFaceDetections([
      {
        categories: [{ score: 0.93 }],
        boundingBox: { originX: 100, originY: 100, width: 180, height: 200 },
      },
      {
        categories: [{ score: 0.75 }],
        boundingBox: { originX: 460, originY: 60, width: 50, height: 55 },
      },
    ]);
    expect(withPoster).toHaveLength(1);

    const twoPeople = filterRealFaceDetections([
      {
        categories: [{ score: 0.92 }],
        boundingBox: { originX: 60, originY: 100, width: 160, height: 180 },
      },
      {
        categories: [{ score: 0.89 }],
        boundingBox: { originX: 340, originY: 105, width: 155, height: 175 },
      },
    ]);
    expect(twoPeople).toHaveLength(2);
  });

  it('requires 3 consecutive multi-face frames before emitting MULTIPLE_FACES', () => {
    const tracker = new ConsecutivePresenceTracker();
    const obs = {
      faceCount: 2,
      secondaryDeviceDetected: false,
      secondaryDeviceConfidence: 0,
      confidence: 0.9,
      inconclusive: true,
      detectedAtIso: new Date().toISOString(),
      detectorEngine: 'MEDIAPIPE_VISION_WASM' as const,
    };
    expect(tracker.record(obs).emitMultipleFaces).toBe(false);
    expect(tracker.record(obs).emitMultipleFaces).toBe(false);
    expect(tracker.record(obs).emitMultipleFaces).toBe(true);
  });

  it('estimates head turn direction (CENTER/LEFT/RIGHT/DOWN/UP) and emits LOOKING_AWAY after 3 frames', () => {
    expect(
      estimateHeadPoseDirection([
        { x: 0.4, y: 0.4 }, // rightEye
        { x: 0.6, y: 0.4 }, // leftEye
        { x: 0.5, y: 0.5 }, // nose
        { x: 0.5, y: 0.65 }, // mouth
      ])
    ).toBe('CENTER');

    expect(
      estimateHeadPoseDirection([
        { x: 0.4, y: 0.4 },
        { x: 0.6, y: 0.4 },
        { x: 0.42, y: 0.5 }, // nose shifted right-side of raw frame
        { x: 0.5, y: 0.65 },
      ])
    ).toBe('RIGHT');

    expect(
      estimateHeadPoseDirection([
        { x: 0.4, y: 0.4 },
        { x: 0.6, y: 0.4 },
        { x: 0.58, y: 0.5 },
        { x: 0.5, y: 0.65 },
      ])
    ).toBe('LEFT');

    expect(
      estimateHeadPoseDirection([
        { x: 0.4, y: 0.4 },
        { x: 0.6, y: 0.4 },
        { x: 0.5, y: 0.62 }, // looking down toward desk/phone
        { x: 0.5, y: 0.65 },
      ])
    ).toBe('DOWN');

    const tracker = new ConsecutivePresenceTracker();
    const lookingLeftObs = {
      faceCount: 1,
      gazeDirection: 'LEFT' as const,
      secondaryDeviceDetected: false,
      secondaryDeviceConfidence: 0,
      confidence: 0.9,
      inconclusive: true,
      detectedAtIso: new Date().toISOString(),
      detectorEngine: 'MEDIAPIPE_VISION_WASM' as const,
    };
    expect(tracker.record(lookingLeftObs).emitLookingAway).toBe(false);
    expect(tracker.record(lookingLeftObs).emitLookingAway).toBe(false);
    const third = tracker.record(lookingLeftObs);
    expect(third.emitLookingAway).toBe(true);
    expect(third.gazeDirection).toBe('LEFT');
  });
});
