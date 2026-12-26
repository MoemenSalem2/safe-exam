import React, { useState, useEffect, useCallback, useRef } from 'react';
import { AuthUser, Role } from '@safe-exam/shared';
import { AuthContext } from './authContext.js';
import { AuthState, AuthContextValue, MfaChallengeState } from '../../types/auth.js';
import { apiClient, onSessionInvalidated, onSessionUnavailable } from '../../lib/apiClient.js';
import { ApiClientError } from '../../lib/errors.js';
import { api } from '../../services/api.js';
import { purgeAllTelemetryQueues } from '../telemetry/useAttemptTelemetry.js';

const PUBLIC_NO_REFRESH_PATHS = new Set([
  '/',
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/mfa/verify',
  '/health',
  '/unauthorized',
  '/unavailable',
]);

export interface AuthProviderProps {
  children: React.ReactNode;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const [state, setState] = useState<AuthState>({
    status: 'initializing',
    user: null,
    error: null,
  });
  const [mfaChallenge, setMfaChallengeState] = useState<MfaChallengeState | null>(null);

  const isMountedRef = useRef<boolean>(true);
  const isInitializingRef = useRef<boolean>(false);
  const sessionEstablishedRef = useRef<boolean>(false);

  const setMfaChallenge = useCallback((challenge: MfaChallengeState | null) => {
    setMfaChallengeState(challenge);
  }, []);

  const clearMfaChallenge = useCallback(() => {
    setMfaChallengeState(null);
  }, []);

  const setSession = useCallback((accessToken: string, user: AuthUser) => {
    sessionEstablishedRef.current = true;
    apiClient.setAccessToken(accessToken);
    setMfaChallengeState(null);
    setState({
      status: 'authenticated',
      user,
      error: null,
    });
  }, []);

  const clearSession = useCallback(() => {
    sessionEstablishedRef.current = false;
    apiClient.clearAccessToken();
    purgeAllTelemetryQueues();
    setState({
      status: 'unauthenticated',
      user: null,
      error: null,
    });
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // Even if network or server fails, ensure local session is purged
    } finally {
      clearSession();
      clearMfaChallenge();
    }
  }, [clearSession, clearMfaChallenge]);

  const initAuth = useCallback(async (forceRefresh = false) => {
    if (isInitializingRef.current) {
      return;
    }

    const pathname = typeof window !== 'undefined' ? window.location.pathname : '/';
    if (!forceRefresh && PUBLIC_NO_REFRESH_PATHS.has(pathname)) {
      setState({
        status: 'unauthenticated',
        user: null,
        error: null,
      });
      return;
    }

    isInitializingRef.current = true;
    sessionEstablishedRef.current = false;

    if (isMountedRef.current) {
      setState(prev => ({
        ...prev,
        status: 'initializing',
        error: null,
      }));
    }

    try {
      // Attempt session restoration via HttpOnly refresh cookie
      const token = await apiClient.refreshAccessToken();
      if (sessionEstablishedRef.current) return;
      apiClient.setAccessToken(token);

      // Fetch authoritative user profile with current roles
      const user = await api.getCurrentUser();

      if (isMountedRef.current && !sessionEstablishedRef.current) {
        setState({
          status: 'authenticated',
          user,
          error: null,
        });
      }
    } catch (err: unknown) {
      if (!isMountedRef.current || sessionEstablishedRef.current) return;

      if (err instanceof ApiClientError) {
        if (err.isOutage()) {
          setState({
            status: 'unavailable',
            user: null,
            error: err.message,
          });
        } else {
          // 401/403 or invalid refresh token means user is unauthenticated
          apiClient.clearAccessToken();
          setState({
            status: 'unauthenticated',
            user: null,
            error: null,
          });
        }
      } else {
        // Unknown error classified as unavailable
        setState({
          status: 'unavailable',
          user: null,
          error: 'An unexpected connection error occurred.',
        });
      }
    } finally {
      isInitializingRef.current = false;
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;

    // Run startup session restoration
    void initAuth();

    // Listen for session invalidation events emitted by apiClient
    const unsubscribeInvalidated = onSessionInvalidated(() => {
      if (isMountedRef.current && !(isInitializingRef.current && sessionEstablishedRef.current)) {
        clearSession();
      }
    });

    // Listen for outage events emitted by apiClient (never unmount an active authenticated session)
    const unsubscribeUnavailable = onSessionUnavailable(() => {
      if (isMountedRef.current) {
        setState(prev =>
          prev.status === 'authenticated'
            ? prev
            : {
                ...prev,
                status: 'unavailable',
                error: 'The SafeExam server is currently unreachable.',
              }
        );
      }
    });

    return () => {
      isMountedRef.current = false;
      unsubscribeInvalidated();
      unsubscribeUnavailable();
    };
  }, [initAuth, clearSession]);

  const retryInit = useCallback(async () => {
    await initAuth(true);
  }, [initAuth]);

  const hasRole = useCallback(
    (...roles: Role[]): boolean => {
      if (!state.user || !state.user.roles) return false;
      return roles.some(requiredRole => state.user?.roles.includes(requiredRole));
    },
    [state.user]
  );

  const contextValue: AuthContextValue = {
    status: state.status,
    user: state.user,
    error: state.error,
    mfaChallenge,
    setSession,
    clearSession,
    setMfaChallenge,
    clearMfaChallenge,
    logout,
    retryInit,
    getAccessToken: apiClient.getAccessToken,
    hasRole,
  };

  return <AuthContext.Provider value={contextValue}>{children}</AuthContext.Provider>;
};
