import { useState, type FormEvent } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { Button, Field, Notice, inputCls } from '../ui';
import { useAuth } from './AuthProvider';

export function LoginPage() {
  const { session } = useAuth();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (session) return <Navigate to={(location.state as { from?: string } | null)?.from ?? '/'} replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    setBusy(false);
    if (error) {
      setError(
        /network|fetch/i.test(error.message)
          ? 'Can’t reach the server. Check your internet connection.'
          : 'The email or password is not right.',
      );
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-brand-700 p-4">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-xl bg-white p-6 shadow-xl">
        <div className="text-center">
          <img src="/icons/icon-192.png" alt="" width={64} height={64} className="mx-auto mb-2 rounded-xl" />
          <h1 className="text-xl font-semibold">NKPS All In One Suite</h1>
          <p className="text-sm text-slate-500">N K Public School</p>
        </div>
        {error && <Notice kind="error">{error}</Notice>}
        <Field label="Email">
          <input
            className={inputCls}
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field label="Password">
          <input
            className={inputCls}
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <Button type="submit" className="w-full" loading={busy}>
          Sign in
        </Button>
        <p className="text-center text-xs text-slate-500">No account? IT Admin creates logins for staff.</p>
      </form>
    </div>
  );
}
