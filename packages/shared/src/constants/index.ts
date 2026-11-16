/**
 * Architectural and Mathematical Constants
 * Aligned with Phase 2 Specification Baseline
 */

export const API_CONSTANTS = {
  API_PREFIX: '/api/v1',
  DEFAULT_PAGE_SIZE: 20,
  MAX_PAGE_SIZE: 100,
  CHUNK_DURATION_SECONDS: 10,
  DEFAULT_TOKEN_EXPIRY_SECONDS: 900, // 15 minutes
  EPHEMERAL_PLAYBACK_TOKEN_TTL_SECONDS: 60,
  REFRESH_TOKEN_COOKIE_NAME: '__Host-refresh_token',
} as const;

export const RISK_SCORING_CONSTANTS = {
  // Category Maximum Score Caps
  CAP_TAB_WINDOW: 35.0,
  CAP_CLIPBOARD: 20.0,
  CAP_TIMING: 30.0,
  CAP_AUDITORY: 15.0,

  // Common Risk Index Bounds
  COMMON_RISK_INDEX_MAX: 70.0,
  FACE_PRESENCE_MAX: 30.0,

  // Risk Classification Thresholds (Inclusive/Exclusive boundaries)
  // LOW: [0, 21), MEDIUM: [21, 49), HIGH: [49, 70]
  THRESHOLD_LOW_UPPER: 21.0,
  THRESHOLD_MEDIUM_UPPER: 49.0,
} as const;

export const MEDIA_CONSTANTS = {
  STAGING_EXTENSION: '.part',
  CHUNK_EXTENSION: '.chk',
  HASH_ALGORITHM: 'sha256',
  RETRY_LIMIT: 5,
} as const;
