import React, { useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import {
  LayoutDashboard,
  Calculator,
  Route,
  Fuel,
  Wrench,
  BarChart3,
  Settings,
  Sun,
  Moon,
  WifiOff,
  Download,
  Car,
  MoreHorizontal,
  X,
  Clock,
} from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { useLicense } from '../../context/LicenseContext';
import { useAppData } from '../../hooks/useAppData';
import { usePwaInstall } from '../../hooks/usePwaInstall';
import { formatCairoDateTime, formatRemainingTimeArabic } from '../../utils/formatters';
import { InstallGuideModal } from '../pwa/InstallGuideModal';
import { WhatsAppSupportLink } from '../ui/WhatsAppSupportLink';

const NAV_ITEMS = [
  { to: '/', label: 'الرئيسية', icon: LayoutDashboard },
  { to: '/calculator', label: 'حاسبة المشوار', icon: Calculator },
  { to: '/trips', label: 'الرحلات', icon: Route },
  { to: '/fuel', label: 'البنزين', icon: Fuel },
  { to: '/maintenance', label: 'مصاريف العربية', icon: Wrench },
  { to: '/reports', label: 'التقارير', icon: BarChart3 },
  { to: '/settings', label: 'الإعدادات', icon: Settings },
];

const MOBILE_PRIMARY_NAV = NAV_ITEMS.slice(0, 4);
const MOBILE_MORE_NAV = NAV_ITEMS.slice(4);

export const AppShell: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { theme, toggleTheme } = useTheme();
  const { isPromotional, expiresAt } = useLicense();
  const { vehicle, settings, maintenanceReminders } = useAppData();
  const { canPromptInstall, isInstalled, isOnline, promptInstall } = usePwaInstall();
  const [moreOpen, setMoreOpen] = useState(false);
  const [installModalOpen, setInstallModalOpen] = useState(false);
  const location = useLocation();

  const urgentMaintCount = maintenanceReminders.filter(
    (r) => r.status === 'overdue' || r.status === 'upcoming'
  ).length;

  const isMoreActive = MOBILE_MORE_NAV.some((item) => location.pathname.startsWith(item.to));

  const handleInstallClick = async () => {
    if (canPromptInstall) {
      await promptInstall();
    } else {
      setInstallModalOpen(true);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-navy-950 text-slate-900 dark:text-slate-100 flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-72 lg:fixed lg:inset-y-0 lg:right-0 bg-navy-900 text-slate-100 border-l border-navy-800 z-30">
        <div className="p-5 border-b border-navy-800">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-emerald-400 to-emerald-600 flex items-center justify-center shadow-lg shadow-emerald-950/50">
              <Car className="w-6 h-6 text-navy-950" />
            </div>
            <div>
              <h1 className="text-lg font-extrabold tracking-tight text-white">Drive Profit</h1>
              <p className="text-xs text-slate-400">إدارة أرباح القيادة</p>
            </div>
          </div>

          <div className="mt-4 p-3 rounded-xl bg-navy-950/70 border border-navy-800">
            <div className="text-xs font-bold text-white truncate">{vehicle.name}</div>
            <div className="flex items-center justify-between mt-1.5 text-[11px] text-slate-400">
              <span>{vehicle.year} • {vehicle.fuelType}</span>
              <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 font-semibold">
                {settings.accountingMode === 'per_km' ? `${settings.operatingCostPerKm} ج.م/كم` : 'تكلفة فعلية'}
              </span>
            </div>
          </div>
        </div>

        <nav className="flex-1 p-3.5 space-y-1 overflow-y-auto" aria-label="التنقل الرئيسي">
          {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                `flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-semibold transition-all ${
                  isActive
                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                    : 'text-slate-300 hover:bg-navy-800/80 hover:text-white border border-transparent'
                }`
              }
            >
              <span className="flex items-center gap-3">
                <Icon className="w-5 h-5" />
                {label}
              </span>
              {to === '/maintenance' && urgentMaintCount > 0 && (
                <span className="px-2 py-0.5 text-[11px] font-bold rounded-full bg-amber-500 text-navy-950">
                  {urgentMaintCount}
                </span>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="p-4 border-t border-navy-800 space-y-2">
          <WhatsAppSupportLink
            size="sm"
            fullWidth
            onDarkSurface
            testId="sidebar-whatsapp-support-link"
          />
          {!isInstalled && (
            <button
              type="button"
              onClick={handleInstallClick}
              className="w-full flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-colors"
            >
              <Download className="w-4 h-4" />
              تثبيت التطبيق على الجهاز
            </button>
          )}
          <button
            type="button"
            onClick={toggleTheme}
            className="w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-navy-800 hover:bg-navy-700 text-slate-200 text-xs font-semibold transition-colors"
          >
            <span>{theme === 'dark' ? 'الوضع النهاري' : 'الوضع الليلي'}</span>
            {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col lg:pr-72 min-h-screen">
        {/* Mobile Top Bar */}
        <header className="lg:hidden sticky top-0 z-20 bg-white/90 dark:bg-navy-900/95 backdrop-blur-md border-b border-slate-200 dark:border-navy-800 safe-top">
          <div className="flex items-center justify-between px-4 py-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-emerald-400 to-emerald-600 flex items-center justify-center shrink-0">
                <Car className="w-5 h-5 text-navy-950" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-extrabold text-slate-900 dark:text-white leading-tight">
                  Drive Profit
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {vehicle.make} {vehicle.model} •{' '}
                  {settings.accountingMode === 'per_km'
                    ? `${settings.operatingCostPerKm} ج.م/كم`
                    : 'فعلي'}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <WhatsAppSupportLink
                size="sm"
                compactOnMobile
                testId="mobile-whatsapp-support-link"
              />
              {!isInstalled && (
                <button
                  type="button"
                  onClick={handleInstallClick}
                  className="p-2 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20 transition-colors"
                  aria-label="تثبيت التطبيق"
                  title="تثبيت التطبيق"
                >
                  <Download className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={toggleTheme}
                className="p-2 rounded-xl bg-slate-100 dark:bg-navy-800 text-slate-600 dark:text-slate-200 transition-colors"
                aria-label="تبديل المظهر"
              >
                {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
              </button>
            </div>
          </div>
        </header>

        {/* Offline Indicator */}
        {!isOnline && (
          <div className="bg-amber-500/15 border-b border-amber-500/30 px-4 py-2 text-xs font-semibold text-amber-800 dark:text-amber-200 flex items-center justify-center gap-2">
            <WifiOff className="w-4 h-4 shrink-0" />
            <span>أنت تعمل حالياً بدون اتصال بالإنترنت — جميع بياناتك محفوظة محلياً بأمان.</span>
          </div>
        )}

        {/* Promotional License Countdown Strip (Promotional Plan ONLY — Zero Change for Lifetime) */}
        {isPromotional && expiresAt && (
          <div className="bg-emerald-500/10 border-b border-emerald-500/25 px-4 py-2 text-xs font-semibold text-emerald-900 dark:text-emerald-200 flex flex-wrap items-center justify-center gap-2">
            <Clock className="w-3.5 h-3.5 shrink-0 text-emerald-500" />
            <span>
              ترخيص ترويجي نشط حتى {formatCairoDateTime(expiresAt)} (توقيت القاهرة) — المتبقي:{' '}
              <strong>{formatRemainingTimeArabic(expiresAt)}</strong>
            </span>
          </div>
        )}

        {/* Page Container */}
        <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 py-5 pb-24 lg:pb-8">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="التنقل السفلي"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 dark:bg-navy-900/95 backdrop-blur-md border-t border-slate-200 dark:border-navy-800 safe-bottom"
      >
        <div className="grid grid-cols-5 h-16">
          {MOBILE_PRIMARY_NAV.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              onClick={() => setMoreOpen(false)}
              className={({ isActive }) =>
                `flex flex-col items-center justify-center gap-1 text-[11px] font-semibold transition-colors ${
                  isActive
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-slate-500 dark:text-slate-400'
                }`
              }
            >
              <Icon className="w-5 h-5" />
              <span className="truncate max-w-[64px]">{label}</span>
            </NavLink>
          ))}
          <button
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
            className={`relative flex flex-col items-center justify-center gap-1 text-[11px] font-semibold transition-colors ${
              isMoreActive || moreOpen
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            {moreOpen ? <X className="w-5 h-5" /> : <MoreHorizontal className="w-5 h-5" />}
            <span>المزيد</span>
            {urgentMaintCount > 0 && !moreOpen && (
              <span className="absolute top-2 left-5 w-2.5 h-2.5 rounded-full bg-amber-500" />
            )}
          </button>
        </div>
      </nav>

      {/* Mobile More Menu Drawer */}
      {moreOpen && (
        <div
          className="lg:hidden fixed inset-0 z-20 bg-slate-950/60 backdrop-blur-xs"
          onClick={() => setMoreOpen(false)}
        >
          <div
            className="absolute bottom-16 inset-x-3 mb-2 rounded-2xl bg-white dark:bg-navy-900 border border-slate-200 dark:border-navy-700 p-2 shadow-2xl grid grid-cols-3 gap-2"
            onClick={(e) => e.stopPropagation()}
          >
            {MOBILE_MORE_NAV.map(({ to, label, icon: Icon }) => (
              <NavLink
                key={to}
                to={to}
                onClick={() => setMoreOpen(false)}
                className={({ isActive }) =>
                  `relative flex flex-col items-center justify-center gap-2 py-4 px-2 rounded-xl text-xs font-bold transition-colors ${
                    isActive
                      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                      : 'bg-slate-50 dark:bg-navy-800/70 text-slate-700 dark:text-slate-200'
                  }`
                }
              >
                <Icon className="w-6 h-6" />
                <span>{label}</span>
                {to === '/maintenance' && urgentMaintCount > 0 && (
                  <span className="absolute top-2 left-2 px-1.5 py-0.5 text-[10px] rounded-full bg-amber-500 text-navy-950 font-extrabold">
                    {urgentMaintCount}
                  </span>
                )}
              </NavLink>
            ))}
          </div>
        </div>
      )}

      <InstallGuideModal
        open={installModalOpen}
        onClose={() => setInstallModalOpen(false)}
        canPromptInstall={canPromptInstall}
        onPromptInstall={promptInstall}
      />
    </div>
  );
};
