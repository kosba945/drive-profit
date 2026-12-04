import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Calculator,
  Car,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Fuel,
  Gift,
  Info,
  KeyRound,
  Loader2,
  MessageCircle,
  Moon,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sun,
  User,
  WifiOff,
} from 'lucide-react';
import { useLicense } from '../../context/LicenseContext';
import { useTheme } from '../../context/ThemeContext';
import { usePwaInstall } from '../../hooks/usePwaInstall';
import { exportDatabaseToJson, triggerJsonDownload } from '../../db/backup';
import {
  applyMandatoryClientUpdate,
  checkForMandatoryClientUpdate,
} from '../../license/licenseService';
import { normalizeCustomerName, normalizeEgyptianPhone } from '../../license/phone';
import {
  isValidLicenseKeyFormat,
  isValidPromoCodeFormat,
  normalizeActivationInput,
} from '../../license/receiptCrypto';
import { formatCairoDateTime } from '../../utils/formatters';
import { Button } from '../ui/Button';

export const WHATSAPP_SUPPORT_URL = 'https://wa.me/201020686336';

const BENEFITS = [
  { icon: Calculator, label: 'حساب ربح كل مشوار' },
  { icon: Fuel, label: 'متابعة الوقود والصيانة' },
  { icon: BarChart3, label: 'تقارير وإحصائيات دقيقة' },
] as const;

const EgyptFlagBadge: React.FC = () => (
  <svg
    viewBox="0 0 24 16"
    className="w-5 h-3.5 rounded-[2px] shadow-xs shrink-0"
    aria-hidden="true"
  >
    <rect width="24" height="5.33" y="0" fill="#CE1126" />
    <rect width="24" height="5.34" y="5.33" fill="#FFFFFF" />
    <rect width="24" height="5.33" y="10.67" fill="#111111" />
    <circle cx="12" cy="8" r="1.4" fill="#C09300" />
  </svg>
);

export const ActivationScreen: React.FC = () => {
  const { status, expiresAt, noticeMessage, isConfigured, activate } = useLicense();
  const { theme, toggleTheme } = useTheme();
  const { isOnline } = usePwaInstall();

  const [licenseKey, setLicenseKey] = useState('');
  const [fullName, setFullName] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [updateRequired, setUpdateRequired] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [exportingBackup, setExportingBackup] = useState(false);
  const [backupMessage, setBackupMessage] = useState<string | null>(null);

  const isExpired = status === 'expired';

  const { isLifetimeFormat, isPromoFormat, isRecognizedFormat } = useMemo(() => {
    const normalized = normalizeActivationInput(licenseKey);
    const lifetime = isValidLicenseKeyFormat(normalized);
    const promo = !lifetime && isValidPromoCodeFormat(normalized);
    return {
      isLifetimeFormat: lifetime,
      isPromoFormat: promo,
      isRecognizedFormat: lifetime || promo,
    };
  }, [licenseKey]);

  useEffect(() => {
    if (!isPromoFormat || !isOnline) return;
    let cancelled = false;
    void checkForMandatoryClientUpdate().then((res) => {
      if (!cancelled && res.updateRequired) {
        setUpdateRequired(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isPromoFormat, isOnline]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSuccessMessage(null);

    const trimmed = licenseKey.trim();
    if (!trimmed) {
      setError('يرجى إدخال مفتاح التفعيل أو كود العرض.');
      return;
    }

    const normalized = normalizeActivationInput(trimmed);
    const isLifetime = isValidLicenseKeyFormat(normalized);
    const isPromo = !isLifetime && isValidPromoCodeFormat(normalized);

    if (!isLifetime && !isPromo) {
      setError(
        'صيغة مفتاح التفعيل غير صحيحة. تأكد من إدخال مفتاح مدى الحياة أو كود العرض بشكل صحيح.'
      );
      return;
    }

    let normalizedName: string | null = null;
    let normalizedPhone: string | null = null;
    if (isPromo) {
      normalizedName = normalizeCustomerName(fullName);
      if (!normalizedName) {
        setError('يرجى إدخال الاسم بالكامل بشكل صحيح (حرفان على الأقل).');
        return;
      }
      normalizedPhone = normalizeEgyptianPhone(phoneInput);
      if (!normalizedPhone) {
        setError('يرجى إدخال رقم موبايل مصري صحيح (مثال: 010XXXXXXXX أو 10XXXXXXXX).');
        return;
      }
    }

    setSubmitting(true);
    try {
      if (isPromo) {
        const updateStatus = await checkForMandatoryClientUpdate();
        if (updateStatus.updateRequired) {
          setUpdateRequired(true);
          setError('يتوفر تحديث جديد للتطبيق مطلوب قبل تفعيل العرض الترويجي. يرجى تحديث الصفحة الآن.');
          return;
        }
      }

      const result = isPromo
        ? await activate(trimmed, {
            customerName: normalizedName ?? undefined,
            customerPhone: normalizedPhone ?? undefined,
          })
        : await activate(trimmed);

      if (result.ok) {
        setSuccessMessage('تم تفعيل الترخيص بنجاح! جاري فتح التطبيق...');
      } else {
        if (result.code === 'CLIENT_UPDATE_REQUIRED') {
          setUpdateRequired(true);
        }
        setError(result.message || 'تعذر تفعيل الترخيص.');
      }
    } finally {
      setSubmitting(false);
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
    <div
      dir="rtl"
      className="min-h-screen relative overflow-hidden bg-slate-100 dark:bg-[#060d1c] text-slate-900 dark:text-slate-100 flex flex-col items-center justify-center px-4 py-8 sm:py-10"
    >
      {/* Subtle Ambient Deep Navy + Emerald Gradients */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 overflow-hidden"
      >
        <div className="hidden dark:block absolute -top-36 -left-24 w-[34rem] h-[34rem] rounded-full bg-emerald-500/12 blur-3xl" />
        <div className="hidden dark:block absolute -bottom-40 -right-24 w-[30rem] h-[30rem] rounded-full bg-navy-600/20 blur-3xl" />
        <div className="hidden dark:block absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(16,185,129,0.08),transparent_55%)]" />
      </div>

      {/* Theme Toggle */}
      <button
        type="button"
        onClick={toggleTheme}
        className="fixed top-4 left-4 z-20 p-2.5 rounded-xl bg-white/90 dark:bg-[#0d182d]/90 border border-slate-200 dark:border-slate-700/70 text-slate-600 dark:text-slate-200 shadow-sm hover:border-emerald-500/40 transition-colors"
        aria-label="تبديل المظهر"
      >
        {theme === 'dark' ? (
          <Sun className="w-4 h-4 text-amber-400" />
        ) : (
          <Moon className="w-4 h-4" />
        )}
      </button>

      <div className="relative z-10 w-full max-w-[32rem] space-y-5">
        {/* Brand Header */}
        <header className="text-center space-y-2.5">
          <div
            data-testid="activation-brand-logo"
            className="w-16 h-16 mx-auto rounded-2xl bg-gradient-to-br from-emerald-400 to-emerald-600 flex items-center justify-center shadow-[0_10px_35px_rgba(16,185,129,0.35)] ring-1 ring-emerald-300/30"
          >
            <Car className="w-9 h-9 text-navy-950" />
          </div>
          <div className="space-y-1">
            <h1 className="text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white">
              Drive Profit
            </h1>
            <p className="text-sm font-medium text-slate-600 dark:text-slate-300">
              إدارة أرباح القيادة والتنقل بذكاء
            </p>
          </div>
        </header>

        {/* Compact 3-Card Benefits Strip */}
        <section
          aria-label="مزايا التطبيق"
          className="grid grid-cols-3 gap-2 sm:gap-3"
        >
          {BENEFITS.map(({ icon: Icon, label }) => (
            <div
              key={label}
              className="rounded-2xl bg-white/90 dark:bg-[#0d182d]/80 backdrop-blur-md border border-slate-200 dark:border-slate-700/60 px-2.5 py-3 text-center flex flex-col items-center justify-center gap-1.5 shadow-sm"
            >
              <Icon className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="text-[11px] sm:text-xs font-bold leading-snug text-slate-700 dark:text-slate-200">
                {label}
              </span>
            </div>
          ))}
        </section>

        {/* Main Activation Card */}
        <main className="rounded-3xl bg-white/95 dark:bg-[#0d182d]/90 backdrop-blur-xl border border-slate-200 dark:border-slate-700/60 shadow-2xl p-5 sm:p-7 space-y-5">
          {/* Card Heading */}
          <div className="text-center space-y-1">
            <div className="inline-flex items-center justify-center gap-2">
              <ShieldCheck className="w-6 h-6 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <h2 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white">
                تفعيل الترخيص
              </h2>
            </div>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
              {isExpired
                ? 'أدخل مفتاح ترخيص مدى الحياة للاستمرار في استخدام التطبيق'
                : 'أدخل كود التفعيل الخاص بك للاستمتاع بكامل مزايا التطبيق'}
            </p>
          </div>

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
            <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/35 space-y-3">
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

          {/* Activation Form */}
          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <div>
              <label htmlFor="license-key-input" className="sr-only">
                {isExpired ? 'مفتاح ترخيص مدى الحياة' : 'مفتاح التفعيل أو كود العرض'}
              </label>
              <div
                className={`relative flex items-center rounded-xl bg-slate-50 dark:bg-[#091224] border transition-all ${
                  isRecognizedFormat
                    ? 'border-emerald-500 ring-2 ring-emerald-500/20'
                    : 'border-slate-300 dark:border-slate-700 focus-within:border-emerald-500 focus-within:ring-4 focus-within:ring-emerald-500/15'
                }`}
              >
                <KeyRound className="w-5 h-5 text-slate-400 mr-3.5 shrink-0 pointer-events-none" />
                <input
                  id="license-key-input"
                  data-testid="license-key-input"
                  type="text"
                  dir="ltr"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  placeholder="DP-XXXX-XXXX-XXXX أو كود العرض"
                  value={licenseKey}
                  onChange={(e) => {
                    setLicenseKey(e.target.value.toUpperCase());
                    if (error) setError(null);
                    if (successMessage) setSuccessMessage(null);
                  }}
                  onBlur={() => {
                    if (licenseKey.trim()) {
                      setLicenseKey(normalizeActivationInput(licenseKey));
                    }
                  }}
                  className="w-full bg-transparent px-3 py-3.5 text-center font-mono text-base font-bold tracking-widest text-slate-900 dark:text-white placeholder:font-sans placeholder:text-xs sm:placeholder:text-sm placeholder:font-medium placeholder:tracking-normal placeholder:text-slate-400 focus:outline-none"
                />
                {isRecognizedFormat ? (
                  <CheckCircle2
                    className="w-5 h-5 text-emerald-500 ml-3.5 shrink-0"
                    aria-hidden="true"
                  />
                ) : (
                  <span className="w-5 ml-3.5 shrink-0" aria-hidden="true" />
                )}
              </div>

              {!isPromoFormat && (
                <p className="mt-2 text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 text-center">
                  {isLifetimeFormat
                    ? 'تم التعرف على مفتاح ترخيص مدى الحياة — يعمل بدون إنترنت بعد التفعيل.'
                    : 'يدعم مفاتيح مدى الحياة (DP-XXXX-XXXX-XXXX) وأكواد الحملات الترويجية النشطة.'}
                </p>
              )}
            </div>

            {/* Promotional Banner + Conditional Customer Name & Egyptian Mobile Section */}
            {isPromoFormat && (
              <div className="space-y-3.5" data-testid="promo-phone-section">
                <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/35 px-3.5 py-2.5 text-center space-y-0.5">
                  <div className="inline-flex items-center justify-center gap-1.5 text-xs sm:text-sm font-extrabold text-emerald-700 dark:text-emerald-300">
                    <Gift className="w-4 h-4 shrink-0" />
                    <span>عرض ترويجي نشط</span>
                  </div>
                  <p className="text-[11px] sm:text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    ترخيص حملة ترويجية لجهاز واحد — أدخل اسمك بالكامل ورقم الموبايل المصري لاستكمال
                    التفعيل.
                  </p>
                </div>

                <div className="space-y-2">
                  <label
                    htmlFor="promo-name-input"
                    className="block text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100"
                  >
                    الاسم بالكامل <span className="text-rose-500">*</span>
                  </label>

                  <div className="relative flex items-center rounded-xl bg-slate-50 dark:bg-[#091224] border border-slate-300 dark:border-slate-700 focus-within:border-emerald-500 focus-within:ring-4 focus-within:ring-emerald-500/15 overflow-hidden transition-all">
                    <User className="w-4 h-4 text-slate-400 mr-3.5 shrink-0 pointer-events-none" />
                    <input
                      id="promo-name-input"
                      data-testid="promo-name-input"
                      type="text"
                      dir="rtl"
                      autoComplete="name"
                      maxLength={120}
                      placeholder="مثال: أحمد محمد علي"
                      value={fullName}
                      onChange={(e) => {
                        setFullName(e.target.value);
                        if (error) setError(null);
                      }}
                      className="w-full bg-transparent px-3 py-3 text-right text-sm sm:text-base font-semibold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <label
                    htmlFor="promo-phone-input"
                    className="block text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100"
                  >
                    رقم الموبايل <span className="text-rose-500">*</span>
                  </label>

                  <div className="flex items-stretch rounded-xl bg-slate-50 dark:bg-[#091224] border border-slate-300 dark:border-slate-700 focus-within:border-emerald-500 focus-within:ring-4 focus-within:ring-emerald-500/15 overflow-hidden transition-all">
                    <div className="relative flex-1 flex items-center">
                      <Smartphone className="w-4 h-4 text-slate-400 mr-3.5 shrink-0 pointer-events-none" />
                      <input
                        id="promo-phone-input"
                        data-testid="promo-phone-input"
                        type="tel"
                        inputMode="numeric"
                        dir="ltr"
                        autoComplete="tel"
                        placeholder="10 XXXX XXXX"
                        value={phoneInput}
                        onChange={(e) => {
                          setPhoneInput(e.target.value);
                          if (error) setError(null);
                        }}
                        className="w-full bg-transparent px-3 py-3 text-left font-mono text-sm sm:text-base font-semibold tracking-wide text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none"
                      />
                    </div>
                    <div
                      dir="ltr"
                      className="flex items-center gap-2 px-3 border-r border-slate-200 dark:border-slate-700/70 bg-slate-100/80 dark:bg-[#0f1b33]/90 text-xs sm:text-sm font-bold text-slate-700 dark:text-slate-200 shrink-0"
                    >
                      <EgyptFlagBadge />
                      <span>+20</span>
                    </div>
                  </div>

                  <div className="flex items-start gap-2 text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 leading-relaxed pt-0.5">
                    <Info className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                    <span>
                      نطلب بياناتك لإدارة الحملة الترويجية وتقديم الدعم الفني والتواصل بخصوص
                      التحديثات المهمة للخدمة فقط.
                    </span>
                  </div>
                </div>
              </div>
            )}

            {successMessage && (
              <div
                role="status"
                className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/40 flex items-center gap-2 text-xs font-bold text-emerald-700 dark:text-emerald-300"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{successMessage}</span>
              </div>
            )}

            {updateRequired && (
              <div
                data-testid="mandatory-update-banner"
                role="alert"
                className="p-3.5 rounded-xl bg-amber-500/15 border border-amber-500/45 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs font-bold text-amber-800 dark:text-amber-200"
              >
                <div className="flex items-start gap-2">
                  <RefreshCw className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-300" />
                  <span>
                    يتوفر إصدار أحدث من التطبيق مطلوب لإكمال تفعيل العرض الترويجي وحفظ بياناتك بأمان.
                  </span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="emerald"
                  data-testid="mandatory-update-refresh-btn"
                  onClick={() => void applyMandatoryClientUpdate()}
                  className="shrink-0"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  تحديث التطبيق الآن
                </Button>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/35 flex items-start gap-2 text-xs font-semibold text-rose-600 dark:text-rose-400 leading-relaxed"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <Button
              type="submit"
              variant="emerald"
              size="lg"
              fullWidth
              data-testid="activate-submit-btn"
              disabled={submitting || !isOnline || !isConfigured}
              className="py-3.5 text-base font-extrabold bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-400 hover:to-emerald-500 text-white shadow-lg shadow-emerald-500/25"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  جاري التحقق والتفعيل...
                </>
              ) : (
                <>
                  <ShieldCheck className="w-5 h-5" />
                  تفعيل الترخيص الآن
                </>
              )}
            </Button>
          </form>

          {/* WhatsApp Support Card (replaces visible Device ID) */}
          <div
            data-testid="whatsapp-support-card"
            className="rounded-2xl bg-slate-50 dark:bg-[#091224]/90 border border-slate-200 dark:border-slate-700/60 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
          >
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-10 h-10 rounded-full bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
                <MessageCircle className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
              </div>
              <div className="space-y-0.5 min-w-0">
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  تحتاج مساعدة؟
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  فريق الدعم جاهز لمساعدتك في التفعيل أو استخدام التطبيق.
                </p>
              </div>
            </div>

            <a
              href={WHATSAPP_SUPPORT_URL}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="whatsapp-support-link"
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-emerald-500/45 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-xs font-extrabold whitespace-nowrap transition-colors shrink-0"
            >
              <MessageCircle className="w-4 h-4" />
              <span>تواصل عبر واتساب</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </main>
      </div>
    </div>
  );
};
