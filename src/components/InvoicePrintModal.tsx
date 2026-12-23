import React, { useState } from 'react';
import { 
  X, 
  Printer, 
  Receipt, 
  CheckCircle, 
  QrCode 
} from 'lucide-react';
import { ScratchSale } from '../types';
import { hardwareService } from '../utils/webSerial';
import { soundManager } from '../utils/audio';
import { formatTaipeiDateTime } from '../utils/taipeiTime';

interface InvoicePrintModalProps {
  isOpen: boolean;
  onClose: () => void;
  sale: ScratchSale | null;
  localAgentUrl: string;
}

export const InvoicePrintModal: React.FC<InvoicePrintModalProps> = ({
  isOpen,
  onClose,
  sale,
  localAgentUrl
}) => {
  const [isPrinting, setIsPrinting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  if (!isOpen || !sale) return null;

  const handlePrintThermalInvoice = async () => {
    setIsPrinting(true);
    setStatusMsg(null);

    // ESC/POS Thermal Invoice Command Simulation
    const rawEscPos = `\x1B\x40
\x1B\x61\x01
台灣彩券行 - 電子發票證明聯
\x1B\x61\x00
發票號碼: ${sale.invoiceNumber}
開立時間: ${formatTaipeiDateTime(sale.saleDate, false)}
門市: ${sale.storeId === 'HQ' ? '總店' : sale.storeId === 'BRANCH_C' ? '彰化店' : sale.storeId === 'BRANCH_A' ? '朝富店' : '溪南店'}
收銀員: ${sale.cashier}
--------------------------------
${(Array.isArray(sale.items) ? sale.items : []).map(i => `${i.name} x${i.qty}   $${i.totalAmount}`).join('\n')}
--------------------------------
總計金額: NT$ ${Number(sale.totalAmount || 0).toLocaleString()}
付款方式: ${(sale.paymentMethod || 'cash').toUpperCase()}
\x1D\x56\x41\x00
`;

    const res = await hardwareService.sendToLocalAgent(localAgentUrl, rawEscPos, 'ESC_POS');
    setIsPrinting(false);
    setStatusMsg(res.message);
    soundManager.playSuccess();
  };

  return (
    <div className="fixed inset-0 z-50 overflow-hidden bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-xl border border-slate-200 w-full max-w-md shadow-2xl overflow-hidden flex flex-col">
        
        {/* Header */}
        <div className="p-4 border-b border-slate-200 bg-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Receipt className="w-5 h-5 text-emerald-400" />
            <h3 className="font-bold text-sm">電子發票與銷貨證明聯 (ESC/POS)</h3>
          </div>
          <button onClick={onClose} className="p-1 rounded text-slate-400 hover:text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body: Thermal Invoice Mockup */}
        <div className="p-5 space-y-4 text-xs text-slate-700">
          
          <div className="bg-slate-50 border border-slate-200 p-5 rounded-lg font-mono text-slate-900 shadow-inner max-w-xs mx-auto space-y-2">
            <div className="text-center border-b border-dashed border-slate-300 pb-2">
              <div className="font-bold text-sm">台灣彩券行</div>
              <div className="text-[10px] text-slate-500">電子發票證明聯 (57mm 熱感紙)</div>
              <div className="font-bold text-sm text-blue-700 mt-1">{sale.invoiceNumber}</div>
              <div className="text-[10px] text-slate-500">{formatTaipeiDateTime(sale.saleDate, false)}</div>
            </div>

            <div className="text-[11px] space-y-1">
              <div>門市：{sale.storeId === 'HQ' ? '總店' : sale.storeId === 'BRANCH_C' ? '彰化店' : sale.storeId === 'BRANCH_A' ? '朝富店' : '溪南店'}</div>
              <div>收銀：{sale.cashier}</div>
              <div>單號：{sale.saleNo}</div>
            </div>

            <div className="border-t border-b border-dashed border-slate-300 py-2 space-y-1 text-[11px]">
              {(Array.isArray(sale.items) ? sale.items : []).map((it, idx) => (
                <div key={idx} className="flex justify-between">
                  <span className="truncate pr-1">【${it.denomination}】{it.name} x{it.qty}</span>
                  <span className="font-bold shrink-0">${it.totalAmount}</span>
                </div>
              ))}
            </div>

            <div className="space-y-1 text-[11px]">
              <div className="flex justify-between font-bold text-sm">
                <span>應收總計：</span>
                <span className="text-emerald-700">NT$ {Number(sale.totalAmount || 0).toLocaleString()}</span>
              </div>
              <div className="flex justify-between text-slate-700 text-xs font-mono">
                <span>實收現金：</span>
                <span className="font-bold">NT$ {Number(sale.cashReceived !== undefined ? sale.cashReceived : sale.totalAmount || 0).toLocaleString()}</span>
              </div>
              <div className="flex justify-between text-rose-600 text-xs font-mono">
                <span>找零金額：</span>
                <span className="font-bold">NT$ {Number(sale.changeAmount !== undefined ? sale.changeAmount : 0).toLocaleString()}</span>
              </div>
              <div className="flex justify-between text-slate-500 text-[10px]">
                <span>付款方式：</span>
                <span>{(sale.paymentMethod || 'cash').toUpperCase()}</span>
              </div>
            </div>

            <div className="pt-2 text-center text-[10px] text-slate-400 border-t border-dashed border-slate-300">
              *** 祝您幸運中大獎！***
            </div>
          </div>

          {statusMsg && (
            <div className="p-2.5 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded text-xs flex items-center gap-2">
              <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{statusMsg}</span>
            </div>
          )}

        </div>

        {/* Footer */}
        <div className="p-4 border-t border-slate-200 bg-slate-50 flex justify-end gap-2 text-xs">
          <button
            onClick={onClose}
            className="px-3 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-lg font-medium"
          >
            關閉
          </button>
          <button
            onClick={handlePrintThermalInvoice}
            disabled={isPrinting}
            className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg font-bold transition shadow-xs flex items-center gap-1.5"
          >
            <Printer className="w-4 h-4" />
            <span>{isPrinting ? '列印中...' : '熱感應列印發票'}</span>
          </button>
        </div>

      </div>
    </div>
  );
};
