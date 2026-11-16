/**
 * Platform Roles aligned with RBAC specifications
 */
export enum Role {
  STUDENT = 'STUDENT',
  INSTRUCTOR = 'INSTRUCTOR',
  ADMINISTRATOR = 'ADMINISTRATOR',
  INTEGRITY_OFFICER = 'INTEGRITY_OFFICER',
}

/**
 * Lifecycle states of an Examination Attempt
 */
export enum ExamAttemptStatus {
  NOT_STARTED = 'NOT_STARTED',
  IN_PROGRESS = 'IN_PROGRESS',
  SUBMITTED = 'SUBMITTED',
  AUTO_SUBMITTED = 'AUTO_SUBMITTED',
  ABANDONED = 'ABANDONED',
}

/**
 * Lifecycle states of Examination Media Recording Ingestion
 */
export enum RecordingStatus {
  INITIATED = 'INITIATED',
  UPLOADING = 'UPLOADING',
  FINALIZING = 'FINALIZING',
  FINALIZING_RETRY = 'FINALIZING_RETRY',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
  EXPIRED = 'EXPIRED',
  ABANDONED = 'ABANDONED',
  DELETED = 'DELETED',
}

/**
 * Passive Technical Media Validation Tiers
 */
export enum MediaValidationStatus {
  PENDING_VALIDATION = 'PENDING_VALIDATION',
  AVAILABLE = 'AVAILABLE',
  AVAILABLE_WITH_WARNING = 'AVAILABLE_WITH_WARNING',
  QUARANTINED_TECHNICAL_VALIDATION = 'QUARANTINED_TECHNICAL_VALIDATION',
  UNAVAILABLE_CORRUPTED = 'UNAVAILABLE_CORRUPTED',
}

/**
 * Telemetry Completeness Classifications (Phase 2.2.2 Baseline)
 */
export enum TelemetryCompleteness {
  COMPLETE = 'COMPLETE',
  PARTIAL = 'PARTIAL',
  UNAVAILABLE = 'UNAVAILABLE',
}

/**
 * Behavioral Risk Assessment Bands
 */
export enum RiskBand {
  LOW = 'LOW',
  MEDIUM = 'MEDIUM',
  HIGH = 'HIGH',
}

/**
 * Camera Observation Dimension Classification
 */
export enum CameraStatus {
  NORMAL = 'NORMAL',
  SUSPICIOUS = 'SUSPICIOUS',
  EXEMPT = 'EXEMPT',
}
