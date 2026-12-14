/**
 * Supabase client. The anon key is safe to expose (RLS protects data).
 * Never put the service-role key here.
 */
import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

if (!url || !anonKey) {
  // Dev fallback so the UI can render before env is configured; all calls
  // will fail loudly rather than silently pretending to work.
  console.warn('[supabase] VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY not set — copy .env.example to .env.local');
}

export const supabase = createClient(url ?? 'http://localhost:54321', anonKey ?? 'missing-key', {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true, // supports password-recovery links
  },
});

export const API_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://localhost:8787';
