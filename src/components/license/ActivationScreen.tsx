import React, { useState } from 'react';
import {
  Car,
  KeyRound,
  ShieldCheck,
  WifiOff,
  AlertTriangle,
  Copy,
  Check,
  Loader2,
  Sun,
  Moon,
  Clock,
  Download,
} from 'lucide-react';
import { useLicense } from '../../context/LicenseContext';
import { useTheme } from '../../context/ThemeContext';
import { usePwaInstall } from '../../hooks/usePwaInstall';
import { normalizeActivationInput } from '../../license/receiptCrypto';
import { exportDatabaseToJson, triggerJsonDownload } from '../../db/backup';
import { formatCairoDateTime } from '../../utils/formatters';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';

export const ActivationScreen: React.FC = () => {
  const { status, expiresAt, deviceId, noticeMessage, isConfigured, activate } = useLicense();
  const { theme, toggleTheme } = useTheme();
  const { isOnline } = usePwaInstall();

  const [licenseKey, setLicenseKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [exportingBackup, setExportingBackup] = useState(false);
  const [backupMessage, setBackupMessage] = useState<string | null>(null);

  const isExpired = status === 'expired';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    const trimmed = licenseKey.trim();
    if (!trimmed) {
      setError('يرجى إدخال مفتاح التفعيل أو كود العرض.');
      return;
    }

    setSubmitting(true);
    try {
      const result = await activate(trimmed);
      if (!result.ok) {
        setError(result.message || 'تعذر تفعيل الترخيص.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyDeviceId = async () => {
    try {
      await navigator.clipboard.writeText(deviceId);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleExportBackup = async () => {
    if (exportingBackup) return;
    setExportingBackup(true);
    setBackupMessage(null);
    try {
      const json = await exportDatabaseToJson();
      triggerJsonDownload(json);
      setBackupMessage('تم تصدير النسخة الاحتياطية لبياناتك بنجاح.');
    } catch {
      setBackupMessage('تعذر تصدير النسخة الاحتياطية حالياً.');
    } finally {
      setExportingBackup(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-navy-950 text-slate-900 dark:text-slate-100 flex flex-col items-center justify-center p-4 relative">
      {/* Theme Toggle */}
      <button
        type="button"
        onClick={toggleTheme}
        className="absolute top-4 left-4 p-2.5 rounded-xl bg-white dark:bg-navy-900 border border-slate-200 dark:border-navy-700 text-slate-600 dark:text-slate-200 shadow-xs transition-colors"
        aria-label="تبديل المظهر"
      >
        {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
      </button>

      <div className="w-full max-w-md space-y-5">
        {/* Brand Header */}
        <div className="text-center space-y-2">
          <div className="w-16 h-16 mx-auto rounded-2xl bg-gradient-to-br from-emerald-400 to-emerald-600 flex items-center justify-center shadow-xl shadow-emerald-950/30">
            <Car className="w-9 h-9 text-navy-950" />
          </div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">
            Drive Profit
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            تفعيل الترخيص الدائم (مدى الحياة) لجهاز واحد
          </p>
        </div>

        <Card padding="lg" className="space-y-4">
          {!isOnline && (
            <div className="p-3.5 rounded-xl bg-amber-500/15 border border-amber-500/35 flex items-start gap-2.5 text-xs font-semibold text-amber-800 dark:text-amber-200">
              <WifiOff className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                لا يوجد اتصال بالإنترنت حالياً. التفعيل لأول مرة يتطلب إنترنت، وبعد التفعيل سيعمل
                التطبيق بالكامل بدون إنترنت.
              </span>
            </div>
          )}

          {!isConfigured && (
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-start gap-2.5 text-xs text-amber-800 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                متغيرات بيئة Supabase غير مضبوطة بعد (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`,
                `VITE_LICENSE_PUBLIC_KEY`).
              </span>
            </div>
          )}

          {isExpired ? (
            <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/35 space-y-3">
              <div className="flex items-start gap-2.5 text-xs font-semibold text-amber-900 dark:text-amber-200">
                <Clock className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
                <div className="space-y-1">
                  <div className="font-extrabold text-sm">انتهت صلاحية الترخيص الترويجي</div>
                  <p className="font-normal leading-relaxed">
                    انتهت الحملة الترويجية في{' '}
                    <strong>
                      {expiresAt ? formatCairoDateTime(expiresAt) : '٢ مارس ٢٠٢٧، ١١:٥٩:٥٩ م'}
                    </strong>{' '}
                    (توقيت القاهرة). جميع رحلاتك وسجلاتك محفوظة بأمان على جهازك ولم يتم حذف أي
                    بيانات.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                fullWidth
                disabled={exportingBackup}
                onClick={handleExportBackup}
              >
                <Download className="w-4 h-4" />
                {exportingBackup ? 'جاري التصدير...' : 'تصدير نسخة احتياطية من بياناتك (JSON)'}
              </Button>
              {backupMessage && (
                <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 text-center">
                  {backupMessage}
                </p>
              )}
            </div>
          ) : (
            (status === 'revoked' || noticeMessage) &&
            !error && (
              <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-start gap-2.5 text-xs font-semibold text-rose-700 dark:text-rose-300">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{noticeMessage || 'تم إلغاء الترخيص على هذا الجهاز.'}</span>
              </div>
            )
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="license-key-input"
                className="block text-sm font-bold text-slate-800 dark:text-slate-100 mb-2"
              >
                {isExpired ? 'أدخل مفتاح ترخيص مدى الحياة للاستمرار' : 'مفتاح التفعيل أو كود العرض'}
              </label>
              <div className="relative">
                <KeyRound className="w-5 h-5 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="license-key-input"
                  type="text"
                  dir="ltr"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  placeholder="DP-XXXX-XXXX-XXXX"
                  value={licenseKey}
                  onChange={(e) => {
                    setLicenseKey(e.target.value.toUpperCase());
                    if (error) setError(null);
                  }}
                  onBlur={() => {
                    if (licenseKey.trim()) {
                      setLicenseKey(normalizeActivationInput(licenseKey));
                    }
                  }}
                  className="w-full rounded-xl bg-slate-50 dark:bg-navy-950/90 border border-slate-300 dark:border-navy-700 focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/20 pr-11 pl-4 py-3 text-center font-mono text-base font-bold tracking-widest text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none transition-all"
                />
              </div>
              {!isExpired && (
                <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                  يدعم مفاتيح مدى الحياة (<span dir="ltr" className="font-mono">DP-XXXX-XXXX-XXXX</span>) وأكواد العروض الترويجية النشطة.
                </p>
              )}
              {error && (
                <p
                  role="alert"
                  className="mt-2 text-xs font-semibold text-rose-600 dark:text-rose-400 leading-relaxed"
                >
                  {error}
                </p>
              )}
            </div>

            <Button
              type="submit"
              variant="emerald"
              size="lg"
              fullWidth
              disabled={submitting || !isOnline || !isConfigured}
            >
              {submitting ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  جاري التحقق والتفعيل...
                </>
              ) : (
                <>
                  <ShieldCheck className="w-5 h-5" />
                  تفعيل الترخيص الدائم
                </>
              )}
            </Button>
          </form>

          <div className="pt-3 border-t border-slate-100 dark:border-navy-800 space-y-2 text-xs text-slate-500 dark:text-slate-400">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
              <span>تفعيل مرة واحدة فقط — يعمل التطبيق بدون إنترنت بعد التفعيل.</span>
            </div>
            <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 dark:bg-navy-950/70 border border-slate-200 dark:border-navy-800">
              <div className="min-w-0">
                <div className="text-[11px] text-slate-400">معرّف هذا الجهاز (للدعم الفني)</div>
                <div className="font-mono text-[11px] text-slate-700 dark:text-slate-300 truncate" dir="ltr">
                  {deviceId}
                </div>
              </div>
              <button
                type="button"
                onClick={handleCopyDeviceId}
                className="p-2 rounded-lg hover:bg-slate-200/70 dark:hover:bg-navy-800 text-slate-600 dark:text-slate-300 shrink-0"
                aria-label="نسخ معرّف الجهاز"
              >
                {copied ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
              </button>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
};
