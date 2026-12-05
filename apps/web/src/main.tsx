import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AccessProvider } from './access/AccessProvider';
import { App } from './App';
import { AuthProvider } from './auth/AuthProvider';
import { BranchProvider } from './branch/BranchProvider';
import { configError } from './lib/env';
import './index.css';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 15_000 } },
});

const root = createRoot(document.getElementById('root')!);
if (configError) {
  root.render(
    <div className="p-6 text-red-800">
      <h1 className="text-lg font-semibold">The app is not set up yet</h1>
      <p>{configError}</p>
    </div>,
  );
} else {
  root.render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <AccessProvider>
            <BranchProvider>
              <App />
            </BranchProvider>
          </AccessProvider>
        </AuthProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}
