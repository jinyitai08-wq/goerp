import React from 'react';
import { ShieldCheck, Loader2 } from 'lucide-react';

export const SplashScreen: React.FC = () => {
  return (
    <div className="min-h-screen bg-slate-950 flex flex-col justify-center items-center p-4 text-slate-100">
      <div className="flex flex-col items-center space-y-4">
        <div className="w-16 h-16 rounded-2xl bg-gradient-to-tr from-rose-600 to-amber-500 shadow-xl shadow-rose-600/20 flex items-center justify-center animate-pulse">
          <ShieldCheck className="w-8 h-8 text-white" />
        </div>
        <h2 className="text-xl font-bold tracking-tight text-white">台灣彩券 WMS 進銷存系統</h2>
        <div className="flex items-center space-x-2 text-sm text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin text-rose-500" />
          <span>正在載入認證與資料庫安全性閘門...</span>
        </div>
      </div>
    </div>
  );
};
