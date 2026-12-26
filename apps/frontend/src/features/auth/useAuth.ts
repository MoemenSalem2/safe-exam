import { useContext } from 'react';
import { AuthContext } from './authContext.js';
import { AuthContextValue } from '../../types/auth.js';

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
