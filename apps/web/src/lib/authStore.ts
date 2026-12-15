/**
 * Auth state store backed by supabase-js. Single source of truth for the
 * session; components subscribe via zustand selectors.
 */
import { create } from 'zustand';
import type { Session } from '@supabase/supabase-js';
import { supabase } from './supabase';

interface AuthState {
  session: Session | null;
  ready: boolean;
  setSession: (s: Session | null) => void;
  signOut: () => Promise<void>;
}

export const useAuth = create<AuthState>((set) => ({
  session: null,
  ready: false,
  setSession: (session) => set({ session, ready: true }),
  signOut: async () => {
    await supabase.auth.signOut();
    set({ session: null });
  },
}));

// Initialize: load current session and track auth changes (login/logout,
// token refresh, password-recovery links via detectSessionInUrl).
supabase.auth.getSession().then(({ data }) => {
  useAuth.getState().setSession(data.session);
});
supabase.auth.onAuthStateChange((_event, session) => {
  useAuth.getState().setSession(session);
});

export async function signIn(email: string, password: string) {
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
}

export async function signUp(email: string, password: string, displayName: string): Promise<boolean> {
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: { data: { display_name: displayName } },
  });
  if (error) throw error;
  return !!data.session;
}

export async function sendPasswordReset(email: string) {
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${window.location.origin}/auth?mode=recovery`,
  });
  if (error) throw error;
}

export async function updatePassword(newPassword: string) {
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) throw error;
}
