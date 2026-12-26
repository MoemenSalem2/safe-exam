import { AuthUser, Role } from '@safe-exam/shared';

export type AuthStatus = 'initializing' | 'authenticated' | 'unauthenticated' | 'unavailable';

export interface MfaChallengeState {
  challengeToken: string;
  expiresAt: string;
  email?: string;
  redirectTo?: string;
}

export interface AuthState {
  status: AuthStatus;
  user: AuthUser | null;
  error: string | null;
}

export interface AuthContextValue extends AuthState {
  mfaChallenge: MfaChallengeState | null;
  setSession: (accessToken: string, user: AuthUser) => void;
  clearSession: () => void;
  setMfaChallenge: (challenge: MfaChallengeState | null) => void;
  clearMfaChallenge: () => void;
  logout: () => Promise<void>;
  retryInit: () => Promise<void>;
  getAccessToken: () => string | null;
  hasRole: (...roles: Role[]) => boolean;
}
