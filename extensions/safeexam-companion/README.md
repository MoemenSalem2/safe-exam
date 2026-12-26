# SafeExam Companion Chrome Extension Prototype (Manifest V3)

This minimal prototype demonstrates the **Option A** opt-in companion boundary design evaluated in `docs/phase-6/PHASE_6_1_PROCTORING_ACCEPTANCE.md`.

## Permission Boundaries

- **`tabs` (minimal scope) + strict `host_permissions`:** Checks active SafeExam window tab counts locally without inspecting external URLs (`*://*/` omitted), browsing history, bookmarks, or personal cookies.
- **No covert `management` harvesting:** Does not request `management` permission or upload lists of unrelated personal extensions. Any expansion to allowlist checking would require explicit institutional DPIA ratification and clear student disclosure.
- **Non-authoritative signal:** Browser extensions on unmanaged BYOD hardware can be bypassed via secondary profiles, OS virtual machines, or network proxies. Companion signals are strictly advisory and never treated as tamper-proof proof of compliance.

For high-stakes examinations, **Option B (Institution-Managed Chrome / Chrome Enterprise policies on managed lab/device hardware)** remains the recommended primary control.
