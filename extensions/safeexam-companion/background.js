/**
 * Minimal opt-in SafeExam Manifest V3 Companion Prototype.
 * - Uses strictly 'tabs' active window count metadata (zero URL inspection outside SafeExam origins,
 *   zero reading of personal history/cookies, zero 'management' enumeration of unrelated extensions).
 * - NOT tamper-proof compliance proof: companion output must be treated strictly as advisory telemetry.
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== 'SAFEEXAM_PING_BOUNDARY') {
    return false;
  }

  chrome.tabs.query({ currentWindow: true }, tabs => {
    const safeExamTabOpen = tabs.some(
      t =>
        typeof t.url === 'string' &&
        (t.url.startsWith('http://localhost:5173') || t.url.startsWith('https://localhost'))
    );
    sendResponse({
      companion_present: true,
      extension_version: chrome.runtime.getManifest().version,
      current_window_tab_count: tabs.length,
      safeexam_origin_active: safeExamTabOpen,
      advisory_only: true,
      note: 'Client-side browser extension attestation is advisory only and cannot guarantee OS-level isolation.',
    });
  });

  return true;
});
