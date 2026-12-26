# SafeExam — Administrator Handover Guide

## 1. Security Model & Provisioning Principles

- SafeExam contains **no hardcoded administrator accounts**, **no public admin registration**, and **no development backdoors**.
- Public `/register` creates `STUDENT` accounts exclusively via `assign_student_role()`.
- Elevated roles (`INSTRUCTOR`, `ADMINISTRATOR`, `INTEGRITY_OFFICER`) can only be granted via `assign_privileged_role()` executed by the schema-owner role (`safe_exam_dev`) during initial provisioning or by an authenticated `ADMINISTRATOR` through `/admin/users/:userId`.

---

## 2. Provisioning the First Administrator

Execute on the production host using `provision-admin.js` (never reuse local dev credentials):

```bash
docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production run --rm \
  -e ADMIN_EMAIL="admin@your-institution.edu" \
  -e ADMIN_PASSWORD="REPLACE_WITH_STRONG_UNIQUE_PASSPHRASE" \
  -e ADMIN_FIRST_NAME="System" \
  -e ADMIN_LAST_NAME="Administrator" \
  backend node apps/backend/dist/scripts/provision-admin.js
```

Expected output:

```text
Administrator account provisioned successfully for admin@your-institution.edu (id: <uuid>).
ACTION REQUIRED: Sign in immediately and enroll TOTP MFA at /mfa/enroll.
```

---

## 3. Mandatory Post-Provisioning Security Steps

1. **Immediate MFA Enrollment:** Sign in to the new administrator account, navigate to `/mfa/enroll`, bind a TOTP authenticator app, and store the generated recovery codes in the institution's password vault.
2. **Secondary Backup Administrator:** Provision or promote a second named institutional administrator via `/admin/users` so no single person is a single point of failure (SafeExam blocks suspending or demoting the last active administrator).
3. **Provision Instructors:** Instructors register normal accounts or are created by IT, then promoted to `INSTRUCTOR` via `/admin/users/:userId` with an audited justification. Instructors should also enroll TOTP MFA at `/mfa/enroll`.

---

## 4. Emergency Administrator Recovery Procedure

If all administrator accounts are locked out or lose MFA devices:
1. Connect to the production host with infrastructure root/sudo privileges.
2. Run `provision-admin.js` with a new emergency passphrase (which resets the target admin password, increments `token_version`, ensures `is_active = TRUE`, and records `INITIAL_ADMIN_PROVISIONED` in `audit_logs`).
3. If MFA recovery is required for a specific locked-out administrator, run a controlled SQL reset via `safe_exam_dev` (`UPDATE users SET mfa_enabled = FALSE, mfa_secret_encrypted = NULL WHERE email = '...';`), sign in immediately, and re-enroll MFA at `/mfa/enroll`.

---

## 5. Role Separation Verification

Verified by automated integration tests (`apps/backend/tests/admin-and-audit.test.ts` and `role-assignment-security.test.ts`):
- `STUDENT` and `INSTRUCTOR` tokens receive `403 FORBIDDEN` on all `/api/v1/admin/*` routes.
- `ADMINISTRATOR` accounts cannot suspend or demote themselves (`400 CANNOT_SUSPEND_SELF` / `CANNOT_DEMOTE_SELF`).
