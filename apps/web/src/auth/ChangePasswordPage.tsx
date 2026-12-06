import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAccess } from '../access/AccessProvider';
import { friendlyError } from '../lib/errors';
import { core, supabase } from '../lib/supabase';
import { Button, Card, Field, Notice, inputCls } from '../ui';

export const MIN_PASSWORD_LENGTH = 10;

/** Returns a plain message if the new password is not acceptable, otherwise null. */
export function passwordProblem(password: string, confirm: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) return 'Use both letters and numbers.';
  if (password !== confirm) return 'The two passwords are not the same.';
  return null;
}

export function ChangePasswordPage() {
  const { access, refetch } = useAccess();
  const navigate = useNavigate();
  const forced = !!access?.staff.must_change_password;
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const problem = passwordProblem(password, confirm);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    const { error: authError } = await supabase.auth.updateUser({ password });
    if (authError) {
      setBusy(false);
      setError(friendlyError(authError));
      return;
    }
    const { error: flagError } = await core().rpc('complete_password_change');
    setBusy(false);
    if (flagError) {
      setError(friendlyError(flagError));
      return;
    }
    await refetch(); // wait for the cleared flag, or the gate would send us straight back here
    navigate('/', { replace: true });
  }

  return (
    <div className="mx-auto max-w-md p-4 md:py-10">
      <Card>
        <h1 className="mb-1 text-xl font-semibold">
          {forced ? 'Choose your own password' : 'Change password'}
        </h1>
        {forced && (
          <p className="mb-4 text-sm text-slate-600">
            You signed in with a temporary password. Please choose a new one before you continue.
          </p>
        )}
        <form onSubmit={submit} className="space-y-4">
          {error && <Notice kind="error">{error}</Notice>}
          <Field
            label="New password"
            hint={`At least ${MIN_PASSWORD_LENGTH} characters, with letters and numbers.`}
          >
            <input
              className={inputCls}
              type="password"
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
          <Field label="Type it again">
            <input
              className={inputCls}
              type="password"
              autoComplete="new-password"
              required
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </Field>
          <Button type="submit" loading={busy} className="w-full">
            Save password
          </Button>
        </form>
      </Card>
    </div>
  );
}
