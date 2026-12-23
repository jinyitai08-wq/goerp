import React, { useEffect, useRef } from 'react';
import { 
  Delete, 
  RotateCcw, 
  Check, 
  Coins, 
  Keyboard, 
  ArrowRight,
  Calculator,
  Zap
} from 'lucide-react';

interface PosNumericKeypadProps {
  totalAmount: number;                     // 銷售金額 (應收 - 對應入庫彩券資料金額)
  cashReceived: number | '';               // 實收金額 (收 - 預設對應入庫彩券應收金額)
  onChangeCashReceived: (val: number | '') => void;
  onConfirmCheckout: () => void;
  isCheckingOut: boolean;
  disabled?: boolean;
  matchedInboundLabel?: string;            // 已匹配之入庫彩券期別與單據資訊
}

export const PosNumericKeypad: React.FC<PosNumericKeypadProps> = ({
  totalAmount,
  cashReceived,
  onChangeCashReceived,
  onConfirmCheckout,
  isCheckingOut,
  disabled = false,
  matchedInboundLabel
}) => {
  const effectiveCashReceived = cashReceived === '' && totalAmount > 0 ? totalAmount : cashReceived;
  const currentValStr = cashReceived === '' ? '' : cashReceived.toString();
  const inputRef = useRef<HTMLInputElement>(null);

  // 計算找零 (實收預設對應入庫彩券資料金額)
  const receivedNum = typeof effectiveCashReceived === 'number' ? effectiveCashReceived : 0;
  const isSufficient = receivedNum >= totalAmount;
  const changeDue = typeof effectiveCashReceived === 'number' && isSufficient ? receivedNum - totalAmount : 0;
  const shortageAmount = typeof effectiveCashReceived === 'number' && !isSufficient ? totalAmount - receivedNum : 0;

  // 數字鍵處理 (限制最高 6 位數現金，杜絕 7~24 碼條碼誤入實收現金欄)
  const handleDigitClick = (digit: string) => {
    if (disabled) return;
    if (digit === '.') {
      // 台彩彩券均為整數，若有點則忽略
      return;
    }
    if (digit === '00') {
      if (currentValStr === '' || currentValStr === '0') return;
      const nextStr = currentValStr + '00';
      if (nextStr.length <= 6) {
        onChangeCashReceived(parseInt(nextStr, 10) || 0);
      }
      return;
    }

    if (currentValStr === '' || currentValStr === '0') {
      onChangeCashReceived(parseInt(digit, 10) || 0);
    } else {
      const nextStr = currentValStr + digit;
      if (nextStr.length <= 6) {
        onChangeCashReceived(parseInt(nextStr, 10) || 0);
      }
    }
  };

  // 倒退鍵
  const handleBackspace = () => {
    if (disabled || currentValStr === '') return;
    if (currentValStr.length <= 1) {
      onChangeCashReceived('');
    } else {
      onChangeCashReceived(parseInt(currentValStr.slice(0, -1), 10) || 0);
    }
  };

  // 清除鍵
  // 清除鍵：回到「自動 = 應收」狀態，下一個數字從頭輸入
  const handleClear = () => {
    if (disabled) return;
    onChangeCashReceived('');
  };

  // 剛好實收：同樣回到「自動 = 應收」，避免之後再按數字時接在總額後面
  const handleExact = () => {
    if (disabled) return;
    onChangeCashReceived('');
  };

  // 快捷面額設定
  const handlePreset = (amount: number) => {
    if (disabled) return;
    onChangeCashReceived(amount);
  };

  // 累加面額 (例如收兩張五百)
  const handleAddAmount = (addVal: number) => {
    if (disabled) return;
    const current = typeof effectiveCashReceived === 'number' ? effectiveCashReceived : 0;
    onChangeCashReceived(current + addVal);
  };

  return (
    <div className="bg-slate-900 text-white rounded-2xl p-3 sm:p-3.5 border border-slate-800 shadow-md space-y-3">
      {matchedInboundLabel && (
        <div className="px-2.5 py-1.5 rounded-xl bg-emerald-950/70 border border-emerald-500/40 text-[11px] text-emerald-200 flex items-center justify-between gap-2 font-mono">
          <span className="truncate">✅ 入庫彩券金額對應：{matchedInboundLabel}</span>
          <span className="font-bold text-amber-300 shrink-0">NT$ {totalAmount.toLocaleString()}</span>
        </div>
      )}
      
      {/* 頂部三重要金額即時對比卡片 (銷售金額500 收1000 找零500) */}
      <div className="grid grid-cols-3 gap-2 text-center">
        
        {/* 1. 銷售金額 (應收) */}
        <div className="bg-slate-800/90 p-2 rounded-xl border border-slate-700/80 flex flex-col justify-between">
          <div className="text-[10px] text-slate-400 font-bold flex items-center justify-center gap-1">
            <span>入庫彩券金額</span>
            <span className="text-[9px] text-slate-500">(應收)</span>
          </div>
          <div className="text-sm sm:text-base font-black font-mono text-amber-400 mt-1 truncate">
            NT$ {totalAmount.toLocaleString()}
          </div>
        </div>

        {/* 2. 實收金額 (收 - 自動對應入庫彩券金額，不直接顯示條碼) */}
        <div className="bg-blue-950/80 p-2 rounded-xl border-2 border-blue-500/80 flex flex-col justify-between shadow-xs relative">
          <div className="text-[10px] text-blue-300 font-bold flex items-center justify-center gap-1">
            <Coins className="w-3 h-3 text-blue-400" />
            <span>實收現金</span>
            <span className="text-[9px] text-blue-400">(收)</span>
          </div>
          <div className="text-base sm:text-lg font-black font-mono text-white mt-0.5 truncate tracking-tight">
            {effectiveCashReceived === '' ? (
              <span className="text-slate-500 font-normal text-xs">NT$ 0</span>
            ) : (
              `NT$ ${effectiveCashReceived.toLocaleString()}`
            )}
          </div>
          {/* 外接鍵盤支援小標示 */}
          <span className="absolute -top-2 right-1 px-1.5 py-0.2 bg-blue-600 text-white text-[8px] font-mono rounded-full font-bold shadow-xs flex items-center gap-0.5">
            <Keyboard className="w-2.5 h-2.5" />
            對應彩券金額
          </span>
        </div>

        {/* 3. 找零金額 (找零) */}
        <div className={`p-2 rounded-xl border flex flex-col justify-between transition-colors ${
          typeof effectiveCashReceived === 'number' && !isSufficient && totalAmount > 0
            ? 'bg-rose-950/80 border-rose-600 text-rose-300'
            : typeof effectiveCashReceived === 'number' && isSufficient && totalAmount > 0
              ? 'bg-emerald-950/80 border-emerald-500 text-emerald-300'
              : 'bg-slate-800/90 border-slate-700 text-slate-400'
        }`}>
          <div className="text-[10px] font-bold flex items-center justify-center gap-1">
            <span>{typeof effectiveCashReceived === 'number' && !isSufficient && totalAmount > 0 ? '尚欠金額' : '找零金額'}</span>
            <span className="text-[9px] opacity-75">(找零)</span>
          </div>
          <div className={`text-sm sm:text-base font-black font-mono mt-1 truncate ${
            typeof effectiveCashReceived === 'number' && !isSufficient && totalAmount > 0
              ? 'text-rose-400 animate-pulse'
              : typeof effectiveCashReceived === 'number' && isSufficient && totalAmount > 0
                ? 'text-emerald-400'
                : 'text-slate-400'
          }`}>
            {typeof effectiveCashReceived === 'number' && !isSufficient && totalAmount > 0 ? (
              `-NT$ ${shortageAmount.toLocaleString()}`
            ) : (
              `NT$ ${changeDue.toLocaleString()}`
            )}
          </div>
        </div>

      </div>

      {/* 快捷面額快選按鈕 (台彩常用紙鈔面額) */}
      <div className="flex flex-wrap items-center gap-1 text-xs">
        <button
          type="button"
          onClick={handleExact}
          disabled={disabled || totalAmount === 0}
          className="px-2 py-1 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-bold rounded-lg text-[11px] transition active:scale-95 cursor-pointer flex items-center gap-1 shadow-2xs"
          title="實收等於應收金額 (外接鍵盤快捷鍵 F8)"
        >
          <Check className="w-3 h-3" />
          <span>剛好實收</span>
        </button>

        {[100, 200, 500, 1000, 2000].map(amt => (
          <button
            key={amt}
            type="button"
            onClick={() => handlePreset(amt)}
            disabled={disabled}
            className={`px-2 py-1 rounded-lg text-[11px] font-mono font-bold transition cursor-pointer active:scale-95 ${
              cashReceived === amt 
                ? 'bg-blue-600 text-white shadow-xs' 
                : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
            }`}
          >
            ${amt}
          </button>
        ))}

        <div className="ml-auto flex items-center gap-1">
          {[100, 500, 1000].map(amt => (
            <button
              key={'add-' + amt}
              type="button"
              onClick={() => handleAddAmount(amt)}
              disabled={disabled}
              className="px-1.5 py-1 bg-slate-800/90 hover:bg-slate-700 text-amber-300 border border-slate-700 rounded-lg text-[10px] font-mono font-bold transition cursor-pointer active:scale-95"
              title={`實收累加 +$${amt}`}
            >
              +${amt}
            </button>
          ))}
        </div>
      </div>

      {/* 實體外接小鍵盤配置 (4x4 佈局：7 8 9 C / 4 5 6 ⌫ / 1 2 3 剛好 / 0 00 . 結帳) */}
      <div className="grid grid-cols-4 gap-1.5 pt-1">
        
        {/* Row 1 */}
        <button
          type="button"
          onClick={() => handleDigitClick('7')}
          disabled={disabled}
          className="h-10 bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono font-black text-base rounded-xl border border-slate-700 transition active:scale-95 cursor-pointer flex items-center justify-center shadow-2xs"
        >
          7
        </button>
        <button
          type="button"
          onClick={() => handleDigitClick('8')}
          disabled={disabled}
          className="h-10 bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono font-black text-base rounded-xl border border-slate-700 transition active:scale-95 cursor-pointer flex items-center justify-center shadow-2xs"
        >
          8
        </button>
        <button
          type="button"
          onClick={() => handleDigitClick('9')}
          disabled={disabled}
          className="h-10 bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono font-black text-base rounded-xl border border-slate-700 transition active:scale-95 cursor-pointer flex items-center justify-center shadow-2xs"
        >
          9
        </button>
        <button
          type="button"
          onClick={handleClear}
          disabled={disabled}
          className="h-10 bg-rose-950/80 hover:bg-rose-900 active:bg-rose-800 text-rose-300 font-mono font-bold text-xs rounded-xl border border-rose-800/80 transition active:scale-95 cursor-pointer flex items-center justify-center gap-1 shadow-2xs"
          title="清除實收金額 (Esc)"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>C</span>
        </button>

        {/* Row 2 */}
        <button
          type="button"
          onClick={() => handleDigitClick('4')}
          disabled={disabled}
          className="h-10 bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono font-black text-base rounded-xl border border-slate-700 transition active:scale-95 cursor-pointer flex items-center justify-center shadow-2xs"
        >
          4
        </button>
        <button
          type="button"
          onClick={() => handleDigitClick('5')}
          disabled={disabled}
          className="h-10 bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono font-black text-base rounded-xl border border-slate-700 transition active:scale-95 cursor-pointer flex items-center justify-center shadow-2xs"
        >
          5
        </button>
        <button
          type="button"
          onClick={() => handleDigitClick('6')}
          disabled={disabled}
          className="h-10 bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono font-black text-base rounded-xl border border-slate-700 transition active:scale-95 cursor-pointer flex items-center justify-center shadow-2xs"
        >
          6
        </button>
        <button
          type="button"
          onClick={handleBackspace}
          disabled={disabled}
          className="h-10 bg-amber-950/80 hover:bg-amber-900 active:bg-amber-800 text-amber-300 font-mono font-bold text-xs rounded-xl border border-amber-800/80 transition active:scale-95 cursor-pointer flex items-center justify-center shadow-2xs"
          title="刪除末位數字 (Backspace)"
        >
          <Delete className="w-4 h-4" />
        </button>

        {/* Row 3 */}
        <button
          type="button"
          onClick={() => handleDigitClick('1')}
          disabled={disabled}
          className="h-10 bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono font-black text-base rounded-xl border border-slate-700 transition active:scale-95 cursor-pointer flex items-center justify-center shadow-2xs"
        >
          1
        </button>
        <button
          type="button"
          onClick={() => handleDigitClick('2')}
          disabled={disabled}
          className="h-10 bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono font-black text-base rounded-xl border border-slate-700 transition active:scale-95 cursor-pointer flex items-center justify-center shadow-2xs"
        >
          2
        </button>
        <button
          type="button"
          onClick={() => handleDigitClick('3')}
          disabled={disabled}
          className="h-10 bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono font-black text-base rounded-xl border border-slate-700 transition active:scale-95 cursor-pointer flex items-center justify-center shadow-2xs"
        >
          3
        </button>
        <button
          type="button"
          onClick={handleExact}
          disabled={disabled || totalAmount === 0}
          className="h-10 bg-blue-900 hover:bg-blue-800 active:bg-blue-700 text-blue-200 font-mono font-bold text-xs rounded-xl border border-blue-700 transition active:scale-95 cursor-pointer flex items-center justify-center shadow-2xs"
          title="剛好實收 (F8)"
        >
          剛好
        </button>

        {/* Row 4 */}
        <button
          type="button"
          onClick={() => handleDigitClick('0')}
          disabled={disabled}
          className="h-10 bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono font-black text-base rounded-xl border border-slate-700 transition active:scale-95 cursor-pointer flex items-center justify-center shadow-2xs"
        >
          0
        </button>
        <button
          type="button"
          onClick={() => handleDigitClick('00')}
          disabled={disabled}
          className="h-10 bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-white font-mono font-black text-sm rounded-xl border border-slate-700 transition active:scale-95 cursor-pointer flex items-center justify-center shadow-2xs"
        >
          00
        </button>
        <button
          type="button"
          onClick={() => {
            // 自動加千元整數
            const cur = typeof effectiveCashReceived === 'number' ? effectiveCashReceived : 0;
            onChangeCashReceived(Math.ceil((cur + 1) / 1000) * 1000);
          }}
          disabled={disabled}
          className="h-10 bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-slate-300 font-mono font-bold text-xs rounded-xl border border-slate-700 transition active:scale-95 cursor-pointer flex items-center justify-center shadow-2xs"
          title="千元進位"
        >
          +1k
        </button>
        <button
          type="button"
          onClick={onConfirmCheckout}
          disabled={disabled || totalAmount === 0 || isCheckingOut}
          className="h-10 bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 disabled:bg-slate-700 disabled:text-slate-500 text-white font-mono font-black text-xs rounded-xl border border-emerald-500 transition active:scale-95 cursor-pointer flex items-center justify-center gap-1 shadow-xs"
          title="結帳 (Enter / 外接小鍵盤 Enter)"
        >
          <Check className="w-3.5 h-3.5" />
          <span>結帳</span>
        </button>

      </div>

      {/* 外接鍵盤快速指示 */}
      <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono pt-1 border-t border-slate-800">
        <div className="flex items-center gap-1 text-blue-400">
          <Keyboard className="w-3 h-3" />
          <span>支援外接實體數字鍵盤 (0-9, Backspace, Enter, F8)</span>
        </div>
        <div className="text-slate-500">
          狀態: <span className="text-emerald-400 font-bold">● 即時計算</span>
        </div>
      </div>

    </div>
  );
};
