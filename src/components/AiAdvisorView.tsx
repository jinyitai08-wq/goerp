import React, { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import {
  Sparkles,
  TrendingUp,
  ArrowLeftRight,
  Truck,
  Bot,
  Send,
  Square,
  AlertCircle,
  Loader2
} from 'lucide-react';
import { ScratchProduct, StoreTransfer, ScratchSale } from '../types';
import { soundManager } from '../utils/audio';
import { api } from '../services/api';

interface AiAdvisorViewProps {
  products: ScratchProduct[];
  transfers: StoreTransfer[];
  sales: ScratchSale[];
  onNavigateTab: (tab: string) => void;
}

interface AiStreamingOutputPanelProps {
  isStreaming: boolean;
  isWaitingFirstToken: boolean;
  streamText: string;
  errorText: string | null;
  activeModel: string;
}

/**
 * 獨立抽離並以 React.memo 包裝之串流輸出面板：
 * 當 Gemini 逐段串流回傳文字時，僅更新此獨立區塊，避免上方查詢輸入框與下方靜態策略卡片跟著重複渲染
 */
export const AiStreamingOutputPanel: React.FC<AiStreamingOutputPanelProps> = React.memo(
  ({ isStreaming, isWaitingFirstToken, streamText, errorText, activeModel }) => {
    if (!isStreaming && !streamText && !errorText) {
      return null;
    }

    return (
      <div className="bg-white rounded-xl border border-purple-200 shadow-xs overflow-hidden">
        <div className="px-4 py-2.5 bg-purple-50/80 border-b border-purple-100 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold text-purple-950">
            <Sparkles className="w-4 h-4 text-purple-600" />
            <span>AI 即時串流診斷報告</span>
            <span className="px-1.5 py-0.5 rounded bg-purple-200/80 text-purple-900 font-mono text-[10px]">
              {activeModel}
            </span>
          </div>
          {isStreaming && (
            <span className="text-[11px] font-bold text-purple-700 flex items-center gap-1.5">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>{isWaitingFirstToken ? '思考中 / 生成中...' : '即時串流輸出中...'}</span>
            </span>
          )}
        </div>

        <div className="p-4">
          {isWaitingFirstToken && !streamText && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-2.5 py-3 px-3.5 rounded-lg bg-indigo-50/70 border border-indigo-100 text-xs text-indigo-900 font-medium"
            >
              <Loader2 className="w-4 h-4 text-indigo-600 animate-spin shrink-0" />
              <span>思考中 / 生成中... 正在根據精簡庫存摘要與近期銷售趨勢進行分析，請稍候</span>
            </div>
          )}

          {streamText && (
            <div className="text-xs text-slate-800 leading-relaxed whitespace-pre-wrap font-sans">
              {streamText}
              {isStreaming && (
                <span className="inline-block w-1.5 h-3.5 ml-0.5 align-middle bg-purple-600 animate-pulse" />
              )}
            </div>
          )}

          {errorText && (
            <div className="mt-2 p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{errorText}</span>
            </div>
          )}
        </div>
      </div>
    );
  }
);
AiStreamingOutputPanel.displayName = 'AiStreamingOutputPanel';

export const AiAdvisorView: React.FC<AiAdvisorViewProps> = ({
  products,
  sales,
  onNavigateTab
}) => {
  const [queryInput, setQueryInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [isWaitingFirstToken, setIsWaitingFirstToken] = useState(false);
  const [streamText, setStreamText] = useState('');
  const [errorText, setErrorText] = useState<string | null>(null);
  const [recentQueries, setRecentQueries] = useState<Array<{ text: string }>>([]);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  // Memoize inventory calculations so streaming updates never recompute product filters
  const highValueNeeds = useMemo(
    () => products.filter(p => p.denomination >= 1000 && (p.stockHQ?.books ?? 0) < 40),
    [products]
  );
  const branchStockImbalance = useMemo(
    () => products.filter(p => (p.stockBranchA?.books ?? 0) < 5 || (p.stockBranchB?.books ?? 0) < 5),
    [products]
  );

  const handleStopStream = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsStreaming(false);
    setIsWaitingFirstToken(false);
  }, []);

  const handleRunAiAnalysis = useCallback(
    async (customPrompt?: string) => {
      if (isStreaming) return;
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      const effectiveQuery =
        typeof customPrompt === 'string' && customPrompt.trim()
          ? customPrompt.trim()
          : queryInput.trim() ||
            `請針對目前總店高面額低水位 ${highValueNeeds.length} 款、分店待補貨 ${branchStockImbalance.length} 款進行調撥與採購建議。`;

      setIsStreaming(true);
      setIsWaitingFirstToken(true);
      setStreamText('');
      setErrorText(null);

      const res = await api.streamAiAdvice({
        query: effectiveQuery,
        products,
        sales,
        history: recentQueries,
        signal: controller.signal,
        onFirstToken: () => {
          setIsWaitingFirstToken(false);
        },
        onChunk: (_delta, accumulated) => {
          setStreamText(accumulated);
        }
      });

      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setIsWaitingFirstToken(false);
      setIsStreaming(false);

      if (res.ok) {
        setRecentQueries(prev => [...prev.slice(-2), { text: effectiveQuery.slice(0, 180) }]);
        soundManager.playSuccess();
      } else if (res.error && res.error !== '已取消分析請求') {
        // 若伺服器未設定 GEMINI_API_KEY (503) 或網路離線，平滑退回本地規則引擎分析摘要並保留提示
        const fallback = await api.getAiAdvice(effectiveQuery);
        if (fallback?.analysis && !streamText) {
          setStreamText(fallback.analysis);
        } else {
          setErrorText(res.error);
        }
      }
    },
    [isStreaming, queryInput, highValueNeeds.length, branchStockImbalance.length, products, sales, recentQueries, streamText]
  );

  return (
    <div className="space-y-6">
      {/* AI Advisor Hero Banner */}
      <div className="bg-gradient-to-r from-purple-900 via-indigo-900 to-slate-900 rounded-xl p-5 text-white shadow-md border border-purple-800 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 bg-purple-400 text-slate-950 font-bold rounded text-xs flex items-center gap-1">
                <Sparkles className="w-3.5 h-3.5" />
                <span>AI 智慧決策助理</span>
              </span>
              <span className="text-purple-200 text-xs font-mono">Lottery Smart WMS AI · gemini-2.5-flash Stream</span>
            </div>
            <h2 className="text-lg font-bold">刮刮樂門市配貨與補貨智慧建議</h2>
            <p className="text-xs text-purple-100/80 max-w-2xl leading-relaxed">
              透過全三店銷售速率、面額中獎吸引力與總部庫存水位，即時串流運算最佳調撥配置與台彩下單策略（僅限後台報表分析，與櫃台掃碼／結帳完全隔離）。
            </p>
          </div>

          {isStreaming ? (
            <button
              type="button"
              onClick={handleStopStream}
              className="px-4 py-2 bg-rose-500 hover:bg-rose-400 text-white font-bold rounded-lg text-xs transition shadow-sm flex items-center justify-center gap-1.5 self-start sm:self-auto cursor-pointer"
            >
              <Square className="w-3.5 h-3.5" />
              <span>停止生成</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleRunAiAnalysis()}
              className="px-4 py-2 bg-purple-500 hover:bg-purple-400 text-slate-950 font-bold rounded-lg text-xs transition shadow-sm flex items-center justify-center gap-1.5 self-start sm:self-auto cursor-pointer"
            >
              <Bot className="w-4 h-4" />
              <span>重新執行 AI 診斷</span>
            </button>
          )}
        </div>

        {/* Custom Query Input Bar */}
        <div className="flex flex-col sm:flex-row gap-2 pt-1">
          <input
            type="text"
            value={queryInput}
            onChange={e => setQueryInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !isStreaming) {
                e.preventDefault();
                void handleRunAiAnalysis();
              }
            }}
            placeholder="輸入想詢問的庫存或補貨問題（例如：分析目前高面額缺貨風險與各分店補貨優先順序）..."
            className="flex-1 bg-slate-900/80 border border-purple-700/70 rounded-lg px-3 py-2 text-xs text-white placeholder:text-purple-200/50 focus:outline-none focus:border-purple-400"
          />
          <button
            type="button"
            disabled={isStreaming}
            onClick={() => void handleRunAiAnalysis()}
            className="px-3.5 py-2 bg-indigo-500 hover:bg-indigo-400 disabled:opacity-50 text-white font-bold rounded-lg text-xs transition flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{isStreaming ? '串流生成中...' : '送出串流分析'}</span>
          </button>
        </div>
      </div>

      {/* Memoized Streaming AI Output Display Block */}
      <AiStreamingOutputPanel
        isStreaming={isStreaming}
        isWaitingFirstToken={isWaitingFirstToken}
        streamText={streamText}
        errorText={errorText}
        activeModel="gemini-2.5-flash"
      />

      {/* AI Strategy Insights Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        {/* Insight 1: 總店高面額補貨建議 */}
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs space-y-3">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <div className="flex items-center gap-2">
              <Truck className="w-4 h-4 text-purple-600" />
              <h3 className="font-bold text-xs text-slate-900">總店採購進貨建議 (台彩下單)</h3>
            </div>
            <span className="px-1.5 py-0.5 bg-rose-100 text-rose-800 text-[10px] font-bold rounded">
              高優先級 ({highValueNeeds.length} 款需留意)
            </span>
          </div>

          <p className="text-xs text-slate-600 leading-relaxed">
            春節即將來臨，高面額 <strong>NT$ 2,000「2,000萬超級紅包」</strong> 與 <strong>NT$ 1,000「1,200萬大吉利」</strong> 銷售速度提升 300%。
          </p>

          <div className="p-3 bg-purple-50 border border-purple-200 rounded-lg text-xs space-y-1">
            <div className="font-bold text-purple-900">建議總店追加採購：</div>
            <ul className="list-disc list-inside text-purple-800 space-y-0.5 text-[11px]">
              <li>【$2000】2,000萬超級紅包：建議下單 <strong>50 本</strong></li>
              <li>【$1000】1,200萬大吉利：建議下單 <strong>30 本</strong></li>
            </ul>
          </div>

          <button
            type="button"
            onClick={() => onNavigateTab('purchases')}
            className="w-full py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold transition flex items-center justify-center gap-1 cursor-pointer"
          >
            <span>直接前往總店採購下單 &rarr;</span>
          </button>
        </div>

        {/* Insight 2: 分店調撥配置建議 */}
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs space-y-3">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <div className="flex items-center gap-2">
              <ArrowLeftRight className="w-4 h-4 text-blue-600" />
              <h3 className="font-bold text-xs text-slate-900">三店庫存動態調撥建議</h3>
            </div>
            <span className="px-1.5 py-0.5 bg-blue-100 text-blue-800 text-[10px] font-bold rounded">
              待補水位 ({branchStockImbalance.length} 款)
            </span>
          </div>

          <p className="text-xs text-slate-600 leading-relaxed">
            <strong>分店 1</strong> 對 <strong>$500「金龍報喜」</strong> 需求大；<strong>分店 2</strong> 喜好 <strong>$200「百萬年終獎金」</strong>。
          </p>

          <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg text-xs space-y-1">
            <div className="font-bold text-blue-900">建議總店立即配發：</div>
            <ul className="list-disc list-inside text-blue-800 space-y-0.5 text-[11px]">
              <li>配發至 <strong>分店 1</strong>：$500 券 15 本</li>
              <li>配發至 <strong>分店 2</strong>：$200 券 20 本</li>
            </ul>
          </div>

          <div className="w-full py-2 bg-slate-100 text-slate-500 rounded-lg text-xs font-bold text-center">調撥功能目前未開放</div>
        </div>

        {/* Insight 3: 佣金利潤與中獎吸引力分析 */}
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs space-y-3">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-emerald-600" />
              <h3 className="font-bold text-xs text-slate-900">面額獲利與佣金最佳化</h3>
            </div>
            <span className="px-1.5 py-0.5 bg-emerald-100 text-emerald-800 text-[10px] font-bold rounded">
              獲利 10%
            </span>
          </div>

          <p className="text-xs text-slate-600 leading-relaxed">
            彩券行利潤來自 10% 批售利差。高面額（$1000、$2000）單本利潤達 NT$ 3,600 ~ 3,800，應擺放於門市最顯眼展示位置。
          </p>

          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs space-y-1">
            <div className="font-bold text-emerald-900">陳列與行銷建議：</div>
            <p className="text-emerald-800 text-[11px]">
              門市櫃台建議採用雙排透明壓克力展示盒，將 100% 中獎率與 2000 萬頭獎彩券置於第一視線區。
            </p>
          </div>

          <button
            type="button"
            onClick={() => onNavigateTab('sales')}
            className="w-full py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold transition flex items-center justify-center gap-1 cursor-pointer"
          >
            <span>查看門市銷售狀況 &rarr;</span>
          </button>
        </div>
      </div>
    </div>
  );
};
