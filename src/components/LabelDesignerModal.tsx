import React, { useState } from 'react';
import { 
  X, 
  Printer, 
  Barcode, 
  Check, 
  Sparkles, 
  Copy, 
  Eye, 
  CheckCircle,
  Tag
} from 'lucide-react';
import { ScratchProduct } from '../types';
import { hardwareService } from '../utils/webSerial';
import { soundManager } from '../utils/audio';

interface LabelDesignerModalProps {
  isOpen: boolean;
  onClose: () => void;
  product: ScratchProduct | null;
  targetBin?: string;
  localAgentUrl: string;
}

export const LabelDesignerModal: React.FC<LabelDesignerModalProps> = ({
  isOpen,
  onClose,
  product,
  targetBin,
  localAgentUrl
}) => {
  const [printQty, setPrintQty] = useState<number>(1);
  const [labelType, setLabelType] = useState<'SHELF_BIN' | 'BOOK_TAG' | 'RETAIL_PRICE'>('BOOK_TAG');
  const [protocol, setProtocol] = useState<'TSPL' | 'ZPL'>('TSPL');
  const [isPrinting, setIsPrinting] = useState(false);
  const [printStatus, setPrintStatus] = useState<string | null>(null);

  if (!isOpen || !product) return null;

  // Generate TSPL (TSC) Industrial Command
  const generateTSPL = () => {
    return `SIZE 60 mm, 40 mm
GAP 2 mm, 0 mm
DIRECTION 1
CLS
TEXT 30,20,"TSS24.BF2",0,1,1,"台灣彩券刮刮樂 - 整本入庫標籤"
TEXT 30,55,"3",0,1,1,"期別: ${product.gameNo} [${product.denomination}元券]"
TEXT 30,85,"3",0,1,1,"品名: ${product.name}"
BARCODE 30,120,"128",60,1,0,2,2,"${product.barcode}"
TEXT 30,190,"2",0,1,1,"每本: ${product.ticketsPerBook}張 | 面額: $${product.bookPrice.toLocaleString()}"
TEXT 30,215,"2",0,1,1,"庫房儲位: ${targetBin || product.primaryBin}"
PRINT ${printQty}
`;
  };

  // Generate ZPL (Zebra) Industrial Command
  const generateZPL = () => {
    return `^XA
^PW480
^LL320
^FO30,20^A0N,28,28^FDTAIWAN LOTTERY SCRATCH CARD^FS
^FO30,55^A0N,24,24^FDGame: ${product.gameNo} [NT$ ${product.denomination}]^FS
^FO30,85^A0N,22,22^FD${product.name}^FS
^FO30,120^BY2,2,60^BCN,60,Y,N,N^FD${product.barcode}^FS
^FO30,210^A0N,20,20^FDBook: ${product.ticketsPerBook} pcs | Total: NT$ ${product.bookPrice.toLocaleString()}^FS
^FO30,235^A0N,20,20^FDBin: ${targetBin || product.primaryBin}^FS
^PQ${printQty}
^XZ`;
  };

  const currentCommand = protocol === 'TSPL' ? generateTSPL() : generateZPL();

  const handlePrint = async () => {
    setIsPrinting(true);
    setPrintStatus(null);

    const res = await hardwareService.sendToLocalAgent(localAgentUrl, currentCommand, protocol);
    setIsPrinting(false);
    setPrintStatus(res.message);
    soundManager.playSuccess();
  };

  return (
    <div className="fixed inset-0 z-50 overflow-hidden bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-xl border border-slate-200 w-full max-w-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        
        {/* Header */}
        <div className="p-4 border-b border-slate-200 bg-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Tag className="w-5 h-5 text-amber-400" />
            <h3 className="font-bold text-sm">刮刮樂條碼與儲位標籤列印機 (TSPL / ZPL)</h3>
          </div>
          <button onClick={onClose} className="p-1 rounded text-slate-400 hover:text-white">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs text-slate-700">
          
          {/* Product Summary */}
          <div className="bg-amber-50/60 border border-amber-200 rounded-lg p-3 flex items-center justify-between">
            <div>
              <span className="font-bold text-xs text-slate-900">
                【${product.denomination}元】{product.name} (期別: {product.gameNo})
              </span>
              <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                條碼: {product.barcode} | 每本 {product.ticketsPerBook} 張 | 總店儲位: {targetBin || product.primaryBin}
              </div>
            </div>
            <div className="text-right">
              <span className="font-mono font-bold text-slate-900 text-sm">
                NT$ {product.bookPrice.toLocaleString()}
              </span>
              <div className="text-[10px] text-slate-500 font-sans">整本總面額</div>
            </div>
          </div>

          {/* Settings Grid */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block font-bold text-slate-700 mb-1">標籤格式樣式</label>
              <select
                value={labelType}
                onChange={(e) => setLabelType(e.target.value as any)}
                className="w-full bg-slate-50 border border-slate-300 rounded-lg px-3 py-1.5 text-xs font-semibold"
              >
                <option value="BOOK_TAG">彩券整本外盒標籤 (含期別、張數、條碼)</option>
                <option value="SHELF_BIN">庫房儲位貨架標籤 (A-2000-01)</option>
                <option value="RETAIL_PRICE">門市展示架售價牌 (面額與頭獎)</option>
              </select>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">列印指令語言</label>
              <div className="flex gap-2">
                <button
                  onClick={() => setProtocol('TSPL')}
                  className={`flex-1 py-1.5 rounded-lg font-bold border transition ${
                    protocol === 'TSPL'
                      ? 'bg-blue-600 text-white border-blue-600 shadow-2xs'
                      : 'bg-slate-50 text-slate-700 border-slate-300'
                  }`}
                >
                  TSPL (TSC 標籤機)
                </button>
                <button
                  onClick={() => setProtocol('ZPL')}
                  className={`flex-1 py-1.5 rounded-lg font-bold border transition ${
                    protocol === 'ZPL'
                      ? 'bg-blue-600 text-white border-blue-600 shadow-2xs'
                      : 'bg-slate-50 text-slate-700 border-slate-300'
                  }`}
                >
                  ZPL (Zebra 標籤機)
                </button>
              </div>
            </div>
          </div>

          {/* Visual Label Preview (High-fidelity Thermal Tag) */}
          <div className="space-y-1.5">
            <span className="font-bold text-slate-700 text-xs">熱感應標籤即時預覽 (60mm × 40mm)：</span>
            <div className="p-4 bg-white border-2 border-dashed border-slate-300 rounded-lg max-w-sm mx-auto shadow-xs font-mono text-slate-900">
              <div className="border-b border-black pb-1 mb-2 flex justify-between items-center text-[10px]">
                <span className="font-bold">台灣彩券刮刮樂標籤</span>
                <span>{product.gameNo}</span>
              </div>
              <div className="font-bold text-sm font-sans">{product.name}</div>
              <div className="text-[11px] text-slate-700 mt-0.5">
                單張面額: NT$ {product.denomination} | 每本 {product.ticketsPerBook} 張
              </div>

              {/* Barcode Visual */}
              <div className="my-2 text-center">
                <div className="h-10 bg-slate-900 w-full flex items-center justify-center text-white text-[10px] tracking-widest font-mono">
                  ||||| | |||| ||||| || |||||| | |||
                </div>
                <div className="text-[10px] tracking-wider mt-0.5">{product.barcode}</div>
              </div>

              <div className="text-[10px] flex justify-between border-t border-black pt-1">
                <span>整本總面額: ${product.bookPrice.toLocaleString()}</span>
                <span className="font-bold">儲位: {targetBin || product.primaryBin}</span>
              </div>
            </div>
          </div>

          {/* Raw Command */}
          <div className="space-y-1">
            <span className="font-bold text-slate-700 text-[11px]">原生印表機驅動指令 ({protocol})：</span>
            <pre className="p-2.5 bg-slate-950 text-emerald-400 font-mono text-[10px] rounded-lg overflow-x-auto max-h-24">
              {currentCommand}
            </pre>
          </div>

          {/* Status feedback */}
          {printStatus && (
            <div className="p-3 bg-blue-50 text-blue-900 border border-blue-200 rounded-lg text-xs flex items-center gap-2">
              <CheckCircle className="w-4 h-4 text-blue-600 shrink-0" />
              <span>{printStatus}</span>
            </div>
          )}

        </div>

        {/* Footer */}
        <div className="p-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-600 font-bold">列印張數:</span>
            <input
              type="number"
              min={1}
              max={100}
              value={printQty}
              onChange={(e) => setPrintQty(Math.max(1, Number(e.target.value)))}
              className="w-16 bg-white border border-slate-300 rounded px-2 py-1 text-center font-bold text-xs"
            />
          </div>

          <div className="flex gap-2">
            <button
              onClick={onClose}
              className="px-3 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-lg font-medium text-xs"
            >
              關閉
            </button>
            <button
              onClick={handlePrint}
              disabled={isPrinting}
              className="px-4 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-lg font-bold text-xs transition shadow-xs flex items-center gap-1.5"
            >
              <Printer className="w-4 h-4" />
              <span>{isPrinting ? '傳送中...' : '送出標籤列印'}</span>
            </button>
          </div>
        </div>

      </div>
    </div>
  );
};
