import React from 'react';
import { 
  LayoutDashboard, 
  ShoppingCart, 
  Camera, 
  Layers, 
  BarChart3, 
  Settings, 
  Truck, 
  ArrowLeftRight,
  ShieldCheck,
  Building2
} from 'lucide-react';
import { UserAccount } from '../types';

interface MobileBottomNavProps {
  activeTab: string;
  onSelectTab: (tab: string) => void;
  onOpenScanner?: () => void;
  currentUser: UserAccount;
}

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  activeTab,
  onSelectTab,
  currentUser
}) => {
  const isAdmin = currentUser.role === 'admin' || currentUser.role === 'hq_admin';

  return (
    <div className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-slate-900/95 backdrop-blur-md border-t border-slate-850 px-2 py-1.5 shadow-2xl safe-area-bottom">
      <div className="flex items-center justify-around">
        
        <button
          onClick={() => onSelectTab('dashboard')}
          className={`flex flex-col items-center py-1 px-2.5 rounded-xl transition ${
            activeTab === 'dashboard'
              ? 'text-blue-400 font-bold'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <LayoutDashboard className="w-5 h-5 mb-0.5" />
          <span className="text-[10px]">{isAdmin ? '總儀表板' : '門市庫存'}</span>
        </button>

        <button
          onClick={() => onSelectTab('purchases')}
          className={`flex flex-col items-center py-1 px-2.5 rounded-xl transition ${
            activeTab === 'purchases'
              ? 'text-amber-400 font-bold'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Truck className="w-5 h-5 mb-0.5" />
          <span className="text-[10px]">{isAdmin ? '各店進貨' : '門市進貨'}</span>
        </button>

        <button
          onClick={() => onSelectTab('sales')}
          className={`flex flex-col items-center py-1 px-2.5 rounded-xl transition ${
            activeTab === 'sales'
              ? 'text-emerald-400 font-bold'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <ShoppingCart className="w-5 h-5 mb-0.5" />
          <span className="text-[10px]">{isAdmin ? '櫃台收銀' : '收銀日結'}</span>
        </button>

        <button
          onClick={() => onSelectTab('reports')}
          className={`flex flex-col items-center py-1 px-2.5 rounded-xl transition ${
            activeTab === 'reports'
              ? 'text-purple-400 font-bold'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <BarChart3 className="w-5 h-5 mb-0.5" />
          <span className="text-[10px]">{isAdmin ? '營收報表' : '進銷存報表'}</span>
        </button>

      </div>
    </div>
  );
};
