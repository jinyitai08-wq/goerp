import React, { useState, useEffect } from 'react';
import { 
  BookOpen, 
  X, 
  Copy, 
  Download, 
  Check, 
  Search, 
  Layers, 
  Barcode, 
  Store, 
  ShieldCheck, 
  CloudCheck, 
  HelpCircle,
  FileText,
  Cpu,
  Bluetooth
} from 'lucide-react';
import { soundManager } from '../utils/audio';
import {
  FT6800_ATTACHMENT_REFERENCE,
  FT6800_DATAMATRIX_SETUP_STEPS,
  DAIDAI_B208BJ_REFERENCE
} from '../utils/webSerial';

export type UserManualSectionKey = 'all' | 'stock' | 'barcode' | 'pos' | 'po_tr' | 'hardware' | 'cloud';

interface UserManualModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialSection?: UserManualSectionKey;
}

export const UserManualModal: React.FC<UserManualModalProps> = ({
  isOpen,
  onClose,
  initialSection = 'all'
}) => {
  const [copied, setCopied] = useState(false);
  const [searchKeyword, setSearchKeyword] = useState('');
  const [activeSection, setActiveSection] = useState<UserManualSectionKey>(initialSection);

  useEffect(() => {
    if (isOpen && initialSection) {
      setActiveSection(initialSection);
    }
  }, [isOpen, initialSection]);

  if (!isOpen) return null;

  const handleCopyMarkdown = () => {
    const markdownContent = document.getElementById('manual-markdown-source')?.innerText || '';
    navigator.clipboard.writeText(markdownContent).then(() => {
      setCopied(true);
      soundManager.playSuccess();
      setTimeout(() => setCopied(false), 2500);
    });
  };

  const handleDownloadMarkdown = () => {
    const markdownContent = document.getElementById('manual-markdown-source')?.innerText || '';
    const blob = new Blob([markdownContent], { type: 'text/markdown;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = '台灣彩券刮刮樂進銷存管理系統_使用說明書.md';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    soundManager.playSuccess();
  };

  const kw = searchKeyword.trim().toLowerCase();
  const matchesFilter = (text: string) => !kw || text.toLowerCase().includes(kw);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-xs animate-in fade-in-50">
      <div className="bg-white w-full max-w-4xl h-[90vh] rounded-2xl shadow-2xl flex flex-col overflow-hidden border border-slate-200">
        
        {/* Header */}
        <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-blue-600 flex items-center justify-center text-white shadow-md">
              <BookOpen className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-bold text-base tracking-wide">系統功能使用說明書</h3>
                <span className="text-[11px] text-blue-300 font-mono font-medium">
                  · Markdown 繁體中文完整手冊
                </span>
              </div>
              <p className="text-xs text-slate-400">
                台灣彩券刮刮樂進銷存管理系統 (Taiwan Scratch Lottery WMS &amp; POS)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleCopyMarkdown}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white rounded-lg text-xs font-medium transition cursor-pointer border border-slate-700 whitespace-nowrap"
              title="複製 Markdown 說明書文字"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? '已複製！' : '複製內文'}</span>
            </button>
            <button
              onClick={handleDownloadMarkdown}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-xs font-bold transition cursor-pointer shadow-xs whitespace-nowrap"
              title="下載 .md 說明書檔案"
            >
              <Download className="w-3.5 h-3.5" />
              <span>下載 .md</span>
            </button>
            <button
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition cursor-pointer ml-1"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Quick Filter Bar */}
        <div className="px-5 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5 overflow-x-auto text-xs">
            <button
              onClick={() => setActiveSection('all')}
              className={`px-2.5 py-1 rounded-lg font-medium transition cursor-pointer whitespace-nowrap ${
                activeSection === 'all' ? 'bg-blue-600 text-white font-bold' : 'bg-white text-slate-600 hover:bg-slate-200/60 border border-slate-200'
              }`}
            >
              全部章節
            </button>
            <button
              onClick={() => setActiveSection('stock')}
              className={`px-2.5 py-1 rounded-lg font-medium transition cursor-pointer whitespace-nowrap ${
                activeSection === 'stock' ? 'bg-blue-600 text-white font-bold' : 'bg-white text-slate-600 hover:bg-slate-200/60 border border-slate-200'
              }`}
            >
              本數與區間盤點
            </button>
            <button
              onClick={() => setActiveSection('barcode')}
              className={`px-2.5 py-1 rounded-lg font-medium transition cursor-pointer whitespace-nowrap ${
                activeSection === 'barcode' ? 'bg-blue-600 text-white font-bold' : 'bg-white text-slate-600 hover:bg-slate-200/60 border border-slate-200'
              }`}
            >
              台彩條碼與面額規則
            </button>
            <button
              onClick={() => setActiveSection('pos')}
              className={`px-2.5 py-1 rounded-lg font-medium transition cursor-pointer whitespace-nowrap ${
                activeSection === 'pos' ? 'bg-blue-600 text-white font-bold' : 'bg-white text-slate-600 hover:bg-slate-200/60 border border-slate-200'
              }`}
            >
              收銀防重刷與結帳
            </button>
            <button
              onClick={() => setActiveSection('po_tr')}
              className={`px-2.5 py-1 rounded-lg font-medium transition cursor-pointer whitespace-nowrap ${
                activeSection === 'po_tr' ? 'bg-blue-600 text-white font-bold' : 'bg-white text-slate-600 hover:bg-slate-200/60 border border-slate-200'
              }`}
            >
              採購入庫與調撥
            </button>
            <button
              onClick={() => setActiveSection('hardware')}
              className={`px-2.5 py-1 rounded-lg font-medium transition cursor-pointer whitespace-nowrap ${
                activeSection === 'hardware' ? 'bg-blue-600 text-white font-bold' : 'bg-white text-slate-600 hover:bg-slate-200/60 border border-slate-200'
              }`}
            >
              合創 FT-6800 與藍牙掃描槍圖解
            </button>
            <button
              onClick={() => setActiveSection('cloud')}
              className={`px-2.5 py-1 rounded-lg font-medium transition cursor-pointer whitespace-nowrap ${
                activeSection === 'cloud' ? 'bg-blue-600 text-white font-bold' : 'bg-white text-slate-600 hover:bg-slate-200/60 border border-slate-200'
              }`}
            >
              雲端同步與FAQ
            </button>
          </div>

          <div className="relative w-48 sm:w-56">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="搜尋說明書內容..."
              value={searchKeyword}
              onChange={(e) => setSearchKeyword(e.target.value)}
              className="w-full pl-8 pr-3 py-1 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:border-blue-500"
            />
          </div>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-8 space-y-6 text-slate-700 leading-relaxed font-sans text-sm">
          
          {/* Section 1: 庫存與區間張號自動檢查盤點 */}
          {(activeSection === 'all' || activeSection === 'stock') && matchesFilter('全體本數 區間張號自動檢查 盤點 缺失彩券區間 管理員簽核密碼') && (
            <section className="bg-blue-50/50 border border-blue-200 p-5 rounded-xl space-y-3">
              <div className="flex items-center gap-2 text-blue-950 font-bold text-base border-b border-blue-200/80 pb-2">
                <Layers className="w-5 h-5 text-blue-600" />
                <span>全體本數即時修改與「區間張號自動檢查」盤點簽核機制</span>
              </div>
              <p className="text-slate-700">
                支援「全體本數動態調整」以及嚴謹的<strong>「區間張號自動檢查」</strong>盤點稽核流程：
              </p>
              <div className="grid sm:grid-cols-2 gap-3 text-xs">
                <div className="bg-white p-3.5 rounded-lg border border-blue-200 space-y-1.5">
                  <div className="font-bold text-blue-900">
                    01. 全體本數與門市分配調整
                  </div>
                  <p className="text-slate-600 leading-normal">
                    直接指定目標全體總本數或調整各門市在庫本數，系統自動試算差額並記錄在庫異動單 (<code>STOCKTAKE_ADJ</code>)。
                  </p>
                </div>
                <div className="bg-white p-3.5 rounded-lg border border-blue-200 space-y-1.5">
                  <div className="font-bold text-blue-900">
                    02. 盤點「區間張號自動檢查」與管理員簽核密碼
                  </div>
                  <p className="text-slate-600 leading-normal">
                    掃描檯面彩券<strong>起始張號 ～ 結束張號</strong>（或剩餘首尾張號），系統自動核對系統庫存與銷售紀錄；若不符將<strong>強制阻擋</strong>、紅字列出<strong>缺失的彩券區間</strong>，並要求輸入<strong>管理員簽核密碼</strong>始可放行。
                  </p>
                </div>
              </div>
              <div className="text-xs text-slate-600 bg-white/80 p-2.5 rounded-lg border border-blue-100 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>
                  所有盤差調整與管理員密碼簽核紀錄均寫入不可竄改之 5 年保存審計日誌。
                </span>
              </div>
            </section>
          )}

          {/* Section 2: 條碼規則 */}
          {(activeSection === 'all' || activeSection === 'barcode') && matchesFilter('台灣彩券官方條碼格式 面額張數 2000 1000 500') && (
            <section className="border border-slate-200 p-5 rounded-xl space-y-3 bg-white">
              <div className="flex items-center gap-2 text-slate-900 font-bold text-base border-b border-slate-100 pb-2">
                <Barcode className="w-5 h-5 text-indigo-600" />
                <span>台灣彩券官方條碼格式與面額張數規則</span>
              </div>
              <ul className="list-disc pl-5 space-y-1 text-slate-600 text-xs sm:text-sm">
                <li><strong>標準格式</strong>：<code>前6碼本號-後3碼張號</code>（例如：<code>082401-001</code>、<code>039192-036</code>）。前4碼為彩券期數，第5~6碼為本號，後3碼為單張券號。</li>
                <li><strong>連續 9~10 碼自動辨識</strong>：例如輸入 <code>082401001</code> 或 <code>0019188086</code>，系統自動解析格式化為標準本號與張號。</li>
                <li><strong>$2,000 元刮刮樂</strong>：每本 19 張（售價 $38,000），包含特例號段 024~049 辨識支援。</li>
                <li><strong>$1,000 元刮刮樂</strong>：每本 25 張（售價 $25,000）。</li>
                <li><strong>$500 元刮刮樂</strong>：每本 50 張（售價 $25,000）。</li>
                <li><strong>$100~$300 元刮刮樂</strong>：每本 100 張。</li>
              </ul>
            </section>
          )}

          {/* Section 3: POS 即時重複條碼檢查 */}
          {(activeSection === 'all' || activeSection === 'pos') && matchesFilter('門市收銀 POS 即時重複條碼檢查 已售出 紅字告警音 連號區間') && (
            <section className="border border-slate-200 p-5 rounded-xl space-y-3 bg-white">
              <div className="flex items-center gap-2 text-slate-900 font-bold text-base border-b border-slate-100 pb-2">
                <Store className="w-5 h-5 text-emerald-600" />
                <span>門市收銀 POS 零售結帳與「即時重複條碼檢查」防呆</span>
              </div>
              <div className="text-xs sm:text-sm text-slate-600 space-y-2">
                <p>1. <strong>即時重複條碼與已售出攔截</strong>：新增交易掃描或輸入條碼時，系統即時檢查是否已在購物車或處於「已售出 (<code>SOLD</code>) / 已售罄」狀態；一旦命中立即<strong>強制攔截</strong>、觸發<strong>專屬高分貝告警音</strong>並彈出<strong>紅字告警視窗</strong>（顯示原售出單號、時間與門市）。</p>
                <p>2. <strong>單張 / 連號區間快刷 / 整本銷售</strong>：支援掃描「起始張號 ～ 結束張號」自動展開連號張數與總金額，區間內任一張若為已售出狀態亦會即時阻擋。</p>
                <p>3. <strong>混刷與兌獎折抵結帳</strong>：支援單筆交易同時混刷不同期別刮刮樂、一般商品及中獎金額折抵，結帳即時扣庫。</p>
              </div>
            </section>
          )}

          {/* Section 4: PO & TR */}
          {(activeSection === 'all' || activeSection === 'po_tr') && matchesFilter('採購入庫 PO 調撥配發 TR 防重複入庫') && (
            <section className="border border-slate-200 p-5 rounded-xl space-y-3 bg-white">
              <div className="flex items-center gap-2 text-slate-900 font-bold text-base border-b border-slate-100 pb-2">
                <FileText className="w-5 h-5 text-amber-600" />
                <span>採購入庫 (PO) 與多門市調撥配發 (TR)</span>
              </div>
              <div className="text-xs sm:text-sm text-slate-600 space-y-2">
                <p><strong>採購入庫</strong>：掃描本號自動展開整本起訖張號並防重複入庫，確認後入庫指定門市。</p>
                <p><strong>門市調撥</strong>：經過「調出確認 → 在途庫存 → 接收店點收確認」三階段，點收完成前在途序號禁止於 POS 銷售。</p>
              </div>
            </section>
          )}

          {/* Section 5: 合創 FT-6800 與藍牙掃描槍圖解說明 (由主系統移入說明書保存，不在主畫面顯示) */}
          {(activeSection === 'all' || activeSection === 'hardware') && matchesFilter('合創 F6800 FT-6800 硬體中心 DataMatrix 039192-036 DaiDai B208BJ 藍牙 BLE SCAN 設定三步驟') && (
            <section className="border border-slate-200 p-5 rounded-xl space-y-5 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2 text-slate-900 font-bold text-base">
                  <Cpu className="w-5 h-5 text-indigo-600" />
                  <span>合創 FT-6800 二維條碼機與 DaiDai B208BJ 藍牙掃描槍設定圖解</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={DAIDAI_B208BJ_REFERENCE.manualPdfUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-1 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-bold transition whitespace-nowrap"
                  >
                    B208BJ 藍牙說明書 PDF
                  </a>
                  <a
                    href={FT6800_ATTACHMENT_REFERENCE.setupManualPdfUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-1 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold transition whitespace-nowrap"
                  >
                    FT-6800 設定條碼 PDF
                  </a>
                </div>
              </div>

              <p className="text-xs text-slate-600 leading-relaxed">
                本系統已內建全網頁高速條碼監聽（&lt;50ms 晶片速率識別與中文輸入法防吞字保護），插上 USB 掃描機或配對藍牙掃描槍即可直接作業。以下硬體設定圖解與台彩實拍票面資料統一收納於本說明書供查閱：
              </p>

              {/* 附件圖解 1 & 2：原系統硬體中心與 FT-6800 DataMatrix 實拍票面設定圖 */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="border border-slate-200 rounded-xl p-4 bg-slate-50 space-y-3">
                  <div className="text-xs font-bold text-slate-900">
                    01. FT-6800 對應台彩刮刮樂 DataMatrix 實拍票面 ({FT6800_ATTACHMENT_REFERENCE.rawBarcode})
                  </div>
                  <div className="rounded-xl overflow-hidden border border-slate-200 bg-slate-950 p-2">
                    <img
                      src={FT6800_ATTACHMENT_REFERENCE.ticketImageUrl}
                      alt="FT-6800 DataMatrix 039192-036 實拍票面"
                      referrerPolicy="no-referrer"
                      className="w-full h-36 object-cover rounded-lg"
                    />
                  </div>
                  <div className="space-y-1.5 text-xs font-mono tabular-nums">
                    <div className="flex justify-between py-1 border-b border-slate-200">
                      <span className="font-sans text-slate-500">完整條碼字串</span>
                      <span className="font-bold text-indigo-700">{FT6800_ATTACHMENT_REFERENCE.rawBarcode}</span>
                    </div>
                    <div className="flex justify-between py-1 border-b border-slate-200">
                      <span className="font-sans text-slate-500">期別 (Game) / 本號 (Book)</span>
                      <span className="font-bold text-slate-900">{FT6800_ATTACHMENT_REFERENCE.gameNo} / {FT6800_ATTACHMENT_REFERENCE.bookSerial}</span>
                    </div>
                    <div className="flex justify-between py-1">
                      <span className="font-sans text-slate-500">張號 (Ticket No.)</span>
                      <span className="font-bold text-emerald-700">#{FT6800_ATTACHMENT_REFERENCE.ticketNo}</span>
                    </div>
                  </div>
                </div>

                <div className="border border-slate-200 rounded-xl p-4 bg-slate-50 space-y-3">
                  <div className="text-xs font-bold text-slate-900">
                    02. 系統硬體設定參考截圖（已收納至本說明書）
                  </div>
                  <div className="space-y-2.5">
                    <div className="rounded-lg overflow-hidden border border-slate-200 bg-white p-2">
                      <img
                        src="/assets/aistudio/__5.22_2026-11-23____1f1b9196.png"
                        alt="FT-6800 對應台彩刮刮樂 DataMatrix 實拍票面與設定三步驟說明圖"
                        referrerPolicy="no-referrer"
                        className="w-full max-h-48 object-contain rounded"
                      />
                    </div>
                    <div className="rounded-lg overflow-hidden border border-slate-200 bg-slate-900 p-2 flex items-center justify-center">
                      <img
                        src="/assets/aistudio/__5.22_2026-11-23____419bd3ef.png"
                        alt="合創 F6800 與硬體中心功能參考圖示"
                        referrerPolicy="no-referrer"
                        className="max-h-12 object-contain rounded"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* 合創 FT-6800 開啟 Data Matrix 條碼設定三步驟 */}
              <div className="space-y-2.5">
                <div className="text-xs font-bold text-slate-900">
                  03. 合創 FT-6800 開啟 Data Matrix 條碼設定三步驟（手冊第 16、25、75 頁）：
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {FT6800_DATAMATRIX_SETUP_STEPS.map((s) => (
                    <div
                      key={s.step}
                      className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5 text-xs"
                    >
                      <div className="flex items-center justify-between font-mono text-[11px] text-slate-500">
                        <span className="font-bold text-indigo-700">步驟 {s.step}</span>
                        <span>{s.manualPage}</span>
                      </div>
                      <div className="font-bold text-slate-900">{s.barcodeLabel}</div>
                      <div className="text-[11px] text-slate-600 leading-relaxed">{s.description}</div>
                    </div>
                  ))}
                </div>
              </div>

              {/* DaiDai B208BJ 藍牙配對說明 */}
              <div className="p-3.5 rounded-xl bg-sky-50/70 border border-sky-200 space-y-1.5 text-xs text-slate-700">
                <div className="font-bold text-sky-950 flex items-center gap-1.5">
                  <Bluetooth className="w-4 h-4 text-sky-600" />
                  <span>04. DaiDai B208BJ 藍牙多功能掃描槍配對說明（預設名稱：{DAIDAI_B208BJ_REFERENCE.defaultBleName}）</span>
                </div>
                <p className="leading-relaxed">
                  長按掃描槍按鍵 <strong>18 秒</strong>可於藍牙模式 (<code>BLE-HID</code>) 與 2.4G 無線模式間切換。點擊系統頂部導覽列「<strong>藍牙配對</strong>」按鈕即可直接搜尋 <code>BLE SCAN</code> 配對；若連線中斷，系統會自動彈出重連提示視窗。
                </p>
              </div>
            </section>
          )}

          {/* Section 6: Cloud Sync & FAQ */}
          {(activeSection === 'all' || activeSection === 'cloud') && matchesFilter('Google Cloud Firestore 雲端同步 離線 FAQ') && (
            <section className="border border-slate-200 p-5 rounded-xl space-y-3 bg-white">
              <div className="flex items-center gap-2 text-slate-900 font-bold text-base border-b border-slate-100 pb-2">
                <CloudCheck className="w-5 h-5 text-sky-600" />
                <span>Google Cloud Firestore 雲端同步與常見問答 (FAQ)</span>
              </div>
              <div className="text-xs sm:text-sm text-slate-600 space-y-2">
                <p><strong>即時雲端同步</strong>：所有庫存與單據變更均即時同步至 Google Cloud Firestore，多機跨店數據完全一致。</p>
                <p><strong>離線優先</strong>：網路短暫中斷時收銀仍可本地暫存交易，連線恢復 1 分鐘內自動冪等補傳，不重複扣庫、不漏單。</p>
              </div>
            </section>
          )}

          {/* Hidden Markdown Source for Copy & Download */}
          <div id="manual-markdown-source" className="hidden">
{`# 台灣彩券刮刮樂進銷存管理系統 (Taiwan Scratch Lottery WMS & POS)
## 系統使用說明書 (User Manual)

版本：v3.3.0
適用對象：總店管理員、分店店長、門市收銀員、財務人員

### 1. 全體本數修改與盤點「區間張號自動檢查」
- 在即時庫存總覽 (Dashboard) 點擊「全體本數」即可快速設定總本數或進行門市分配調整。
- 在「盤點與盤差調整」及「門市交班盤點」中支援「區間張號自動檢查」：掃描彩券起始張號～結束張號（或剩餘首尾張號），系統自動比對系統庫存；若與系統庫存不符，強制阻擋送出、列出缺失的彩券區間，並要求管理員輸入簽核密碼方可放行。

### 2. 門市收銀 POS「即時重複條碼檢查」防呆機制
- 新增交易時，掃描或輸入條碼會即時檢查是否為「已售出 (SOLD)」或重複刷入購物車之條碼。
- 一旦偵測到已售出狀態條碼，系統強制攔截交易、發出專屬高分貝告警音並顯示醒目紅字告警（含原銷售單號、門市與時間）。

### 3. 合創 FT-6800 二維條碼機與 DaiDai B208BJ 藍牙掃描槍設定圖解
- 實拍台彩 DataMatrix 票面範例：039192-036（期別 0391 / 本號 039192 / 張號 #036，亦支援 10 碼前導 0 格式 0019188086 -> 019188-086）。
- 說明書圖檔路徑：
  - ![FT-6800 對應台彩刮刮樂 DataMatrix 實拍票面與設定三步驟](/assets/aistudio/__5.22_2026-11-23____1f1b9196.png)
  - ![合創 F6800 與硬體中心參考圖示](/assets/aistudio/__5.22_2026-11-23____419bd3ef.png)
- 合創 FT-6800 開啟 Data Matrix 條碼設定三步驟（手冊第 16、25、75 頁）：
  1. 步驟 1 (P.16) 啟動設定（預設）：掃描此碼讓 FT-6800 進入參數編成模式。
  2. 步驟 2 (P.75) 正色碼開啟：開啟台彩刮刮樂券面右上角標準白底黑字 Data Matrix 解碼功能。
  3. 步驟 3 (P.16) 退出設置：完成儲存並恢復正常掃碼。
- DaiDai B208BJ 藍牙配對：長按按鍵 18 秒切換藍牙 BLE SCAN 模式，點擊頂部導覽列「藍牙配對」即可連線。

### 4. 採購進貨 (PO) 與調撥配發 (TR)
- 採購進貨：支援整本掃描自動展開起訖張號與防重複入庫。
- 門市調撥：調出確認 → 在途庫存 → 接收店點收確認，點收前在途序號禁止銷售。

### 5. Google Cloud Firestore 雙向即時雲端同步
- 支援離線安全佇列與網路恢復自動冪等雙向數據同步。
`}
          </div>

        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-500 shrink-0">
          <div className="flex items-center gap-1.5">
            <HelpCircle className="w-4 h-4 text-slate-400" />
            <span>檔案位置：根目錄 <code>/系統使用說明書.md</code> 與 <code>/SYSTEM_MANUAL.md</code></span>
          </div>
          <button
            onClick={onClose}
            className="px-4 py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded-lg font-medium transition cursor-pointer"
          >
            關閉說明書
          </button>
        </div>

      </div>
    </div>
  );
};
