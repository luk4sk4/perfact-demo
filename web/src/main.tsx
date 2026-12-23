import { Tooltip } from '@base-ui/react/tooltip'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { Toaster } from 'sonner'
import App from './App'
import './index.css'
import { ApiError } from './lib/api'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      // Solo se reintenta si el servidor no contesta; un 4xx no cambia por insistir.
      retry: (count, error) => error instanceof ApiError && error.status === 0 && count < 2,
    },
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Tooltip.Provider delay={350}>
        <BrowserRouter basename={import.meta.env.BASE_URL}>
          <App />
        </BrowserRouter>
      </Tooltip.Provider>
      <Toaster
        position="bottom-right"
        toastOptions={{
          unstyled: false,
          style: {
            background: 'var(--sheet)',
            color: 'var(--ink)',
            border: '1px solid var(--rule-strong)',
            borderRadius: '4px',
            boxShadow: 'var(--shadow)',
            fontFamily: 'var(--font-talk)',
            fontSize: '0.9rem',
          },
        }}
      />
    </QueryClientProvider>
  </StrictMode>,
)
