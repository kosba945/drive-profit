import React from 'react';
import { Loader2, Car } from 'lucide-react';
import { useLicense } from '../../context/LicenseContext';
import { ActivationScreen } from './ActivationScreen';

export const LicenseGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { status } = useLicense();

  if (status === 'loading') {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-navy-950 flex flex-col items-center justify-center gap-3 p-4">
        <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-emerald-400 to-emerald-600 flex items-center justify-center shadow-lg">
          <Car className="w-8 h-8 text-navy-950" />
        </div>
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-600 dark:text-slate-300">
          <Loader2 className="w-4 h-4 animate-spin text-emerald-500" />
          <span>جاري التحقق من الترخيص...</span>
        </div>
      </div>
    );
  }

  if (status !== 'active') {
    return <ActivationScreen />;
  }

  return <>{children}</>;
};
