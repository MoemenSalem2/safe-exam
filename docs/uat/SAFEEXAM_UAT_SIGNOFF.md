# SafeExam — Controlled University UAT Sign-Off Sheet

**UAT Cycle ID:** `UAT-CYCLE-____`  
**Environment:** Isolated Staging HTTPS (`________________________________`)  
**Release Scope:** Controlled Non-Camera Pilot Only (`ALLOW_PRIVACY_GATE_ACTIVATION=false`, `privacy_gate_approved=false`)

---

## 1. Pre-Sign-Off Verification Gate

Before any signature is applied below, the QA Lead and Release Manager confirm:

- [ ] All 35 scenarios in [SAFEEXAM_UAT_TEST_CASES.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_TEST_CASES.md) are executed and recorded in [SAFEEXAM_UAT_RESULTS_TEMPLATE.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_RESULTS_TEMPLATE.md).
- [ ] **0 open CRITICAL defects** and **0 open HIGH defects** remain.
- [ ] Every resolved defect has documented re-test pass evidence.
- [ ] Staging database is strictly separate from development (`safe_exam_db` on dev host) and production, and encrypted pre-UAT baseline backup exists.
- [ ] `ALLOW_PRIVACY_GATE_ACTIVATION=false` and `privacy_gate_approved=false` (`DISABLED_PENDING_DPO_APPROVAL`) remained locked throughout UAT with zero browser camera/microphone requests.
- [ ] Zero real student personal data was used in staging UAT accounts or exam records.

---

## 2. Final Institutional Recommendation

Select one outcome based on completed UAT evidence:

- `[ ]` **APPROVED FOR CONTROLLED NON-CAMERA UNIVERSITY PILOT** — Authorized strictly for supervised non-camera academic exams on university-hosted infrastructure under `privacy_gate_approved = false`. Live camera proctoring remains locked and prohibited pending separate DPO/Legal Article 6/35 and Academic Senate authorization.
- `[ ]` **CONDITIONALLY APPROVED** — Permitted only after documented minor conditions below are verified (non-blocker items listed explicitly).
- `[ ]` **NOT APPROVED (NO-GO)** — Critical/High blockers unresolved; do not proceed to institutional pilot until remediated and re-tested.

**Conditions / Notes (if applicable):**

```text
________________________________________________________________________________
________________________________________________________________________________
```

---

## 3. Formal Approvals

| Role | Printed Name | Organization / Unit | Decision (`APPROVE` / `REJECT`) | Signature | Date |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **QA Lead** | | Software Quality / Testing | | | |
| **Technical Release Manager** | | Engineering / Release Ops | | | |
| **University IT Lead** | | Infrastructure / InfoSec | | | |
| **Lead Participating Instructor** | | Academic Faculty | | | |
| **Data Protection Officer (DPO) / Legal Observer** *(Boundary Confirm)* | | Compliance / Legal | | | |
| **Exam Committee / Institutional Sponsor** | | Academic Governance | | | |

> **Governance Reminder:** Approval on this sheet authorizes **only non-camera controlled pilot operation**. Activation of webcam/microphone monitoring (`ALLOW_PRIVACY_GATE_ACTIVATION=true` and `privacy_gate_approved=true`) requires a separate formal GDPR Article 6/35 DPO sign-off, Academic Senate policy ratification, and physical-hardware UAT cycle.
