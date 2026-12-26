# External Security Review & Compliance Readiness Checklist

Separates controls already verified by automated CI/tests from reviews that require an independent auditor, penetration tester, or institutional DPO.

## Verified by Automated Repository Tests & Static Checks

- Argon2id password hashing and TOTP MFA encryption (AES-256-GCM envelope with account/purpose-bound AAD, monotonic replay protection).
- Single-flight token refresh with family reuse detection, strict `Origin`/`Referer` CSRF guard, `Cache-Control: no-store` on auth responses.
- Append-only audit log immutability triggers (`008`) and least-privilege `safe_exam_app` DB role separation.
- Fail-closed privacy gate (`privacy_gate_approved=false`, `ALLOW_PRIVACY_GATE_ACTIVATION=false`, DPO/DPIA reference format checks).
- Request-log query token redaction, CSV formula-injection escaping, strict Zod request validation, UUID path checks, non-root backend & frontend containers.
- Zero known production vulnerabilities reported by `npm audit --omit=dev`.

## Requires Independent External Security Auditor / Pentest (OWASP ASVS)

- [ ] **Authentication & Session Penetration Test:** brute-force/credential-stuffing resistance across distributed IPs, MFA bypass attempts, password-reset token entropy/single-use/expiration, and SSO/OIDC state/nonce/PKCE/domain-allowlist validation.
- [ ] **Authorization / IDOR Review:** horizontal and vertical privilege escalation across exams, attempts, manual grading, published results, technical incident resolution, and recording playback/download endpoints.
- [ ] **Media & File Handling Audit:** chunk upload abuse/DoS, Range streaming exhaustion, path traversal checks, retention purge legal-hold race testing under load, and disk encryption at rest verification.
- [ ] **WebSocket Security Review:** authentication handshake enforcement, origin checks, message rate limits, role isolation (students never receive proctor broadcasts), and cross-exam room isolation.
- [ ] **Network & TLS Validation:** external TLS scan (SSL Labs / `testssl.sh`), HSTS preload eligibility, DNS/CAA records, firewall rules confirming ports `5432`/`6379`/`9090`/`3001` are unreachable publicly.
- [ ] **Dependency & Container Supply Chain:** SBOM generation, container image CVE scan (Trivy/Grype), and host OS patch cadence verification.

## Requires Institutional Legal / DPO Sign-Off (GDPR / Regulatory)

- [ ] Formal determination of GDPR Article 6(1) lawful basis (and equivalent local regulations).
- [ ] Signed Article 35 Data Protection Impact Assessment (DPIA) covering webcam, microphone, and on-device vision inference.
- [ ] Ratified retention window (`min_retention_days <= system_retention_days <= max_retention_days`) and legal hold procedures aligned with appeal statutes.
- [ ] Third-party household privacy notice, accessibility exemption (`recording_exempt`) policy, and non-penalizing exam alternative approval.
- [ ] Data Subject Access Request (DSAR), erasure, and breach notification (72-hour) runbooks rehearsed with university stakeholders.
- [ ] Off-site encrypted backup restoration drill completed on an isolated host (verifying RPO/RTO targets and alerting).
