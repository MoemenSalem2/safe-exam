import { Component, ErrorInfo, ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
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
        <div className="container">
          <div className="card" style={{ borderColor: 'var(--danger)' }}>
            <h2 style={{ color: 'var(--danger)', marginBottom: '1rem' }}>
              Application Error Encountered
            </h2>
            <p style={{ marginBottom: '1rem', color: 'var(--text-muted)' }}>
              An unexpected error occurred while rendering the application.
            </p>
            <pre
              style={{
                background: '#f1f5f9',
                padding: '1rem',
                borderRadius: '4px',
                fontSize: '0.85rem',
                overflowX: 'auto',
                marginBottom: '1rem',
              }}
            >
              {this.state.error?.message}
            </pre>
            <button
              className="btn"
              onClick={() => {
                this.setState({ hasError: false, error: null });
                window.location.reload();
              }}
            >
              Reload Page
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
