import React, { Component, ErrorInfo, ReactNode, Suspense } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { ChunkLoadFailureError } from '../utils/lazyChunkLoader';

interface LazyViewBoundaryProps {
  viewTitle: string;
  onRetryPreload?: () => Promise<unknown>;
  children: ReactNode;
}

interface LazyViewBoundaryState {
  hasError: boolean;
  error: Error | null;
  retryEpoch: number;
  isRetrying: boolean;
}

class LocalChunkErrorBoundary extends Component<
  LazyViewBoundaryProps & { onRetryClick: () => Promise<void>; retryEpoch: number; isRetrying: boolean },
  { hasError: boolean; error: Error | null }
> {
  state: { hasError: boolean; error: Error | null } = {
    hasError: false,
    error: null
  };

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.warn(`[LazyViewBoundary] Failed loading view "${this.props.viewTitle}":`, error, info);
  }

  componentDidUpdate(prevProps: { retryEpoch: number; viewTitle: string }) {
    if (prevProps.retryEpoch !== this.props.retryEpoch || prevProps.viewTitle !== this.props.viewTitle) {
      if (this.state.hasError) {
        this.setState({ hasError: false, error: null });
      }
    }
  }

  render() {
    if (this.state.hasError) {
      const isSkew = this.state.error instanceof ChunkLoadFailureError && this.state.error.isVersionSkewLikely;
      return (
        <div className="bg-white border border-amber-200 rounded-2xl p-6 shadow-sm max-w-xl mx-auto my-8 space-y-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-slate-900">
                「{this.props.viewTitle}」分頁模組載入未完成
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                {this.state.error?.message || '網路連線不穩或模組尚未快取，購物車與既有本機資料均已安全保留。'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="button"
              disabled={this.props.isRetrying}
              onClick={() => {
                void this.props.onRetryClick();
              }}
              className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 transition cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${this.props.isRetrying ? 'animate-spin' : ''}`} />
              <span>{this.props.isRetrying ? '正在重新載入模組...' : '重試載入此分頁'}</span>
            </button>

            {isSkew && typeof window !== 'undefined' && (
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition cursor-pointer"
              >
                重新整理取得新版程式
              </button>
            )}
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export const LazyViewBoundary: React.FC<LazyViewBoundaryProps> = ({
  viewTitle,
  onRetryPreload,
  children
}) => {
  const [state, setState] = React.useState<LazyViewBoundaryState>({
    hasError: false,
    error: null,
    retryEpoch: 0,
    isRetrying: false
  });

  const handleRetry = async () => {
    setState(prev => ({ ...prev, isRetrying: true }));
    try {
      if (onRetryPreload) {
        await onRetryPreload();
      }
    } catch {
      // Boundary will catch again if still unavailable
    } finally {
      setState(prev => ({
        ...prev,
        isRetrying: false,
        retryEpoch: prev.retryEpoch + 1
      }));
    }
  };

  return (
    <LocalChunkErrorBoundary
      viewTitle={viewTitle}
      onRetryPreload={onRetryPreload}
      onRetryClick={handleRetry}
      retryEpoch={state.retryEpoch}
      isRetrying={state.isRetrying}
    >
      <Suspense
        fallback={
          <div className="flex flex-col items-center justify-center min-h-[42vh] space-y-2.5 bg-white/60 rounded-2xl border border-slate-200/70 p-6">
            <div className="w-7 h-7 border-3 border-blue-600 border-t-transparent rounded-full animate-spin" />
            <p className="text-xs text-slate-600 font-medium">正在載入「{viewTitle}」畫面模組...</p>
          </div>
        }
      >
        {children}
      </Suspense>
    </LocalChunkErrorBoundary>
  );
};
