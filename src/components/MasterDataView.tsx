import { taipeiIso } from '../utils/taipeiTime';
import React, { useState } from 'react';
import { 
  Layers, 
  Search, 
  Plus, 
  Printer, 
  Edit3, 
  Check, 
  Ticket, 
  Barcode, 
  QrCode, 
  DollarSign,
  Settings,
  Camera
} from 'lucide-react';
import { ScratchProduct, UserAccount } from '../types';
import { api } from '../services/api';
import { CameraScannerModal } from './CameraScannerModal';
import { canUserViewCostAndProfit, isClerkRoleAccount } from '../services/permissions';

interface MasterDataViewProps {
  products: ScratchProduct[];
  currentUser?: UserAccount;
  onRefresh: () => void;
  onOpenLabelModal: (product: ScratchProduct) => void;
  onNavigateToSettings?: () => void;
}

export const MasterDataView: React.FC<MasterDataViewProps> = ({
  products,
  currentUser,
  onRefresh,
  onOpenLabelModal,
  onNavigateToSettings
}) => {
  const canSeeProfit = canUserViewCostAndProfit(currentUser);
  const isClerkOnly = isClerkRoleAccount(currentUser);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedDenom, setSelectedDenom] = useState<number | 'ALL'>('ALL');
  const [editingProdId, setEditingProdId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<{
    status: 'active' | 'discontinued' | 'upcoming';
    redemptionEndDate: string;
    safetyStockBooks: number;
  }>({ status: 'active', redemptionEndDate: '2027-12-31', safetyStockBooks: 10 });
  const [inlineNotice, setInlineNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [isCameraModalOpen, setIsCameraModalOpen] = useState(false);

  const todayIso = taipeiIso().slice(0, 10);

  const filtered = products.filter(p => {
    if (!p) return false;
    const matchSearch = (p.name || '').includes(searchTerm) || (p.gameNo || '').includes(searchTerm) || (p.barcode || '').includes(searchTerm);
    const matchDenom = selectedDenom === 'ALL' || p.denomination === selectedDenom;
    return matchSearch && matchDenom;
  });

  const handleOpenEdit = (prod: ScratchProduct) => {
    if (isClerkOnly) return;
    setEditingProdId(prod.id);
    setEditDraft({
      status: prod.status || 'active',
      redemptionEndDate: prod.redemptionEndDate || '2027-12-31',
      safetyStockBooks: prod.safetyStockBooks || 10
    });
    setInlineNotice(null);
  };

  const handleSaveLifecycle = async (prod: ScratchProduct) => {
    if (isClerkOnly) return;
    try {
      await api.updateProduct(
        prod.id,
        {
          status: editDraft.status,
          redemptionEndDate: editDraft.redemptionEndDate,
          safetyStockBooks: Math.max(1, Number(editDraft.safetyStockBooks) || 5)
        },
        currentUser?.role
      );
      setEditingProdId(null);
      setInlineNotice({
        type: 'ok',
        text: `已更新 [期別 ${prod.gameNo} · ${prod.name}] 狀態與截止日 (${editDraft.redemptionEndDate})`
      });
      onRefresh();
    } catch (err: any) {
      setInlineNotice({ type: 'err', text: err?.message || '更新彩券主檔失敗' });
    }
  };

  return (
    <div className="space-y-6">
      
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-4 rounded-xl border border-slate-200 shadow-2xs">
        <div>
          <h2 className="text-base font-bold text-slate-900">刮刮樂面額與品項主檔管理</h2>
          <p className="text-xs text-slate-500 mt-1">
            台灣彩券主檔 · 管理各 4 碼期別面額（100~2000元）、每本張數、上下市狀態、兌獎截止日與安全庫存警戒線。
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
          {onNavigateToSettings && !isClerkOnly && (
            <button
              onClick={onNavigateToSettings}
              className="px-3.5 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-xs font-bold transition flex items-center gap-1.5 shadow-xs cursor-pointer whitespace-nowrap"
            >
              <Settings className="w-4 h-4" />
              <span>前往後端設定</span>
            </button>
          )}
        </div>
      </div>

      {inlineNotice && (
        <div
          role="alert"
          className={`p-3 rounded-xl border text-xs font-semibold flex items-center justify-between gap-2 ${
            inlineNotice.type === 'ok'
              ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
              : 'bg-rose-50 border-rose-300 text-rose-900'
          }`}
        >
          <span>{inlineNotice.text}</span>
          <button
            type="button"
            onClick={() => setInlineNotice(null)}
            className="text-[11px] font-bold underline cursor-pointer whitespace-nowrap"
          >
            關閉
          </button>
        </div>
      )}

      {/* Filter and Search Bar */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs flex flex-col sm:flex-row items-center justify-between gap-3">
        <div className="flex-1 w-full flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="刷入條碼或搜尋刮刮樂名稱、期別 (如 5162、5171) 或條碼..."
              className="w-full pl-9 pr-4 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs focus:outline-none focus:border-blue-500"
            />
          </div>
        </div>

        <div className="flex items-center gap-1.5 self-stretch sm:self-auto overflow-x-auto text-xs">
          <span className="text-slate-500 font-semibold text-[11px] whitespace-nowrap">面額篩選:</span>
          {(['ALL', 2000, 1000, 500, 300, 200, 100] as const).map(d => (
            <button
              key={d}
              onClick={() => setSelectedDenom(d)}
              className={`px-2.5 py-1 rounded-md font-semibold transition whitespace-nowrap ${
                selectedDenom === d
                  ? 'bg-blue-600 text-white shadow-2xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {d === 'ALL' ? '全部' : `$${d}`}
            </button>
          ))}
        </div>
      </div>

      {/* Products Master Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {filtered.map(prod => {
          const isExpired = Boolean(prod.redemptionEndDate && prod.redemptionEndDate < todayIso);
          const isLocked = prod.status === 'discontinued' || isExpired;
          const boundBooksCount = prod.activeBookInventory
            ? Object.values(prod.activeBookInventory).reduce((sum, list) => sum + (Array.isArray(list) ? list.length : 0), 0)
            : 0;

          return (
            <div
              key={prod.id}
              className={`bg-white rounded-xl border p-4 shadow-2xs hover:shadow-xs transition flex flex-col justify-between ${
                isLocked ? 'border-rose-300 bg-rose-50/20' : 'border-slate-200'
              }`}
            >
              <div>
                {/* Card Header: Clean unboxed metadata */}
                <div className="flex items-center justify-between border-b border-slate-100 pb-2.5 text-xs font-mono tabular-nums">
                  <span className="font-bold text-slate-900">
                    NT$ {prod.denomination} 元券 · 期別 {prod.gameNo}
                  </span>
                  <span className={isLocked ? 'font-bold text-rose-600' : 'font-semibold text-emerald-700'}>
                    {prod.status === 'discontinued' ? '已下市鎖定' : isExpired ? '已逾截止日' : '上架銷售中'}
                  </span>
                </div>

                {/* Title & Top Prize */}
                <div className="mt-3">
                  <h3 className="font-bold text-sm text-slate-900">{prod.name}</h3>
                  <div className="text-[11px] text-slate-600 mt-1 flex items-center justify-between tabular-nums">
                    <span>頭獎：{prod.topPrize}</span>
                    <span className="font-mono font-semibold">中獎率 {prod.winRate}%</span>
                  </div>
                </div>

                {/* Specs & Pricing */}
                <div className="mt-3 space-y-1.5 text-xs text-slate-600 bg-slate-50 p-2.5 rounded-lg border border-slate-100 font-mono tabular-nums">
                  <div className="flex justify-between">
                    <span className="text-slate-500 font-sans">每本規格：</span>
                    <strong className="text-slate-800">{prod.ticketsPerBook} 張 / 整本</strong>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500 font-sans">整本面額總值：</span>
                    <strong className="text-slate-900 font-bold">${prod.bookPrice.toLocaleString()}</strong>
                  </div>
                  {canSeeProfit ? (
                    <div className="flex justify-between text-emerald-700">
                      <span className="text-slate-500 font-sans">
                        批售成本 ({Math.round((1 - (typeof prod.commissionRate === 'number' ? prod.commissionRate : 0.10)) * 100)}%)：
                      </span>
                      <strong>
                        ${prod.costPerBook.toLocaleString()} (佣金 {Math.round((typeof prod.commissionRate === 'number' ? prod.commissionRate : 0.10) * 100)}%)
                      </strong>
                    </div>
                  ) : (
                    <div className="flex justify-between text-slate-400">
                      <span className="font-sans">批售成本／佣金率：</span>
                      <span>權限管制隱藏</span>
                    </div>
                  )}
                  <div className="flex justify-between text-[11px] pt-1 border-t border-slate-200">
                    <span className="font-sans text-slate-500">下市/兌獎截止日：</span>
                    <span className={isLocked ? 'font-bold text-rose-600' : 'font-semibold text-slate-700'}>
                      {prod.redemptionEndDate || '未設定'}
                    </span>
                  </div>
                  <div className="flex justify-between text-[11px]">
                    <span className="font-sans text-slate-500">已綁定本號 / 儲位：</span>
                    <span className="font-semibold text-blue-700">
                      {boundBooksCount} 本 · {prod.primaryBin}
                    </span>
                  </div>
                </div>

                {/* Barcode & 2D QR Code info */}
                <div className="mt-3 space-y-1 text-[11px] font-mono text-slate-500">
                  <div className="flex items-center gap-1.5">
                    <Barcode className="w-3.5 h-3.5 text-slate-400" />
                    <span>代表條碼: <strong className="text-slate-700">{prod.barcode}</strong></span>
                  </div>
                  <div className="flex items-center gap-1.5 truncate">
                    <QrCode className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span className="truncate">2D QR: {prod.qrFormat}</span>
                  </div>
                </div>

                {/* Inline Manager/Admin Lifecycle Editor */}
                {editingProdId === prod.id && !isClerkOnly && (
                  <div className="mt-3 p-3 bg-blue-50/70 border border-blue-200 rounded-lg space-y-2 text-xs">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-0.5">銷售狀態</label>
                        <select
                          value={editDraft.status}
                          onChange={(e) => setEditDraft(prev => ({ ...prev, status: e.target.value as 'active' | 'discontinued' | 'upcoming' }))}
                          className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs font-semibold text-slate-900"
                        >
                          <option value="active">上架銷售中</option>
                          <option value="discontinued">已下市鎖定</option>
                          <option value="upcoming">即將發行</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-0.5">下市截止日</label>
                        <input
                          type="date"
                          value={editDraft.redemptionEndDate}
                          onChange={(e) => setEditDraft(prev => ({ ...prev, redemptionEndDate: e.target.value }))}
                          className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono text-slate-900 tabular-nums"
                        />
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-slate-600">安全水位(本):</span>
                        <input
                          type="number"
                          min={1}
                          value={editDraft.safetyStockBooks}
                          onChange={(e) => setEditDraft(prev => ({ ...prev, safetyStockBooks: parseInt(e.target.value) || 5 }))}
                          className="w-16 px-2 py-1 bg-white border border-slate-300 rounded text-xs font-mono text-slate-900 tabular-nums"
                        />
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleSaveLifecycle(prod)}
                          className="px-2.5 py-1 bg-blue-600 hover:bg-blue-500 text-white rounded text-xs font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>儲存</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingProdId(null)}
                          className="px-2 py-1 bg-white border border-slate-300 text-slate-600 rounded text-xs font-semibold cursor-pointer whitespace-nowrap"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Bottom Actions: Safety Stock, Quick Lifecycle Edit & Print Label */}
              <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                <div className="text-xs text-slate-600 tabular-nums">
                  <span>安全水位: </span>
                  <strong className="font-mono text-slate-900">{prod.safetyStockBooks} 本</strong>
                </div>

                <div className="flex items-center gap-1.5">
                  {!isClerkOnly && editingProdId !== prod.id && (
                    <button
                      type="button"
                      onClick={() => handleOpenEdit(prod)}
                      className="px-2.5 py-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded text-xs font-semibold transition flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>調整狀態/效期</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenLabelModal(prod)}
                    className="px-2.5 py-1.5 bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 border border-slate-200 hover:border-blue-300 rounded text-xs font-semibold transition flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>標籤列印</span>
                  </button>
                </div>
              </div>

            </div>
          );
        })}
      </div>

      {/* Camera Barcode Scanner Modal for Product Lookup */}
      <CameraScannerModal
        isOpen={isCameraModalOpen}
        onClose={() => setIsCameraModalOpen(false)}
        onScanSuccess={(code) => {
          setSearchTerm(code);
        }}
        title="刮刮樂品項主檔相機掃描查驗"
        subtitle="將彩券條碼置於鏡頭下方，系統將自動定位並篩選出該刮刮樂品項"
        defaultAction="LOOKUP"
        products={products}
      />

    </div>
  );
};
