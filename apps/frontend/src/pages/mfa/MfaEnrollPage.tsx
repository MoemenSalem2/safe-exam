import React, { useState, useEffect, useCallback, useRef } from 'react';
import QRCode from 'qrcode';
import { Card } from '../../components/common/Card.js';
import { Alert } from '../../components/common/Alert.js';
import { Button } from '../../components/common/Button.js';
import { Badge } from '../../components/common/Badge.js';
import { Input } from '../../components/common/Input.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';
import { Modal } from '../../components/common/Modal.js';
import { api, ApiClientError } from '../../services/api.js';
import { MfaStatusResponse } from '@safe-exam/shared';

type EnrollmentStep = 'status' | 'initiate' | 'scan_and_verify' | 'recovery_codes' | 'completed';

export const MfaEnrollPage: React.FC = () => {
  const [step, setStep] = useState<EnrollmentStep>('status');
  const [status, setStatus] = useState<MfaStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Enrollment State
  const [password, setPassword] = useState('');
  const [qrCodeDataUrl, setQrCodeDataUrl] = useState('');
  const [manualKey, setManualKey] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [acknowledged, setAcknowledged] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedCodes, setCopiedCodes] = useState(false);
  const copyKeyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyCodesTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyKeyTimerRef.current) clearTimeout(copyKeyTimerRef.current);
      if (copyCodesTimerRef.current) clearTimeout(copyCodesTimerRef.current);
    };
  }, []);

  // Disable / Regenerate / Replace State
  const [activeDialog, setActiveDialog] = useState<'none' | 'disable' | 'regenerate' | 'replace'>(
    'none'
  );
  const [dialogPassword, setDialogPassword] = useState('');
  const [dialogTotp, setDialogTotp] = useState('');
  const [replaceMethod, setReplaceMethod] = useState<'totp' | 'recovery'>('totp');
  const [dialogRecoveryCode, setDialogRecoveryCode] = useState('');
  const [dialogError, setDialogError] = useState<string | null>(null);

  const fetchStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getMfaStatus();
      setStatus(res);
      setStep('status');
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        setError(err.message || 'Unable to check MFA status.');
      } else {
        setError('Connection error while fetching MFA configuration.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  // Extract secret key from otpauth URI
  const extractSecret = (uri: string): string => {
    try {
      const url = new URL(uri);
      return url.searchParams.get('secret') || '';
    } catch {
      return '';
    }
  };

  const handleInitiateEnrollment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) {
      setError('Password is required to initiate MFA enrollment');
      return;
    }

    setActionLoading(true);
    setError(null);

    try {
      const res = await api.enrollMfa({ password });
      const secret = extractSecret(res.provisioning_uri);
      setManualKey(secret);

      // Generate QR Code locally in browser
      try {
        const localQr = await QRCode.toDataURL(res.provisioning_uri, {
          errorCorrectionLevel: 'M',
          margin: 2,
          width: 200,
        });
        setQrCodeDataUrl(localQr);
      } catch {
        // Fallback to server-provided data url if browser canvas failed
        setQrCodeDataUrl(res.qr_data_url);
      }

      setPassword('');
      setStep('scan_and_verify');
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        setError(err.message || 'Failed to start MFA setup. Please check your password.');
      } else {
        setError('Network error during MFA setup initiation.');
      }
    } finally {
      setActionLoading(false);
    }
  };

  const handleConfirmTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(totpCode)) {
      setError('Verification code must be exactly 6 digits');
      return;
    }

    setActionLoading(true);
    setError(null);

    try {
      const res = await api.confirmMfa({ totp_code: totpCode });
      setRecoveryCodes(res.recovery_codes);
      setStep('recovery_codes');
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        setError(
          err.message || 'Invalid verification code. Please check your app clock and try again.'
        );
      } else {
        setError('Network error during confirmation.');
      }
    } finally {
      setActionLoading(false);
    }
  };

  const handleCopyKey = () => {
    if (!manualKey) return;
    void navigator.clipboard
      ?.writeText(manualKey)
      .then(() => {
        setCopiedKey(true);
        if (copyKeyTimerRef.current) clearTimeout(copyKeyTimerRef.current);
        copyKeyTimerRef.current = setTimeout(() => setCopiedKey(false), 2000);
      })
      .catch(() => {
        setError('Unable to copy automatically. Please select and copy the key manually.');
      });
  };

  const handleCopyAllCodes = () => {
    if (recoveryCodes.length === 0) return;
    const text = [
      '==================================================',
      'SafeExam Platform - Multi-Factor Recovery Codes',
      `Generated: ${new Date().toISOString()}`,
      'IMPORTANT: Each code is single-use only. Store securely.',
      '==================================================',
      '',
      ...recoveryCodes.map((c, i) => `${i + 1}. ${c}`),
    ].join('\n');

    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopiedCodes(true);
        if (copyCodesTimerRef.current) clearTimeout(copyCodesTimerRef.current);
        copyCodesTimerRef.current = setTimeout(() => setCopiedCodes(false), 2000);
      })
      .catch(() => {
        setError('Unable to copy automatically. Use the download button to save your codes.');
      });
  };

  const handleDownloadCodes = () => {
    if (recoveryCodes.length === 0) return;
    const text = [
      '==================================================',
      'SafeExam Platform - Multi-Factor Recovery Codes',
      `Generated: ${new Date().toISOString()}`,
      'IMPORTANT: Each code is single-use only. Store securely.',
      '==================================================',
      '',
      ...recoveryCodes.map((c, i) => `${i + 1}. ${c}`),
    ].join('\n');

    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `safeexam-recovery-codes-${new Date().toISOString().split('T')[0]}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleFinishEnrollment = () => {
    // Clear recovery codes from memory
    setRecoveryCodes([]);
    setManualKey('');
    setQrCodeDataUrl('');
    setTotpCode('');
    setStep('completed');
    fetchStatus();
  };

  const closeActiveDialog = () => {
    setActiveDialog('none');
    setDialogPassword('');
    setDialogTotp('');
    setDialogRecoveryCode('');
    setDialogError(null);
    setReplaceMethod('totp');
  };

  const handleReplaceAuthenticator = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dialogPassword) {
      setDialogError('Current password is required to replace your authenticator');
      return;
    }
    if (replaceMethod === 'totp' && !/^\d{6}$/.test(dialogTotp)) {
      setDialogError('Current 6-digit TOTP code is required');
      return;
    }
    const cleanRecovery = dialogRecoveryCode.replace(/[\s-]/g, '').toUpperCase();
    if (replaceMethod === 'recovery' && cleanRecovery.length !== 16) {
      setDialogError('Enter a valid 16-character recovery code');
      return;
    }

    setActionLoading(true);
    setDialogError(null);

    try {
      const res = await api.replaceMfa(
        replaceMethod === 'totp'
          ? { password: dialogPassword, current_totp_code: dialogTotp }
          : { password: dialogPassword, recovery_code: dialogRecoveryCode.trim() }
      );
      const secret = extractSecret(res.provisioning_uri);
      setManualKey(secret);
      try {
        const localQr = await QRCode.toDataURL(res.provisioning_uri, {
          errorCorrectionLevel: 'M',
          margin: 2,
          width: 200,
        });
        setQrCodeDataUrl(localQr);
      } catch {
        setQrCodeDataUrl(res.qr_data_url);
      }
      setTotpCode('');
      closeActiveDialog();
      setStep('scan_and_verify');
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        setDialogError(err.message || 'Failed to initiate authenticator replacement.');
      } else {
        setDialogError('Connection error while starting authenticator replacement.');
      }
    } finally {
      setActionLoading(false);
    }
  };

  const handleDisableMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dialogPassword || !/^\d{6}$/.test(dialogTotp)) {
      setDialogError('Both current password and valid 6-digit TOTP code are required');
      return;
    }

    setActionLoading(true);
    setDialogError(null);

    try {
      await api.disableMfa({
        password: dialogPassword,
        totp_code: dialogTotp,
      });

      setActiveDialog('none');
      setDialogPassword('');
      setDialogTotp('');
      setSuccessMsg('Multi-Factor Authentication has been successfully disabled on your account.');
      fetchStatus();
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        setDialogError(err.message || 'Failed to disable MFA. Verify credentials.');
      } else {
        setDialogError('Connection error occurred.');
      }
    } finally {
      setActionLoading(false);
    }
  };

  const handleRegenerateCodes = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dialogPassword || !/^\d{6}$/.test(dialogTotp)) {
      setDialogError('Both current password and valid 6-digit TOTP code are required');
      return;
    }

    setActionLoading(true);
    setDialogError(null);

    try {
      const res = await api.regenerateRecoveryCodes({
        password: dialogPassword,
        totp_code: dialogTotp,
      });

      setActiveDialog('none');
      setDialogPassword('');
      setDialogTotp('');
      setRecoveryCodes(res.recovery_codes);
      setStep('recovery_codes');
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        setDialogError(err.message || 'Failed to regenerate recovery codes. Verify credentials.');
      } else {
        setDialogError('Connection error occurred.');
      }
    } finally {
      setActionLoading(false);
    }
  };

  if (loading) {
    return (
      <div style={{ maxWidth: '640px', margin: '2rem auto', textAlign: 'center' }}>
        <LoadingSpinner label="Checking authentication security status..." />
      </div>
    );
  }

  return (
    <div style={{ maxWidth: '640px', margin: '0 auto' }}>
      <div style={{ marginBottom: '1.5rem' }}>
        <h1 style={{ fontSize: '1.75rem', fontWeight: 700 }}>Multi-Factor Authentication</h1>
        <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.95rem' }}>
          Protect your SafeExam examination identity with RFC 6238 time-based one-time passwords
        </p>
      </div>

      {successMsg && (
        <Alert variant="success" title="Success">
          {successMsg}
        </Alert>
      )}

      {error && (
        <Alert variant="danger" title="MFA Configuration Error">
          {error}
        </Alert>
      )}

      {/* VIEW: Active Status */}
      {step === 'status' && status?.mfa_enabled && (
        <Card title="Authenticator Status" subtitle="RFC 6238 TOTP Standard">
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontWeight: 500 }}>Protection State:</span>
              <Badge variant="success">Active & Enforced</Badge>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontWeight: 500 }}>Unused Recovery Codes:</span>
              <Badge variant="primary">{status.unused_recovery_codes_count} remaining</Badge>
            </div>

            <Alert variant="info" title="Hardware / App Protected">
              Your account requires a 6-digit TOTP authenticator code each time you sign in from a
              new browser session or device.
            </Alert>

            <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.5rem', flexWrap: 'wrap' }}>
              <Button
                type="button"
                variant="primary"
                style={{ flex: '1 1 200px' }}
                onClick={() => {
                  setActiveDialog('replace');
                  setReplaceMethod('totp');
                  setDialogError(null);
                }}
              >
                Replace Authenticator
              </Button>

              <Button
                type="button"
                variant="outline"
                style={{ flex: '1 1 200px' }}
                onClick={() => {
                  setActiveDialog('regenerate');
                  setDialogError(null);
                }}
              >
                Regenerate Recovery Codes
              </Button>

              <Button
                type="button"
                variant="danger"
                style={{ flex: '1 1 200px' }}
                onClick={() => {
                  setActiveDialog('disable');
                  setDialogError(null);
                }}
              >
                Disable Two-Factor Authentication
              </Button>
            </div>
          </div>
        </Card>
      )}

      {/* VIEW: Disabled Status — Offer Enrollment */}
      {step === 'status' && !status?.mfa_enabled && (
        <Card title="Enroll Authenticator App" subtitle="Recommended Security Standard">
          <p style={{ fontSize: '0.95rem', color: 'var(--color-text-secondary)' }}>
            Two-factor authentication adds an essential layer of integrity to your examination
            profile by requiring your mobile or hardware authenticator code in addition to your
            password.
          </p>

          <form onSubmit={handleInitiateEnrollment} style={{ marginTop: '1.5rem' }}>
            <Input
              label="Confirm Your Current Password"
              type="password"
              placeholder="Enter current password to begin setup"
              value={password}
              onChange={e => setPassword(e.target.value)}
              helperText="Step-up authentication is required to generate new cryptographic secrets"
              disabled={actionLoading}
              required
            />

            <Button
              type="submit"
              variant="primary"
              style={{ width: '100%', marginTop: '1rem' }}
              disabled={actionLoading || !password}
              isLoading={actionLoading}
            >
              Begin Authenticator Setup
            </Button>
          </form>
        </Card>
      )}

      {/* VIEW: QR Code and Verify Step */}
      {step === 'scan_and_verify' && (
        <Card title="Step 2: Pair Authenticator" subtitle="Scan QR code or enter manual key">
          <p style={{ fontSize: '0.9rem', color: 'var(--color-text-secondary)' }}>
            Scan the code below using Google Authenticator, 1Password, Bitwarden, or any RFC 6238
            compatible app.
          </p>

          {/* Local QR Code Display */}
          <div className="qr-container">
            {qrCodeDataUrl ? (
              <img
                src={qrCodeDataUrl}
                alt="Authenticator TOTP Provisioning QR Code"
                className="qr-image"
              />
            ) : (
              <LoadingSpinner label="Generating local QR code..." />
            )}
          </div>

          {manualKey && (
            <div style={{ marginBottom: '1.5rem' }}>
              <span className="form-label">Can&apos;t scan? Enter this key manually:</span>
              <div className="secret-key-box">
                <span className="secret-key-text">{manualKey}</span>
                <button type="button" className="btn btn-secondary btn-sm" onClick={handleCopyKey}>
                  {copiedKey ? 'Copied!' : 'Copy Key'}
                </button>
              </div>
              <span className="form-helper" style={{ color: 'var(--color-danger)' }}>
                Warning: Treat this key like a password. Never share it with anyone.
              </span>
            </div>
          )}

          <form onSubmit={handleConfirmTotp}>
            <Input
              label="Enter 6-Digit Code from Authenticator"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={6}
              placeholder="123456"
              className="totp-input"
              value={totpCode}
              onChange={e => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              helperText="Enter code immediately after pairing to verify clock synchronization"
              disabled={actionLoading}
              autoFocus
              required
            />

            <div style={{ display: 'flex', gap: '1rem', marginTop: '1.25rem' }}>
              <Button
                type="button"
                variant="secondary"
                style={{ flex: 1 }}
                onClick={() => setStep('status')}
                disabled={actionLoading}
              >
                Cancel
              </Button>

              <Button
                type="submit"
                variant="primary"
                style={{ flex: 2 }}
                disabled={actionLoading || totpCode.length !== 6}
                isLoading={actionLoading}
              >
                Confirm &amp; Activate MFA
              </Button>
            </div>
          </form>
        </Card>
      )}

      {/* VIEW: One-Time Recovery Codes Disclosure */}
      {step === 'recovery_codes' && (
        <Card title="Emergency Backup Recovery Codes" subtitle="One-Time Secure Disclosure">
          <Alert variant="warning" title="Critical: Save These Codes Now">
            These 8 recovery codes are displayed <strong>ONLY ONCE</strong>. If you lose access to
            your authenticator device, each code can be used exactly once to log in. SafeExam cannot
            recover or re-display these codes.
          </Alert>

          <div className="recovery-codes-grid">
            {recoveryCodes.map((code, index) => (
              <div key={index} className="recovery-code-pill">
                {code}
              </div>
            ))}
          </div>

          <div
            style={{ display: 'flex', gap: '0.75rem', marginBottom: '1.5rem', flexWrap: 'wrap' }}
          >
            <Button
              type="button"
              variant="secondary"
              style={{ flex: 1 }}
              onClick={handleCopyAllCodes}
            >
              {copiedCodes ? 'Codes Copied!' : 'Copy All Codes'}
            </Button>
            <Button
              type="button"
              variant="outline"
              style={{ flex: 1 }}
              onClick={handleDownloadCodes}
            >
              Download Backup File (.txt)
            </Button>
          </div>

          <div
            style={{
              margin: '1.25rem 0',
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.75rem',
            }}
          >
            <input
              type="checkbox"
              id="confirm-saved"
              checked={acknowledged}
              onChange={e => setAcknowledged(e.target.checked)}
              style={{ marginTop: '0.25rem', width: '18px', height: '18px', cursor: 'pointer' }}
            />
            <label htmlFor="confirm-saved" style={{ fontSize: '0.9rem', cursor: 'pointer' }}>
              <strong>I confirm that I have saved these 8 recovery codes</strong> in a secure
              password manager or physical location, and I understand they will not be shown again.
            </label>
          </div>

          <Button
            type="button"
            variant="primary"
            style={{ width: '100%', marginTop: '0.5rem' }}
            disabled={!acknowledged}
            onClick={handleFinishEnrollment}
          >
            I Have Saved My Codes (Finish Setup)
          </Button>
        </Card>
      )}

      {/* VIEW: Setup Completed confirmation */}
      {step === 'completed' && (
        <Card title="Two-Factor Setup Complete" subtitle="Protection Enforced">
          <Alert variant="success" title="MFA Enforced">
            Your SafeExam account is now protected with Two-Factor Authentication. You will be
            prompted for a 6-digit code on future logins.
          </Alert>

          <Button
            type="button"
            variant="primary"
            style={{ width: '100%', marginTop: '1.5rem' }}
            onClick={() => setStep('status')}
          >
            Return to Security Settings
          </Button>
        </Card>
      )}

      <Modal
        isOpen={activeDialog === 'replace'}
        onClose={() => {
          if (!actionLoading) closeActiveDialog();
        }}
        title="Replace Authenticator Device"
        description="Verify your current identity to generate a new authenticator secret and QR code."
        closeOnBackdrop={!actionLoading}
      >
        {dialogError && (
          <Alert variant="danger" title="Replacement Error">
            {dialogError}
          </Alert>
        )}

        <div
          style={{ display: 'flex', gap: 'var(--space-2)', marginBottom: 'var(--space-4)' }}
          role="tablist"
          aria-label="Verification method"
        >
          <button
            type="button"
            role="tab"
            aria-selected={replaceMethod === 'totp'}
            className={`tab-btn ${replaceMethod === 'totp' ? 'active' : ''}`}
            style={{ flex: 1 }}
            onClick={() => {
              setReplaceMethod('totp');
              setDialogError(null);
            }}
          >
            Current TOTP Code
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={replaceMethod === 'recovery'}
            className={`tab-btn ${replaceMethod === 'recovery' ? 'active' : ''}`}
            style={{ flex: 1 }}
            onClick={() => {
              setReplaceMethod('recovery');
              setDialogError(null);
            }}
          >
            Recovery Code
          </button>
        </div>

        <form onSubmit={handleReplaceAuthenticator}>
          <Input
            label="Current Password"
            type="password"
            placeholder="Enter current password"
            autoComplete="current-password"
            value={dialogPassword}
            onChange={e => setDialogPassword(e.target.value)}
            disabled={actionLoading}
            required
          />

          {replaceMethod === 'totp' ? (
            <Input
              label="Current Authenticator Code"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={6}
              placeholder="123456"
              className="totp-input"
              value={dialogTotp}
              onChange={e => setDialogTotp(e.target.value.replace(/\D/g, '').slice(0, 6))}
              disabled={actionLoading}
              required
            />
          ) : (
            <Input
              label="Unused Recovery Code"
              type="text"
              placeholder="XXXX-XXXX-XXXX-XXXX"
              value={dialogRecoveryCode}
              onChange={e => setDialogRecoveryCode(e.target.value.toUpperCase())}
              helperText="One single-use 16-character recovery code"
              disabled={actionLoading}
              required
            />
          )}

          <div className="modal-footer" style={{ paddingBottom: 0 }}>
            <Button
              type="button"
              variant="secondary"
              onClick={closeActiveDialog}
              disabled={actionLoading}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              isLoading={actionLoading}
              disabled={
                actionLoading ||
                !dialogPassword ||
                (replaceMethod === 'totp'
                  ? dialogTotp.length !== 6
                  : dialogRecoveryCode.replace(/[\s-]/g, '').length !== 16)
              }
            >
              Generate New QR Code
            </Button>
          </div>
        </form>
      </Modal>

      {/* DIALOG: Disable MFA */}
      {activeDialog === 'disable' && (
        <Card title="Confirm MFA Deactivation" subtitle="Requires Step-Up Verification">
          {dialogError && (
            <Alert variant="danger" title="Deactivation Error">
              {dialogError}
            </Alert>
          )}

          <p
            style={{
              fontSize: '0.9rem',
              color: 'var(--color-text-secondary)',
              marginBottom: '1rem',
            }}
          >
            Disabling two-factor authentication reduces your account security. To proceed, please
            verify your password and current authenticator code.
          </p>

          <form onSubmit={handleDisableMfa}>
            <Input
              label="Account Password"
              type="password"
              placeholder="Enter current password"
              value={dialogPassword}
              onChange={e => setDialogPassword(e.target.value)}
              disabled={actionLoading}
              required
            />

            <Input
              label="Current 6-Digit TOTP Code"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={6}
              placeholder="123456"
              className="totp-input"
              value={dialogTotp}
              onChange={e => setDialogTotp(e.target.value.replace(/\D/g, '').slice(0, 6))}
              disabled={actionLoading}
              required
            />

            <div style={{ display: 'flex', gap: '1rem', marginTop: '1rem' }}>
              <Button
                type="button"
                variant="secondary"
                style={{ flex: 1 }}
                onClick={() => {
                  setActiveDialog('none');
                  setDialogPassword('');
                  setDialogTotp('');
                }}
                disabled={actionLoading}
              >
                Cancel
              </Button>

              <Button
                type="submit"
                variant="danger"
                style={{ flex: 2 }}
                disabled={actionLoading || !dialogPassword || dialogTotp.length !== 6}
                isLoading={actionLoading}
              >
                Disable Protection
              </Button>
            </div>
          </form>
        </Card>
      )}

      {/* DIALOG: Regenerate Recovery Codes */}
      {activeDialog === 'regenerate' && (
        <Card title="Regenerate Recovery Codes" subtitle="Invalidates Previous Codes">
          {dialogError && (
            <Alert variant="danger" title="Regeneration Error">
              {dialogError}
            </Alert>
          )}

          <Alert variant="warning" title="Previous Codes Will Be Revoked">
            Generating a new batch of 8 recovery codes will immediately invalidate any previously
            unused codes.
          </Alert>

          <form onSubmit={handleRegenerateCodes} style={{ marginTop: '1rem' }}>
            <Input
              label="Account Password"
              type="password"
              placeholder="Enter current password"
              value={dialogPassword}
              onChange={e => setDialogPassword(e.target.value)}
              disabled={actionLoading}
              required
            />

            <Input
              label="Current 6-Digit TOTP Code"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={6}
              placeholder="123456"
              className="totp-input"
              value={dialogTotp}
              onChange={e => setDialogTotp(e.target.value.replace(/\D/g, '').slice(0, 6))}
              disabled={actionLoading}
              required
            />

            <div style={{ display: 'flex', gap: '1rem', marginTop: '1rem' }}>
              <Button
                type="button"
                variant="secondary"
                style={{ flex: 1 }}
                onClick={() => {
                  setActiveDialog('none');
                  setDialogPassword('');
                  setDialogTotp('');
                }}
                disabled={actionLoading}
              >
                Cancel
              </Button>

              <Button
                type="submit"
                variant="primary"
                style={{ flex: 2 }}
                disabled={actionLoading || !dialogPassword || dialogTotp.length !== 6}
                isLoading={actionLoading}
              >
                Regenerate 8 Codes
              </Button>
            </div>
          </form>
        </Card>
      )}
    </div>
  );
};
