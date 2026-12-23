import React from 'react';
import { 
  LayoutDashboard, 
  Truck, 
  ArrowLeftRight, 
  ShoppingCart, 
  Sparkles, 
  Layers, 
  Cpu,
  Ticket,
  Settings,
  Users,
  X,
  Building2,
  ShieldCheck,
  Crown,
  ChevronRight,
  BarChart3,
  Lock,
  ArrowRightLeft,
  Store as StoreIcon,
  Camera,
  Tv
} from 'lucide-react';
import { UserAccount } from '../types';

interface SidebarProps {
  activeTab: string;
  onSelectTab: (tab: string) => void;
  isAgentConnected: boolean;
  isSerialConnected: boolean;
  onOpenHardwareDrawer: () => void;
  onOpenManual?: () => void;
  currentUser: UserAccount;
  onOpenAccountModal: () => void;
  isMobileMenuOpen?: boolean;
  onCloseMobileMenu?: () => void;
  onOpenScanner?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onSelectTab,
  isSerialConnected,
  onOpenManual,
  currentUser,
  onOpenAccountModal,
  isMobileMenuOpen = false,
  onCloseMobileMenu
}) => {
  const isAdmin = currentUser.role === 'admin' || currentUser.role === 'hq_admin';

  // Admin Navigation structure (隱藏總店調撥配發，改為總店可監控各分店進貨與銷售狀況)
  const adminOperationNav = [
    { id: 'dashboard', label: '進銷存總儀表板 (總店/分店)', icon: LayoutDashboard },
    { id: 'reports', label: '各店進貨與銷售報表', icon: BarChart3, badge: '日/月/年' },
    { id: 'purchases', label: '各店採購進貨管理 (PO)', icon: Truck, badge: '總店/分店' },
    { id: 'sales', label: '門市櫃台銷售 (POS)', icon: ShoppingCart },
    { id: 'customer_display', label: '外接副屏客戶結帳客顯', icon: Tv, badge: '客顯' },
  ];

  const adminManagementNav = [
    { id: 'admin_audit_logs', label: '操作紀錄與分店登入Log', icon: ShieldCheck, badge: '5年保存' },
    { id: 'backend_settings', label: '後端設定系統 (彩券/金額)', icon: Settings, badge: '總店' },
    { id: 'products', label: '刮刮樂品項與面額主檔', icon: Layers },
    { id: 'ai_advisor', label: 'AI 智慧進銷存分析', icon: Sparkles, badge: 'AI' },
  ];

  // Branch Personnel Navigation structure：依據分店實際權限動態開放（除「分店掃描簽收調撥」與「帳號與權限分配管理」外，開放後端彩券設定、品項主檔、AI 分析等全部作業）
  const perms = currentUser.permissions;
  const branchNav = [
    { id: 'dashboard', label: '門市進銷存庫存總覽', icon: LayoutDashboard, badge: '進銷存' },
    ...(perms.canCreatePO || perms.canReceivePO ? [
      { id: 'purchases', label: '門市自主採購進貨 (PO)', icon: Truck, badge: '自主進貨' },
    ] : []),
    ...(perms.canPOSSale ? [
      { id: 'sales', label: '門市櫃台收銀與交班日結', icon: ShoppingCart, badge: '收銀/日結' },
      { id: 'customer_display', label: '外接副屏客戶結帳客顯', icon: Tv, badge: '客顯' },
    ] : []),
    ...(perms.canViewReports ? [
      { id: 'reports', label: '門市進銷存報表與盤點', icon: BarChart3, badge: '報表/盤點' },
      { id: 'ai_advisor', label: 'AI 智慧進銷存分析', icon: Sparkles, badge: 'AI' },
    ] : []),
    ...(perms.canConfigureBackend ? [
      { id: 'backend_settings', label: '後端設定系統 (彩券/金額)', icon: Settings, badge: '彩券建檔' },
      { id: 'products', label: '刮刮樂品項與面額主檔', icon: Layers, badge: '' },
    ] : []),
  ];

  const handleNavClick = (tabId: string) => {
    onSelectTab(tabId);
    if (onCloseMobileMenu) {
      onCloseMobileMenu();
    }
  };

  const sidebarContent = (
    <div className="h-full flex flex-col justify-between bg-[#0F172A] text-slate-200 select-none">
      
      {/* Brand Header */}
      <div>
        <div className="p-4 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 bg-amber-500 rounded-xl flex items-center justify-center font-black text-sm text-slate-950 shadow-md shadow-amber-500/20">
              <Ticket className="w-5 h-5 text-slate-950" />
            </div>
            <div>
              <div className="font-bold text-sm tracking-wide text-white flex items-center gap-1.5">
                <span>台灣彩券刮刮樂</span>
                <span className="text-[10px] bg-amber-500/20 text-amber-300 px-1.5 py-0.2 rounded border border-amber-500/30">
                  ERP
                </span>
              </div>
              <p className="text-slate-400 text-[10px] tracking-wider mt-0.5 font-mono">
                總店 × 各分店整合系統
              </p>
            </div>
          </div>

          {/* Close button on mobile drawer */}
          {onCloseMobileMenu && (
            <button
              onClick={onCloseMobileMenu}
              className="lg:hidden p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>

        {/* Linked User & Role Banner */}
        <div 
          onClick={onOpenAccountModal}
          className="mx-3 mt-3 p-3 bg-slate-900/90 border border-slate-800 hover:border-slate-700 rounded-xl cursor-pointer transition group overflow-hidden"
          title={`${currentUser.storeName} (${currentUser.title}) — 點擊切換角色或管理門市權限`}
        >
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <div className={`w-8 h-8 shrink-0 rounded-lg ${currentUser.avatarColor} text-white flex items-center justify-center font-bold text-xs shadow-xs`}>
                {currentUser.name[0]}
              </div>
              <div className="min-w-0 flex-1">
                <div className="font-bold text-xs text-white flex items-center gap-1.5 min-w-0">
                  <span className="truncate">{currentUser.name}</span>
                  {isAdmin ? (
                    <span className="shrink-0 text-[10px] bg-amber-500/20 text-amber-300 px-1.5 py-0.2 rounded border border-amber-500/30 font-bold flex items-center gap-0.5">
                      <Crown className="w-2.5 h-2.5" />
                      Admin
                    </span>
                  ) : (
                    <span className="shrink-0 text-[10px] bg-emerald-500/20 text-emerald-300 px-1.5 py-0.2 rounded border border-emerald-500/30 font-bold">
                      分店員
                    </span>
                  )}
                </div>
                <div className="text-[10px] text-slate-400 flex items-center gap-1 mt-0.5 min-w-0">
                  <Building2 className="w-3 h-3 shrink-0 text-slate-500" />
                  <span className="truncate block min-w-0">{currentUser.storeName} ({currentUser.title})</span>
                </div>
              </div>
            </div>

            <ChevronRight className="w-4 h-4 shrink-0 text-slate-500 group-hover:text-white group-hover:translate-x-0.5 transition" />
          </div>

          <div className="mt-2.5 pt-2 border-t border-slate-800/80 flex items-center justify-between text-[10px] text-slate-400 font-mono">
            <span className="text-emerald-400 flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              {isAdmin ? '總店全功能授權' : `${currentUser.storeName} 專用`}
            </span>
            <span className="text-blue-400 hover:underline flex items-center gap-0.5">
              <ArrowRightLeft className="w-2.5 h-2.5" />
              切換帳號 &rarr;
            </span>
          </div>
        </div>

        {/* Navigation Links based on role */}
        <nav className="px-3 py-3 space-y-4 max-h-[calc(100vh-290px)] overflow-y-auto">
          
          {isAdmin ? (
            /* ADMIN MENU TREE */
            <>
              {/* Operations Section */}
              <div>
                <div className="text-slate-400 text-[10px] font-semibold px-2 pb-1.5 uppercase tracking-wider flex items-center justify-between">
                  <span>總店進銷存核心</span>
                  <span className="text-[9px] text-amber-400">總部權限</span>
                </div>
                <div className="space-y-1">
                  {adminOperationNav.map(item => {
                    const isActive = activeTab === item.id;
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.id}
                        onClick={() => handleNavClick(item.id)}
                        className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium transition ${
                          isActive
                            ? 'bg-blue-600 text-white font-semibold shadow-xs'
                            : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                        }`}
                      >
                        <div className="flex items-center gap-2.5">
                          <Icon className={`w-4 h-4 ${isActive ? 'text-white' : 'text-slate-400'}`} />
                          <span>{item.label}</span>
                        </div>
                        {item.badge && (
                          <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded border ${
                            isActive 
                              ? 'bg-blue-700/80 text-blue-100 border-blue-400/40' 
                              : 'bg-slate-800 text-slate-300 border-slate-700'
                          }`}>
                            {item.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Management Section */}
              <div>
                <div className="text-slate-400 text-[10px] font-semibold px-2 pb-1.5 uppercase tracking-wider">
                  系統後端與主檔管理
                </div>
                <div className="space-y-1">
                  {adminManagementNav.map(item => {
                    const isActive = activeTab === item.id;
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.id}
                        onClick={() => handleNavClick(item.id)}
                        className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium transition ${
                          isActive
                            ? 'bg-blue-600 text-white font-semibold shadow-xs'
                            : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                        }`}
                      >
                        <div className="flex items-center gap-2.5">
                          <Icon className={`w-4 h-4 ${isActive ? 'text-white' : 'text-slate-400'}`} />
                          <span>{item.label}</span>
                        </div>
                        {item.badge && (
                          <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded border ${
                            isActive 
                              ? 'bg-blue-700/80 text-blue-100 border-blue-400/40' 
                              : item.id === 'admin_audit_logs'
                                ? 'bg-emerald-950/80 text-emerald-300 border-emerald-700'
                                : item.id === 'backend_settings'
                                  ? 'bg-purple-900/60 text-purple-200 border-purple-700'
                                  : 'bg-slate-800 text-slate-300 border-slate-700'
                          }`}>
                            {item.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          ) : (
            /* BRANCH PERSONNEL MENU TREE (Clean & Focused) */
            <div>
              <div className="text-emerald-400 text-[10px] font-semibold px-2 pb-1.5 uppercase tracking-wider flex items-center justify-between">
                <span>{currentUser.storeName} 進銷存作業</span>
                <span className="text-[9px] bg-emerald-900/60 text-emerald-300 px-1 py-0.2 rounded">
                  進貨/銷售
                </span>
              </div>
              <div className="space-y-1">
                {branchNav.map(item => {
                  const isActive = activeTab === item.id;
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      onClick={() => handleNavClick(item.id)}
                      className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-medium transition ${
                        isActive
                          ? 'bg-emerald-600 text-white font-bold shadow-xs'
                          : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <Icon className={`w-4 h-4 ${isActive ? 'text-white' : 'text-emerald-400'}`} />
                        <span>{item.label}</span>
                      </div>
                      {item.badge && (
                        <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded border ${
                          isActive 
                            ? 'bg-emerald-700/80 text-white border-emerald-400/40' 
                            : 'bg-slate-800 text-slate-300 border-slate-700'
                        }`}>
                          {item.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Branch Cloud Sync & HQ Visibility Indicator */}
              <div className="mt-4 p-2.5 bg-slate-900/60 border border-slate-800/80 rounded-xl text-[11px] text-slate-400 space-y-1">
                <div className="flex items-center gap-1.5 text-emerald-300 font-bold">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                  <span>分店自主進銷存雲端同步中</span>
                </div>
                <p className="text-[10px] text-slate-500">
                  本店進貨入庫 (PO) 與櫃台銷售 (POS) 均即時同步至總店系統，供總店即時掌握進銷存狀況。
                </p>
                <button
                  onClick={() => {
                    onOpenAccountModal();
                    if (onCloseMobileMenu) onCloseMobileMenu();
                  }}
                  className="w-full mt-1 py-1 bg-slate-800 hover:bg-slate-700 text-blue-400 rounded-lg text-[10px] font-bold transition text-center"
                >
                  帳號管理與密碼設定 &rarr;
                </button>
              </div>
            </div>
          )}

          {/* Account Center Quick Link */}
          <div>
            <button
              onClick={() => {
                onOpenAccountModal();
                if (onCloseMobileMenu) onCloseMobileMenu();
              }}
              className="w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium text-slate-300 hover:bg-slate-800/80 hover:text-white transition cursor-pointer"
            >
              <div className="flex items-center gap-2.5">
                <Users className="w-4 h-4 text-purple-400" />
                <span>分店與總店帳號權限</span>
              </div>
              <span className="text-[9px] bg-purple-500/20 text-purple-300 px-1.5 py-0.5 rounded border border-purple-500/30 font-bold">
                切換門市
              </span>
            </button>
          </div>

        </nav>
      </div>

      {/* Scanner Listener Status Footer */}
      <div 
        onClick={onOpenManual}
        className="p-3.5 bg-slate-900/90 border-t border-slate-800 hover:bg-slate-850 transition cursor-pointer"
        title="點擊開啟系統使用說明書（含掃描槍設定圖解）"
      >
        <div className="flex items-center justify-between mb-1">
          <div className="flex items-center gap-2">
            <div className={`w-2 h-2 rounded-full ${isSerialConnected ? 'bg-emerald-400' : 'bg-blue-400'}`} />
            <span className="text-slate-200 text-xs font-semibold">
              {isSerialConnected ? 'USB 序列埠掃描中' : '全域條碼掃描機監聽就緒'}
            </span>
          </div>
        </div>
        <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono">
          <span>即時防重刷 ON</span>
          <span className="text-blue-400 font-bold">說明書圖解 &rarr;</span>
        </div>
      </div>

    </div>
  );

  return (
    <>
      {/* Desktop & Laptop Static Sidebar */}
      <aside className="hidden lg:flex w-64 shrink-0 border-r border-slate-800 flex-col h-screen sticky top-0 z-30">
        {sidebarContent}
      </aside>

      {/* Mobile & Tablet Slide-out Drawer with Backdrop */}
      {isMobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          {/* Backdrop */}
          <div 
            className="fixed inset-0 bg-slate-950/70 backdrop-blur-xs transition-opacity"
            onClick={onCloseMobileMenu}
          />
          {/* Drawer content */}
          <div className="relative w-72 max-w-[85vw] h-full shadow-2xl z-10 animate-slide-in">
            {sidebarContent}
          </div>
        </div>
      )}
    </>
  );
};
