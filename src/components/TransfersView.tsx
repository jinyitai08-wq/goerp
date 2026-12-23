import React, { useState } from 'react';
import { formatTaipeiDateTime } from '../utils/taipeiTime';
import { 
  ArrowLeftRight, 
  Plus, 
  Truck, 
  CheckCircle, 
  Clock, 
  Store as StoreIcon, 
  Barcode, 
  Check, 
  Printer, 
  PackageCheck,
  Camera,
  Lock,
  Building2,
  Sparkles,
  UserCheck,
  ChevronDown,
  ChevronUp,
  AlertCircle,
  Info,
  ShieldCheck,
  QrCode
} from 'lucide-react';
import { StoreTransfer, ScratchProduct, StoreId, UserAccount, TransferBookDetail } from '../types';
import { api } from '../services/api';
import { soundManager } from '../utils/audio';
import { CameraScannerModal } from './CameraScannerModal';

interface TransfersViewProps {
  transfers: StoreTransfer[];
  products: ScratchProduct[];
  currentUser?: UserAccount;
  onRefresh: () => void;
  onOpenLabelModal: (product: ScratchProduct) => void;
}

export const TransfersView: React.FC<TransfersViewProps> = ({
  transfers,
  products,
  currentUser,
  onRefresh,
  onOpenLabelModal
}) => {
  const isAdmin = currentUser?.role === 'admin' || currentUser?.role === 'hq_admin';
  const branchStoreId = currentUser?.storeId;

  const [selectedTransfer, setSelectedTransfer] = useState<StoreTransfer | null>(transfers[0] || null);
  const [isCreatingTransfer, setIsCreatingTransfer] = useState(false);
  const [targetStore, setTargetStore] = useState<'BRANCH_C' | 'BRANCH_A' | 'BRANCH_B'>(
    branchStoreId === 'BRANCH_C' ? 'BRANCH_C' : branchStoreId === 'BRANCH_B' ? 'BRANCH_B' : 'BRANCH_A'
  );
  const [transferNotes, setTransferNotes] = useState('');
  const [dispatcherName, setDispatcherName] = useState(currentUser?.name || '王大明');
  const [dispatcherTitle, setDispatcherTitle] = useState(currentUser?.title || '總店出貨專員');
  const [transferItems, setTransferItems] = useState<{ productId: string; transferBooks: number }[]>([
    { productId: products[0]?.id || '', transferBooks: 2 }
  ]);
  const [isReceiving, setIsReceiving] = useState(false);
  const [isCameraModalOpen, setIsCameraModalOpen] = useState(false);

  // Barcode Verification State
  const [scanBarcode, setScanBarcode] = useState('');
  const [scanFeedback, setScanFeedback] = useState<{ type: 'success' | 'error' | 'warning'; text: string } | null>(null);
  const [expandedBookKey, setExpandedBookKey] = useState<string | null>(null);

  // Filter transfers based on role:
  // If branch staff, show all or prioritize their branch
  const filteredTransfers = transfers.filter(tr => {
    if (isAdmin) return true;
    if (branchStoreId === 'BRANCH_C') return tr.targetStore === 'BRANCH_C';
    if (branchStoreId === 'BRANCH_A') return tr.targetStore === 'BRANCH_A';
    if (branchStoreId === 'BRANCH_B') return tr.targetStore === 'BRANCH_B';
    return true;
  });

  const handleCreateTransfer = async () => {
    const items = transferItems.map(item => {
      const prod = products.find(p => p.id === item.productId);
      if (!prod) return null;
      return {
        productId: prod.id,
        gameNo: prod.gameNo,
        name: prod.name,
        denomination: prod.denomination,
        barcode: prod.barcode,
        transferBooks: item.transferBooks,
        receivedBooks: 0,
        bookPrice: prod.bookPrice,
        scannedSerials: []
      };
    }).filter(Boolean) as any[];

    const totalBooks = items.reduce((acc, i) => acc + i.transferBooks, 0);
    const totalFaceValue = items.reduce((acc, i) => acc + (i.transferBooks * i.bookPrice), 0);

    const newTr = await api.createTransfer({
      targetStore,
      totalBooks,
      totalFaceValue,
      items,
      dispatcher: dispatcherName || currentUser?.name || '總店出貨人員',
      notes: transferNotes || `總店調撥配發至 ${targetStore === 'BRANCH_C' ? '彰化店' : targetStore === 'BRANCH_A' ? '朝富店' : '溪南店'}`
    });

    setIsCreatingTransfer(false);
    onRefresh();
    setSelectedTransfer(newTr);
    soundManager.playSuccess();
  };

  // 依據每張進貨資料重新掃描條碼變庫存 (Granular barcode verification)
  const handleScanTransferBarcode = async (codeToScan?: string) => {
    const code = (codeToScan || scanBarcode).trim();
    if (!code) return;
    if (!selectedTransfer) {
      setScanFeedback({ type: 'error', text: '請先選擇欲驗收之調撥單！' });
      return;
    }

    const res = await api.verifyTransferBarcode(selectedTransfer.id, code);
    if (res.ok) {
      setScanFeedback({ type: 'success', text: res.message });
      setScanBarcode('');
      onRefresh();
      if (res.transfer) {
        setSelectedTransfer(res.transfer);
      }
    } else {
      setScanFeedback({ type: 'error', text: res.message });
    }

    setTimeout(() => {
      setScanFeedback(null);
    }, 4000);
  };

  const handleConfirmBranchReceipt = async (transferId: string) => {
    setIsReceiving(true);
    const receiverName = currentUser?.name ? `${currentUser.name} (${currentUser.storeName})` : '分店店員 (全單簽收訖)';
    const res = await api.receiveTransfer(transferId, receiverName);

    setIsReceiving(false);
    if (res.ok) {
      soundManager.playComplete();
      onRefresh();
      if (res.transfer) setSelectedTransfer(res.transfer);
    }
  };

  return (
    <div className="space-y-4 sm:space-y-6 pb-16 lg:pb-0">
      
      {/* Header Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs">
        <div>
          <div className="flex items-center gap-2">
            <span className="px-2.5 py-0.5 bg-indigo-100 text-indigo-800 rounded-lg font-bold text-xs">
              {isAdmin ? '總部配發管理 (HQ &rarr; Branch)' : `分店到貨簽收 (${currentUser?.storeName})`}
            </span>
            <h2 className="text-base font-bold text-slate-900">總店刮刮樂調撥配發與分店簽收 (TR)</h2>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            總店採購後統一配發至各門市；分店人員可一鍵或掃描條碼簽收，確認即刻入帳至門市在席庫存。
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          {/* Camera Scanner Trigger for Mobile / Tablet */}
          <button
            onClick={() => setIsCameraModalOpen(true)}
            className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-bold transition flex items-center gap-1.5 shadow-2xs"
          >
            <Camera className="w-4 h-4 text-emerald-400" />
            <span>鏡頭掃描簽收</span>
          </button>

          {isAdmin && (
            <button
              onClick={() => setIsCreatingTransfer(true)}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold transition shadow-xs flex items-center justify-center gap-1.5 active:scale-95"
            >
              <Plus className="w-4 h-4" />
              <span>建立調撥單</span>
            </button>
          )}
        </div>
      </div>

      {/* Two Column Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6">
        
        {/* Left Column: Transfer List (5 Cols) */}
        <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden flex flex-col">
          <div className="p-3.5 border-b border-slate-200 bg-slate-50/70 font-bold text-xs text-slate-700 flex items-center justify-between">
            <span>{isAdmin ? '門市調撥配發單列表' : `${currentUser?.storeName} 待點收與已簽收單據`}</span>
            <span className="text-[11px] text-slate-500 font-mono">共 {filteredTransfers.length} 筆</span>
          </div>

          <div className="divide-y divide-slate-100 overflow-y-auto max-h-[600px]">
            {filteredTransfers.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-400">
                目前尚無調撥記錄
              </div>
            ) : (
              filteredTransfers.map(tr => {
                const isSelected = selectedTransfer?.id === tr.id;
                const isReceived = tr.status === 'received';

                return (
                  <div
                    key={tr.id}
                    onClick={() => setSelectedTransfer(tr)}
                    className={`p-3.5 cursor-pointer transition ${
                      isSelected ? 'bg-indigo-50/70 border-l-4 border-indigo-600' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-bold text-xs text-slate-900">{tr.transferNo}</span>
                      <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                        isReceived 
                          ? 'bg-emerald-100 text-emerald-800' 
                          : 'bg-amber-100 text-amber-800 animate-pulse'
                      }`}>
                        {isReceived ? '✓ 分店已簽收入庫' : '🚚 在途運送 (待分店點收)'}
                      </span>
                    </div>

                    <div className="text-xs text-slate-700 mt-1.5 flex items-center gap-2">
                      <span className="font-semibold text-blue-600">總店</span>
                      <span className="text-slate-400">&rarr;</span>
                      <span className="font-bold text-emerald-700">
                        {tr.targetStore === 'BRANCH_C' ? '彰化店' : tr.targetStore === 'BRANCH_A' ? '朝富店' : '溪南店'}
                      </span>
                    </div>

                    <div className="text-xs text-slate-500 mt-1 flex items-center justify-between font-mono">
                      <span>調撥: <strong className="text-slate-900">{tr.totalBooks} 本</strong></span>
                      <span>總面額: <strong className="text-slate-900">NT$ {tr.totalFaceValue.toLocaleString()}</strong></span>
                    </div>

                    <div className="text-[10px] text-slate-400 font-mono mt-1.5 flex justify-between">
                      <span>調撥出庫: {formatTaipeiDateTime(tr.createdAt, false)}</span>
                      {tr.receivedAt && <span className="text-emerald-600 font-bold">簽收: {formatTaipeiDateTime(tr.receivedAt, false)}</span>}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right Column: Active Transfer Detail (7 Cols) */}
        <div className="lg:col-span-7 space-y-4">
          {selectedTransfer ? (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs p-4 sm:p-6 space-y-5">
              
              {/* Header Info */}
              <div className="border-b border-slate-200 pb-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-base font-bold text-slate-900 font-mono">{selectedTransfer.transferNo}</h3>
                      <span className={`px-2.5 py-0.5 rounded-md text-[10px] font-bold ${
                        selectedTransfer.status === 'received' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                      }`}>
                        {selectedTransfer.status === 'received' ? '分店已全數簽收入庫訖' : '🚚 在途運送中 (待分店掃描核驗)'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      調撥起訖：<strong className="text-slate-800">總店</strong> &rarr; <strong className="text-emerald-700">{selectedTransfer.targetStore === 'BRANCH_C' ? '彰化店' : selectedTransfer.targetStore === 'BRANCH_A' ? '朝富店' : '溪南店'}</strong>
                    </p>
                  </div>

                  {/* Fallback Confirm All Receipt Button */}
                  {selectedTransfer.status === 'in_transit' ? (
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setIsCameraModalOpen(true)}
                        className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-bold transition shadow-xs flex items-center justify-center gap-1.5 active:scale-95 cursor-pointer"
                        title="開啟鏡頭相機掃描調撥條碼"
                      >
                        <Camera className="w-4 h-4 text-emerald-400" />
                        <span>鏡頭掃碼</span>
                      </button>
                      <button
                        onClick={() => handleConfirmBranchReceipt(selectedTransfer.id)}
                        disabled={isReceiving}
                        className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition shadow-xs flex items-center justify-center gap-1.5 active:scale-95 cursor-pointer"
                        title="若需整單快速點收，可直接點選一鍵入庫"
                      >
                        <PackageCheck className="w-4 h-4" />
                        <span>{isReceiving ? '處理中...' : '整單一鍵簽收'}</span>
                      </button>
                    </div>
                  ) : (
                    <div className="px-3 py-1.5 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-xl text-xs font-semibold flex items-center gap-1.5">
                      <CheckCircle className="w-4 h-4 text-emerald-600" />
                      <span>分店簽收人：{selectedTransfer.receiver || '分店人員'}</span>
                    </div>
                  )}
                </div>

                {/* Outbound Dispatcher & Personnel Info Banner */}
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <UserCheck className="w-4 h-4 text-blue-600 shrink-0" />
                    <div>
                      <span className="text-slate-500">出貨人員：</span>
                      <strong className="text-slate-900 font-sans ml-1">
                        {selectedTransfer.dispatcher || '總店出貨管理員'}
                      </strong>
                      <span className="text-slate-400 text-[11px] ml-1">
                        ({selectedTransfer.dispatcherTitle || '總店出貨專員'})
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-4 text-slate-500 font-mono text-[11px]">
                    <div>
                      出庫時間：<span className="text-slate-700">{formatTaipeiDateTime(selectedTransfer.dispatchedAt || selectedTransfer.createdAt, false)}</span>
                    </div>
                    {selectedTransfer.receivedAt && (
                      <div className="text-emerald-700 font-bold">
                        入庫時間：{formatTaipeiDateTime(selectedTransfer.receivedAt, false)}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Barcode Scanner Interactive Workbench for In-transit Transfers */}
              {selectedTransfer.status === 'in_transit' && (
                <div className="bg-slate-900 text-white rounded-2xl p-4 space-y-3 shadow-inner">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <div className="p-1.5 bg-emerald-600 text-white rounded-lg">
                        <Barcode className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="font-bold text-xs flex items-center gap-1.5">
                          <span>調貨進貨條碼核驗入庫工作台</span>
                          <span className="px-1.5 py-0.2 bg-emerald-500/20 text-emerald-300 text-[10px] rounded border border-emerald-500/40">
                            重新掃描條碼變庫存
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400">
                          分店進貨時須逐本/逐張掃描條碼；掃描第 1 張將依面額規則自動整本核驗並即時轉為分店庫存
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Manual Barcode Input & Scanner */}
                  <div className="flex flex-col sm:flex-row gap-2">
                    <div className="flex-1 flex gap-2">
                      <input
                        type="text"
                        value={scanBarcode}
                        onChange={(e) => setScanBarcode(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && handleScanTransferBarcode()}
                        placeholder="請刷入彩券條碼 (如 4710824002000 或本號 0824-TR0101)..."
                        className="flex-1 bg-slate-800 text-white px-3 py-2 rounded-xl text-xs font-mono border border-slate-700 focus:outline-none focus:border-emerald-500"
                      />
                      <button
                        onClick={() => handleScanTransferBarcode()}
                        className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer shrink-0"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>核驗入庫</span>
                      </button>
                    </div>

                    <button
                      onClick={() => setIsCameraModalOpen(true)}
                      className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 border border-slate-700 shrink-0 cursor-pointer"
                    >
                      <Camera className="w-3.5 h-3.5 text-emerald-400" />
                      <span>相機掃描</span>
                    </button>
                  </div>

                  {/* Quick Simulation Chips */}
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <span className="text-[11px] text-slate-400 font-medium">快捷模擬掃描：</span>
                    {selectedTransfer.items.flatMap(item => (item.bookDetails || []).slice(0, 2)).map((b, idx) => (
                      <button
                        key={idx}
                        onClick={() => handleScanTransferBarcode(b.startTicket)}
                        className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-lg text-[11px] font-mono transition flex items-center gap-1 cursor-pointer"
                        title={`模擬掃描第 1 張：${b.startTicket}`}
                      >
                        <span className="text-emerald-400 font-bold">{b.bookSerial}</span>
                        <span className="text-slate-400">({b.startTicket})</span>
                      </button>
                    ))}
                  </div>

                  {/* Feedback Message */}
                  {scanFeedback && (
                    <div className={`p-2.5 rounded-xl text-xs flex items-center gap-2 ${
                      scanFeedback.type === 'success'
                        ? 'bg-emerald-900/80 text-emerald-200 border border-emerald-700'
                        : 'bg-rose-900/80 text-rose-200 border border-rose-700'
                    }`}>
                      {scanFeedback.type === 'success' ? <CheckCircle className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
                      <span>{scanFeedback.text}</span>
                    </div>
                  )}
                </div>
              )}

              {/* Granular Book Verification List (依進貨資料重新掃描條碼變庫存) */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                    <QrCode className="w-4 h-4 text-indigo-600" />
                    <span>調撥刮刮樂進貨明細與各本條碼核驗狀態：</span>
                  </h4>
                  <span className="text-[11px] text-slate-500 font-mono">
                    已核驗 {selectedTransfer.items.reduce((acc, i) => acc + (i.receivedBooks || 0), 0)} / {selectedTransfer.totalBooks} 本
                  </span>
                </div>

                <div className="space-y-2.5">
                  {selectedTransfer.items.map((item) => {
                    const books = item.bookDetails || [];

                    return (
                      <div key={item.productId} className="border border-slate-200 rounded-xl p-3 bg-slate-50/50 space-y-2">
                        <div className="flex items-center justify-between">
                          <div>
                            <span className="font-bold text-xs text-slate-900">{item.name}</span>
                            <span className="ml-2 px-2 py-0.5 bg-blue-100 text-blue-800 rounded font-mono font-bold text-[10px]">
                              ${item.denomination} 元 / 每本 {books[0]?.ticketCount || (item.denomination === 2000 ? 19 : item.denomination === 1000 ? 25 : item.denomination === 500 ? 50 : 100)} 張
                            </span>
                          </div>
                          <div className="font-mono text-xs text-slate-600">
                            進貨本數: <strong className="text-slate-900">{item.receivedBooks || 0}</strong> / {item.transferBooks} 本
                          </div>
                        </div>

                        {/* Books Grid */}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1">
                          {books.map((b) => {
                            const isFullyVerified = b.isVerified || (b.verifiedTickets && b.verifiedTickets.length >= b.ticketCount);
                            const verifiedCount = b.verifiedTickets ? b.verifiedTickets.length : (b.isVerified ? b.ticketCount : 0);
                            const isExpanded = expandedBookKey === `${item.productId}-${b.bookSerial}`;

                            return (
                              <div
                                key={b.bookSerial}
                                className={`p-3 rounded-xl border transition ${
                                  isFullyVerified
                                    ? 'bg-emerald-50/50 border-emerald-300'
                                    : 'bg-white border-slate-200 shadow-2xs'
                                }`}
                              >
                                <div className="flex items-center justify-between">
                                  <span className="font-mono font-bold text-xs text-slate-900">
                                    本號: {b.bookSerial}
                                  </span>
                                  <span className={`px-2 py-0.5 rounded font-mono font-bold text-[10px] ${
                                    isFullyVerified 
                                      ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' 
                                      : 'bg-amber-100 text-amber-800 border border-amber-300'
                                  }`}>
                                    {isFullyVerified ? '✓ 已入庫分店' : '🚚 待掃碼核驗'}
                                  </span>
                                </div>

                                <div className="text-[11px] text-slate-600 font-mono mt-1 space-y-0.5">
                                  <div>起號 (第 1 張): <strong className="text-indigo-600">{b.startTicket}</strong></div>
                                  <div>迄號 (末張): <strong className="text-slate-800">{b.endTicket}</strong></div>
                                </div>

                                {/* Progress Bar */}
                                <div className="mt-2 space-y-1">
                                  <div className="flex justify-between text-[10px] font-mono text-slate-500">
                                    <span>張數核驗進度</span>
                                    <span>{verifiedCount} / {b.ticketCount} 張</span>
                                  </div>
                                  <div className="w-full bg-slate-200 rounded-full h-1.5 overflow-hidden">
                                    <div 
                                      className={`h-full transition-all duration-300 ${isFullyVerified ? 'bg-emerald-500' : 'bg-indigo-500'}`}
                                      style={{ width: `${Math.round((verifiedCount / b.ticketCount) * 100)}%` }}
                                    />
                                  </div>
                                </div>

                                {/* Action Buttons */}
                                <div className="mt-2.5 pt-2 border-t border-slate-100 flex items-center justify-between text-[11px]">
                                  {!isFullyVerified && selectedTransfer.status === 'in_transit' ? (
                                    <button
                                      onClick={() => handleScanTransferBarcode(b.startTicket)}
                                      className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg font-bold text-[10px] transition shadow-2xs cursor-pointer flex items-center gap-1"
                                      title="掃描本本第 1 張自動依面額規則整本核驗入庫"
                                    >
                                      <Check className="w-3 h-3" />
                                      <span>掃描第1張整本核驗</span>
                                    </button>
                                  ) : (
                                    <span className="text-[10px] text-emerald-700 font-bold flex items-center gap-1">
                                      <CheckCircle className="w-3 h-3" />
                                      <span>已變更為分店在庫庫存</span>
                                    </span>
                                  )}

                                  <button
                                    onClick={() => setExpandedBookKey(isExpanded ? null : `${item.productId}-${b.bookSerial}`)}
                                    className="text-blue-600 hover:text-blue-800 font-bold flex items-center gap-0.5 cursor-pointer text-[10px]"
                                  >
                                    <span>{isExpanded ? '收合明細' : `展開 ${b.ticketCount} 張條碼`}</span>
                                    {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                                  </button>
                                </div>

                                {/* Expanded Ticket Barcodes Detail */}
                                {isExpanded && (
                                  <div className="mt-2 p-2 bg-slate-50 border border-slate-200 rounded-lg text-[10px] font-mono max-h-36 overflow-y-auto space-y-1">
                                    <div className="text-slate-500 font-sans font-bold">每張進貨條碼核驗狀態：</div>
                                    <div className="grid grid-cols-1 gap-1">
                                      {b.ticketBarcodes.map((tCode, tIdx) => {
                                        const isTicketVerified = b.isVerified || (b.verifiedTickets && b.verifiedTickets.includes(tCode));
                                        return (
                                          <div key={tIdx} className="flex items-center justify-between bg-white px-2 py-1 rounded border border-slate-200">
                                            <div className="flex items-center gap-1.5">
                                              <span className="text-slate-400 font-bold">#{tIdx + 1}</span>
                                              <span className="text-slate-800 font-mono">{tCode}</span>
                                            </div>
                                            {isTicketVerified ? (
                                              <span className="text-emerald-600 font-bold flex items-center gap-0.5">
                                                <Check className="w-3 h-3" /> 已核驗
                                              </span>
                                            ) : (
                                              <button
                                                onClick={() => handleScanTransferBarcode(tCode)}
                                                className="px-1.5 py-0.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded border border-indigo-200 font-sans font-bold cursor-pointer"
                                              >
                                                單張核驗
                                              </button>
                                            )}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Status Flow Steps */}
              <div className="grid grid-cols-3 gap-2 bg-slate-50 p-3 rounded-xl border border-slate-200 text-xs text-center">
                <div className="p-2 bg-white rounded-lg border border-slate-200">
                  <div className="font-bold text-slate-700">1. 總店調撥出庫</div>
                  <div className="text-[10px] text-emerald-600 font-bold mt-0.5">由出貨人員完成配發</div>
                </div>
                <div className="p-2 bg-white rounded-lg border border-slate-200">
                  <div className="font-bold text-slate-700">2. 物流在途運送</div>
                  <div className="text-[10px] text-blue-600 font-bold mt-0.5">
                    {selectedTransfer.status === 'in_transit' ? '在途運送中' : '已送達'}
                  </div>
                </div>
                <div className="p-2 bg-white rounded-lg border border-slate-200">
                  <div className="font-bold text-slate-700">3. 分店掃描入庫</div>
                  <div className={`text-[10px] font-bold mt-0.5 ${selectedTransfer.status === 'received' ? 'text-emerald-600' : 'text-slate-400'}`}>
                    {selectedTransfer.status === 'received' ? '已變更為門市庫存' : '重新掃碼變庫存'}
                  </div>
                </div>
              </div>

              {/* Total Card */}
              <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 flex items-center justify-between text-xs font-mono">
                <div>
                  <span className="text-slate-500">調撥備註：</span>
                  <span className="text-slate-800 font-sans ml-1">{selectedTransfer.notes || '無備註'}</span>
                </div>
                <div className="text-right">
                  <span className="text-slate-500">調撥總面額:</span>
                  <span className="text-base font-black text-slate-900 ml-2">
                    NT$ {selectedTransfer.totalFaceValue.toLocaleString()}
                  </span>
                </div>
              </div>

            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center text-xs text-slate-400">
              請從左側選擇一筆調撥單以檢視明細
            </div>
          )}
        </div>

      </div>

      {/* Create Transfer Modal for Admin */}
      {isCreatingTransfer && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full p-5 space-y-4 animate-scale-in">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <ArrowLeftRight className="w-4 h-4 text-indigo-600" />
                <span>建立總店調撥配發單 (HQ &rarr; 分店)</span>
              </h3>
              <button
                onClick={() => setIsCreatingTransfer(false)}
                className="text-slate-400 hover:text-slate-600 text-xs"
              >
                ✕
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-600 font-bold mb-1">目標分店門市</label>
                <select
                  value={targetStore}
                  onChange={(e) => setTargetStore(e.target.value as any)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="BRANCH_C">彰化店 (ma-ch)</option>
                  <option value="BRANCH_A">朝富店 (ma-c1)</option>
                  <option value="BRANCH_B">溪南店 (ma-w)</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-600 font-bold mb-1">調撥刮刮樂品項</label>
                <select
                  value={transferItems[0].productId}
                  onChange={(e) => setTransferItems([{ productId: e.target.value, transferBooks: transferItems[0].transferBooks }])}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  {products.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name} (${p.denomination} - 總店在庫 {p.stockHQ.books} 本)
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-slate-600 font-bold mb-1">調撥本數</label>
                <input
                  type="number"
                  min="1"
                  max="100"
                  value={transferItems[0].transferBooks}
                  onChange={(e) => setTransferItems([{ productId: transferItems[0].productId, transferBooks: parseInt(e.target.value) || 1 }])}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-mono font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-600 font-bold mb-1">總店出貨人員姓名</label>
                  <input
                    type="text"
                    value={dispatcherName}
                    onChange={(e) => setDispatcherName(e.target.value)}
                    placeholder="如：王大明"
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-800 font-bold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 font-bold mb-1">出貨人員職稱</label>
                  <input
                    type="text"
                    value={dispatcherTitle}
                    onChange={(e) => setDispatcherTitle(e.target.value)}
                    placeholder="如：總店出貨專員"
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-600 font-bold mb-1">調撥備註</label>
                <input
                  type="text"
                  value={transferNotes}
                  onChange={(e) => setTransferNotes(e.target.value)}
                  placeholder="如：週末節慶補貨配發..."
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            </div>

            <div className="border-t border-slate-200 pt-3 flex justify-end gap-2 text-xs">
              <button
                onClick={() => setIsCreatingTransfer(false)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-bold transition"
              >
                取消
              </button>
              <button
                onClick={handleCreateTransfer}
                className="px-5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl font-bold transition shadow-xs"
              >
                確認出庫配發
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Camera Barcode Scanner Modal */}
      <CameraScannerModal
        isOpen={isCameraModalOpen}
        onClose={() => setIsCameraModalOpen(false)}
        onScanSuccess={(code) => {
          soundManager.playSuccess();
          if (selectedTransfer && selectedTransfer.status === 'in_transit') {
            handleScanTransferBarcode(code);
          } else {
            alert(`掃描條碼成功 [${code}]！`);
          }
        }}
        title="調撥驗收相機掃描"
        subtitle="將彩券條碼置於鏡頭前即可驗收入庫"
      />

    </div>
  );
};
