import React, { createContext, useContext, useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';
import type { AppConfig, User } from '../types/songsync';

interface AuthContextValue {
  user: User | null;
  config: AppConfig | null;
  loading: boolean;
  devLogin: (email: string, fullName?: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function bootstrap() {
      try {
        const cfg = await apiFetch<AppConfig>('/config/');
        setConfig(cfg);
      } catch (err) {
        console.error('Failed to load config:', err);
      }

      try {
        const me = await apiFetch<{ user: User }>('/auth/me/');
        setUser(me.user);
      } catch {
        setUser(null);
      } finally {
        setLoading(false);
      }
    }
    bootstrap();
  }, []);

  async function devLogin(email: string, fullName?: string) {
    const res = await apiFetch<{ user: User }>('/auth/dev-login/', {
      method: 'POST',
      body: JSON.stringify({ email, full_name: fullName || '' }),
    });
    setUser(res.user);
  }

  async function logout() {
    await apiFetch('/auth/logout/', { method: 'POST' });
    setUser(null);
  }

  return (
    <AuthContext.Provider value={{ user, config, loading, devLogin, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
