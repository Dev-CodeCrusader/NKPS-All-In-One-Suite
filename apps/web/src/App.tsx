import { Link, RouterProvider, createBrowserRouter } from 'react-router-dom';
import { ChangePasswordPage } from './auth/ChangePasswordPage';
import { LoginPage } from './auth/LoginPage';
import { RequireAuth } from './auth/RequireAuth';
import { modules } from './modules';
import { Layout } from './shell/Layout';

function NotFound() {
  return (
    <div className="p-6 text-center">
      <h1 className="text-xl font-semibold">Page not found</h1>
      <Link to="/" className="mt-3 inline-block font-semibold text-brand-700 hover:underline">
        Go to the home page
      </Link>
    </div>
  );
}

const router = createBrowserRouter([
  { path: '/login', element: <LoginPage /> },
  {
    element: <RequireAuth />,
    children: [
      { path: '/change-password', element: <ChangePasswordPage /> },
      {
        element: <Layout />,
        children: [...modules.flatMap((m) => m.routes), { path: '*', element: <NotFound /> }],
      },
    ],
  },
]);

export function App() {
  return <RouterProvider router={router} />;
}
