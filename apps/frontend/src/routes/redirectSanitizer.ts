/**
 * Ensures client-side post-login / route-guard redirects remain strictly internal
 * single-slash paths, preventing open-redirect via external URLs, protocol-relative
 * paths (//evil.com), or backslash normalization tricks (/\evil.com, \\evil.com).
 */
export function sanitizeInternalRedirectPath(target?: string | null, fallback = '/app'): string {
  if (!target || typeof target !== 'string') {
    return fallback;
  }

  const trimmed = target.trim();
  if (!trimmed.startsWith('/')) {
    return fallback;
  }

  if (trimmed.startsWith('//') || trimmed.includes('\\')) {
    return fallback;
  }

  // Reject scheme-like patterns even if prefixed or encoded
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)) {
    return fallback;
  }

  return trimmed;
}
