import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { MfaEnrollPage } from '../src/pages/mfa/MfaEnrollPage.js';
import { api } from '../src/services/api.js';

describe('MFA Authenticator Enrollment Page (/mfa/enroll)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  const renderComponent = () => {
    return render(
      <MemoryRouter initialEntries={['/mfa/enroll']}>
        <MfaEnrollPage />
      </MemoryRouter>
    );
  };

  it('should fetch status on mount and display enrollment form when MFA is disabled', async () => {
    const statusSpy = vi.spyOn(api, 'getMfaStatus').mockResolvedValue({
      mfa_enabled: false,
      enrollment_pending: false,
      pending_expires_at: null,
      unused_recovery_codes_count: 0,
    });

    renderComponent();

    expect(screen.getByText(/checking authentication security status\.\.\./i)).toBeInTheDocument();

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: /multi-factor authentication/i })
      ).toBeInTheDocument();
      expect(screen.getByText(/enroll authenticator app/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/confirm your current password/i)).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: /begin authenticator setup/i })
      ).toBeInTheDocument();
    });

    expect(statusSpy).toHaveBeenCalledTimes(1);
  });

  it('should initiate enrollment and render local QR code and manual setup key', async () => {
    vi.spyOn(api, 'getMfaStatus').mockResolvedValue({
      mfa_enabled: false,
      enrollment_pending: false,
      pending_expires_at: null,
      unused_recovery_codes_count: 0,
    });

    const enrollSpy = vi.spyOn(api, 'enrollMfa').mockResolvedValue({
      provisioning_uri:
        'otpauth://totp/SafeExam:student@safeexam.edu?secret=JBSWY3DPEHPK3PXP&issuer=SafeExam',
      qr_data_url: 'data:image/png;base64,mockQrCodeData',
      expires_at: new Date(Date.now() + 600000).toISOString(),
    });

    renderComponent();

    await waitFor(() => {
      expect(screen.getByLabelText(/confirm your current password/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/confirm your current password/i), {
      target: { value: 'CurrentPassword123!' },
    });
    fireEvent.click(screen.getByRole('button', { name: /begin authenticator setup/i }));

    await waitFor(() => {
      expect(screen.getByText(/step 2: pair authenticator/i)).toBeInTheDocument();
      expect(screen.getByAltText(/authenticator totp provisioning qr code/i)).toBeInTheDocument();
      // Manual key extracted from provisioning_uri
      expect(screen.getByText('JBSWY3DPEHPK3PXP')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /copy key/i })).toBeInTheDocument();
      expect(screen.getByLabelText(/enter 6-digit code from authenticator/i)).toBeInTheDocument();
    });

    expect(enrollSpy).toHaveBeenCalledWith({ password: 'CurrentPassword123!' });
  });

  it('should confirm TOTP code, display 8 recovery codes once, and require acknowledgement', async () => {
    vi.spyOn(api, 'getMfaStatus').mockResolvedValue({
      mfa_enabled: false,
      enrollment_pending: false,
      pending_expires_at: null,
      unused_recovery_codes_count: 0,
    });

    vi.spyOn(api, 'enrollMfa').mockResolvedValue({
      provisioning_uri:
        'otpauth://totp/SafeExam:student@safeexam.edu?secret=TESTSECRET123456&issuer=SafeExam',
      qr_data_url: 'data:image/png;base64,mock',
      expires_at: new Date(Date.now() + 600000).toISOString(),
    });

    const mockCodes = [
      'ABCD-1234-EFGH-5678',
      'IJKL-9012-MNOP-3456',
      'QRST-7890-UVWX-1234',
      'YZAB-5678-CDEF-9012',
      'GHIJ-3456-KLMN-7890',
      'OPQR-1234-STUV-5678',
      'WXYZ-9012-ABCD-3456',
      'EFGH-7890-IJKL-1234',
    ];

    const confirmSpy = vi.spyOn(api, 'confirmMfa').mockResolvedValue({
      recovery_codes: mockCodes,
      message: 'MFA successfully activated',
    });

    renderComponent();

    await waitFor(() => {
      expect(screen.getByLabelText(/confirm your current password/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/confirm your current password/i), {
      target: { value: 'CurrentPassword123!' },
    });
    fireEvent.click(screen.getByRole('button', { name: /begin authenticator setup/i }));

    await waitFor(() => {
      expect(screen.getByLabelText(/enter 6-digit code from authenticator/i)).toBeInTheDocument();
    });

    const totpInput = screen.getByLabelText(/enter 6-digit code from authenticator/i);
    fireEvent.change(totpInput, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /confirm & activate mfa/i }));

    await waitFor(() => {
      expect(screen.getByText(/emergency backup recovery codes/i)).toBeInTheDocument();
      // Verify all 8 codes are rendered
      mockCodes.forEach(code => {
        expect(screen.getByText(code)).toBeInTheDocument();
      });
    });

    expect(confirmSpy).toHaveBeenCalledWith({ totp_code: '123456' });

    // The finish button must be disabled until acknowledgement checkbox is checked
    const finishBtn = screen.getByRole('button', { name: /i have saved my codes/i });
    expect(finishBtn).toBeDisabled();

    const checkbox = screen.getByLabelText(/i confirm that i have saved these 8 recovery codes/i);
    fireEvent.click(checkbox);

    expect(finishBtn).toBeEnabled();

    // Zero storage verification
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('should display active MFA status and allow disabling with step-up verification', async () => {
    vi.spyOn(api, 'getMfaStatus').mockResolvedValue({
      mfa_enabled: true,
      enrollment_pending: false,
      pending_expires_at: null,
      unused_recovery_codes_count: 8,
    });

    const disableSpy = vi.spyOn(api, 'disableMfa').mockResolvedValue({
      message: 'MFA successfully disabled',
    });

    renderComponent();

    await waitFor(() => {
      expect(screen.getByText(/active & enforced/i)).toBeInTheDocument();
      expect(screen.getByText(/8 remaining/i)).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: /disable two-factor authentication/i })
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: /regenerate recovery codes/i })
      ).toBeInTheDocument();
    });

    // Click Disable
    fireEvent.click(screen.getByRole('button', { name: /disable two-factor authentication/i }));

    await waitFor(() => {
      expect(screen.getByText(/confirm mfa deactivation/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/^account password/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/^current 6-digit totp code/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/^account password/i), {
      target: { value: 'CurrentPassword123!' },
    });
    fireEvent.change(screen.getByLabelText(/^current 6-digit totp code/i), {
      target: { value: '987654' },
    });

    fireEvent.click(screen.getByRole('button', { name: /disable protection/i }));

    await waitFor(() => {
      expect(disableSpy).toHaveBeenCalledWith({
        password: 'CurrentPassword123!',
        totp_code: '987654',
      });
    });
  });

  it('should replace active authenticator via accessible modal with TOTP or recovery code', async () => {
    vi.spyOn(api, 'getMfaStatus').mockResolvedValue({
      mfa_enabled: true,
      enrollment_pending: false,
      pending_expires_at: null,
      unused_recovery_codes_count: 5,
    });

    const replaceSpy = vi.spyOn(api, 'replaceMfa').mockResolvedValue({
      provisioning_uri:
        'otpauth://totp/SafeExam:student@safeexam.edu?secret=NEWSECRET1234567&issuer=SafeExam',
      qr_data_url: 'data:image/png;base64,newMockQr',
      expires_at: new Date(Date.now() + 600000).toISOString(),
    });

    renderComponent();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /replace authenticator/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /replace authenticator/i }));
    expect(screen.getByRole('dialog', { name: /replace authenticator device/i })).toBeVisible();

    // Switch to Recovery Code tab and confirm Escape closes modal
    fireEvent.click(screen.getByRole('tab', { name: /recovery code/i }));
    expect(screen.getByLabelText(/unused recovery code/i)).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // Re-open, submit with TOTP code, verify transition to scan_and_verify
    fireEvent.click(screen.getByRole('button', { name: /replace authenticator/i }));
    fireEvent.change(screen.getByLabelText(/current password/i), {
      target: { value: 'CurrentPassword123!' },
    });
    fireEvent.change(screen.getByLabelText(/current authenticator code/i), {
      target: { value: '123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: /generate new qr code/i }));

    await waitFor(() => {
      expect(replaceSpy).toHaveBeenCalledWith({
        password: 'CurrentPassword123!',
        current_totp_code: '123456',
      });
      expect(screen.getByText(/step 2: pair authenticator/i)).toBeInTheDocument();
      expect(screen.getByText('NEWSECRET1234567')).toBeInTheDocument();
    });
  });
});
