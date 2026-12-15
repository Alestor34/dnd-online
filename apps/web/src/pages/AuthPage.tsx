import { useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { signIn, signUp, sendPasswordReset, updatePassword } from '../lib/authStore';

export default function AuthPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const isRecovery = params.get('mode') === 'recovery';
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>(isRecovery ? 'login' : (params.get('mode') === 'register' ? 'register' : 'login'));

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (isRecovery) {
        await updatePassword(password);
        setNotice('Password updated. You can now sign in.');
        navigate('/auth');
      } else if (mode === 'login') {
        await signIn(email, password);
        navigate('/dashboard');
      } else if (mode === 'register') {
        const signedIn = await signUp(email, password, displayName || email.split('@')[0]);
        if (signedIn) {
          navigate('/dashboard');
        } else {
          setNotice('Account created, but Supabase is still requiring email confirmation. Turn off Confirm email in Supabase → Authentication → Sign In / Providers → Email to allow immediate sign-in.');
          setMode('login');
        }
      } else {
        await sendPasswordReset(email);
        setNotice('Recovery link sent — check your email.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-full flex items-center justify-center px-4 py-12">
      <div className="panel w-full max-w-md p-8 fade-in-up">
        <div className="text-center mb-6">
          <Link to="/" className="font-display text-gold text-2xl">D&D Online</Link>
          <p className="text-parchment-dim text-sm mt-1 font-fell italic">
            {isRecovery ? 'Forge a new password' : mode === 'register' ? 'Join the party' : mode === 'forgot' ? 'Recover your access' : 'Return to the table'}
          </p>
        </div>

        {isRecovery ? (
          <form onSubmit={submit} className="space-y-4">
            <input className="input-rune" type="password" placeholder="New password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} />
            {error && <p className="text-burgundy-bright text-sm">{error}</p>}
            {notice && <p className="text-arcane-bright text-sm">{notice}</p>}
            <button className="btn-gold w-full" disabled={busy}>{busy ? '…' : 'Update Password'}</button>
          </form>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            {mode === 'register' && (
              <input className="input-rune" placeholder="Display name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
            )}
            <input className="input-rune" type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            {mode !== 'forgot' && (
              <input className="input-rune" type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={mode === 'register' ? 8 : undefined} />
            )}
            {error && <p className="text-burgundy-bright text-sm">{error}</p>}
            {notice && <p className="text-arcane-bright text-sm">{notice}</p>}
            <button className="btn-gold w-full" disabled={busy}>
              {busy ? '…' : mode === 'login' ? 'Sign In' : mode === 'register' ? 'Create Account' : 'Send Recovery Link'}
            </button>
          </form>
        )}

        {!isRecovery && (
          <div className="mt-6 flex justify-between text-sm text-parchment-dim">
            {mode === 'login' ? (
              <>
                <button className="hover:text-gold" onClick={() => { setMode('register'); setError(null); setNotice(null); }}>New here? Register</button>
                <button className="hover:text-gold" onClick={() => { setMode('forgot'); setError(null); setNotice(null); }}>Forgot password?</button>
              </>
            ) : (
              <button className="hover:text-gold mx-auto" onClick={() => { setMode('login'); setError(null); setNotice(null); }}>← Back to sign in</button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
