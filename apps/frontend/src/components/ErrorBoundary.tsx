import { Component, ErrorInfo, ReactNode } from 'react';
import { isRouteErrorResponse, useRouteError } from 'react-router-dom';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

function ErrorFallbackView({ message, onReload }: { message: string; onReload: () => void }) {
  return (
    <div style={{ maxWidth: '640px', margin: '3rem auto', padding: '0 var(--space-4)' }}>
      <div className="card" style={{ borderColor: 'var(--color-danger)' }}>
        <h1
          style={{
            fontSize: 'var(--font-size-2xl)',
            color: 'var(--color-danger-text)',
            marginBottom: 'var(--space-3)',
          }}
        >
          Application Error Encountered
        </h1>
        <p style={{ marginBottom: 'var(--space-4)', color: 'var(--color-text-muted)' }}>
          An unexpected error occurred while rendering this page.
        </p>
        <pre
          style={{
            background: 'var(--color-surface-hover)',
            color: 'var(--color-text-primary)',
            border: '1px solid var(--color-border)',
            padding: 'var(--space-4)',
            borderRadius: 'var(--radius-md)',
            fontSize: 'var(--font-size-xs)',
            overflowX: 'auto',
            marginBottom: 'var(--space-4)',
          }}
        >
          {message}
        </pre>
        <button type="button" className="btn btn-primary" onClick={onReload}>
          Reload Page
        </button>
      </div>
    </div>
  );
}

export function RouteErrorFallback() {
  const error = useRouteError();
  let message = 'An unexpected routing error occurred.';
  if (isRouteErrorResponse(error)) {
    message = `${error.status} ${error.statusText}`;
  } else if (error instanceof Error) {
    message = error.message;
  }

  return <ErrorFallbackView message={message} onReload={() => window.location.reload()} />;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    // eslint-disable-next-line no-console
    console.error('ErrorBoundary caught an unhandled rendering error:', error, errorInfo);
  }

  public render() {
    if (this.state.hasError) {
      return (
        <ErrorFallbackView
          message={this.state.error?.message || 'Unexpected rendering error.'}
          onReload={() => {
            this.setState({ hasError: false, error: null });
            window.location.reload();
          }}
        />
      );
    }

    return this.props.children;
  }
}
