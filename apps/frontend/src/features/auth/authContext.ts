import { createContext } from 'react';
import { AuthContextValue } from '../../types/auth.js';

export const AuthContext = createContext<AuthContextValue | null>(null);
