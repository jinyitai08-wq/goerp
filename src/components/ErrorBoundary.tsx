import React, { ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw, RotateCcw, ShieldAlert } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
}

export class ErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      errorInfo: null
    };
  }

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error, errorInfo: null };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Uncaught error caught by ErrorBoundary:', error, errorInfo);
    this.setState({ error, errorInfo });
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleResetCache = () => {
    try {
      sessionStorage.clear();
      // 僅清除暫存斷路器與 UI 視圖狀態，嚴格保留門市進貨單、在庫商品、銷售單據與稽核日誌等所有業務資料，防止誤觸導致本機未同步資料遺失
      const transientKeysToClear = [
        'scratch_fs_quota_circuit_v1',
        'scratch_doc_write_ts_v1',
        'scratch_ui_temp_state'
      ];
      for (const k of transientKeysToClear) {
        localStorage.removeItem(k);
      }
    } catch (e) {}
    window.location.reload();
  };

  public render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center p-4 text-slate-100 selection:bg-rose-500 selection:text-white">
          <div className="w-full max-w-lg bg-slate-900 border border-slate-800 rounded-3xl p-6 sm:p-8 shadow-2xl text-center space-y-5">
            <div className="w-16 h-16 rounded-2xl bg-rose-500/10 border border-rose-500/30 flex items-center justify-center text-rose-400 mx-auto shadow-lg shadow-rose-950/50">
              <ShieldAlert className="w-8 h-8" />
            </div>

            <div>
              <h2 className="text-xl font-bold text-white tracking-tight">系統防護閘門已攔截異常</h2>
              <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
                台灣彩券 WMS 系統已自動阻絕潛在崩潰錯誤，保障門市營收與庫存數據完整性。
              </p>
            </div>

            {this.state.error && (
              <div className="p-3.5 bg-slate-950 rounded-xl border border-rose-900/40 text-left text-xs text-rose-300 font-mono overflow-x-auto max-h-40">
                <div className="font-bold text-rose-400 mb-1 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>錯誤詳情:</span>
                </div>
                <div className="break-all">{this.state.error.toString()}</div>
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-3 pt-2">
              <button
                onClick={this.handleReload}
                className="flex-1 px-4 py-2.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-bold transition flex items-center justify-center gap-2 shadow-md cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                <span>重新整理頁面</span>
              </button>
              <button
                onClick={this.handleResetCache}
                className="flex-1 px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 rounded-xl text-xs font-bold transition flex items-center justify-center gap-2 cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                <span>清理暫存並重啟</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
