import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAccess } from '../access/AccessProvider';
import { Button, Notice, Spinner } from '../ui';
import { friendlyError } from '../lib/errors';
import { useAuth } from './AuthProvider';

/** Gate for everything after sign-in: signed in, has a staff record, and has chosen their own password. */
export function RequireAuth() {
  const { session, loading, signOut } = useAuth();
  const { access, isLoading, error, refetch } = useAccess();
  const location = useLocation();

  if (loading || (session && isLoading)) return <Spinner label="Loading" />;
  if (!session) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (error) {
    return (
      <div className="mx-auto max-w-md space-y-3 p-6">
        <Notice kind="error">{friendlyError(error)}</Notice>
        <div className="flex gap-2">
          <Button onClick={refetch}>Try again</Button>
          <Button variant="secondary" onClick={() => void signOut()}>
            Sign out
          </Button>
        </div>
      </div>
    );
  }
  if (!access) {
    return (
      <div className="mx-auto max-w-md space-y-3 p-6">
        <h1 className="text-xl font-semibold">No access yet</h1>
        <Notice kind="warning">
          Your login works, but it is not linked to an active staff record, or it has ended. Please ask IT
          Admin.
        </Notice>
        <Button variant="secondary" onClick={() => void signOut()}>
          Sign out
        </Button>
      </div>
    );
  }
  if (access.staff.must_change_password && location.pathname !== '/change-password') {
    return <Navigate to="/change-password" replace />;
  }
  return <Outlet />;
}
