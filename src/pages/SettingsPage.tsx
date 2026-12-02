import React, { useEffect, useRef, useState } from 'react';
import {
  Car,
  Settings as SettingsIcon,
  ShieldCheck,
  Download,
  Upload,
  Smartphone,
  CheckCircle2,
  AlertTriangle,
  Save,
  KeyRound,
  RefreshCw,
  Copy,
  Check,
} from 'lucide-react';
import { useAppData } from '../hooks/useAppData';
import { usePwaInstall } from '../hooks/usePwaInstall';
import { useToast } from '../context/ToastContext';
import { useLicense } from '../context/LicenseContext';
import { DEFAULT_SETTINGS_ID, db } from '../db/database';
import {
  exportDatabaseToJson,
  restoreDatabaseFromBackup,
  triggerJsonDownload,
  validateBackupJson,
  type BackupValidationResult,
} from '../db/backup';
import {
  formatCairoDateTime,
  formatDateTimeEgypt,
  formatRemainingTimeArabic,
} from '../utils/formatters';
import { PageHeader } from '../components/layout/PageHeader';
import { Card } from '../components/ui/Card';
import { Input } from '../components/ui/Input';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { InstallGuideModal } from '../components/pwa/InstallGuideModal';
import type { AccountingMode } from '../types/models';

export const SettingsPage: React.FC = () => {
  const { vehicle, settings } = useAppData();
  const { canPromptInstall, isInstalled, isOnline, promptInstall } = usePwaInstall();
  const { showToast } = useToast();
  const { licenseInfo, isPromotional, expiresAt, deviceId, activatedAt, lastVerifiedAt, verifyNow } =
    useLicense();

  const [verifyingLicense, setVerifyingLicense] = useState(false);
  const [copiedDeviceId, setCopiedDeviceId] = useState(false);

  // Vehicle state
  const [vehicleName, setVehicleName] = useState(vehicle.name);
  const [make, setMake] = useState(vehicle.make);
  const [model, setModel] = useState(vehicle.model);
  const [generation, setGeneration] = useState(vehicle.generation);
  const [year, setYear] = useState(String(vehicle.year));
  const [fuelType, setFuelType] = useState(vehicle.fuelType);

  // Financial settings state
  const [commissionRate, setCommissionRate] = useState(String(settings.commissionRate));
  const [operatingCostPerKm, setOperatingCostPerKm] = useState(String(settings.operatingCostPerKm));
  const [fuelPrice, setFuelPrice] = useState(String(settings.fuelPrice));
  const [fuelConsumption, setFuelConsumption] = useState(String(settings.fuelConsumption));
  const [weeklyTarget, setWeeklyTarget] = useState(String(settings.weeklyTarget));
  const [accountingMode, setAccountingMode] = useState<AccountingMode>(settings.accountingMode);
  const [profitableThreshold, setProfitableThreshold] = useState(
    String(settings.profitableThresholdPerKm)
  );
  const [lowProfitThreshold, setLowProfitThreshold] = useState(
    String(settings.lowProfitThresholdPerKm)
  );

  const [saving, setSaving] = useState(false);
  const [installModalOpen, setInstallModalOpen] = useState(false);

  // Import state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingImport, setPendingImport] = useState<BackupValidationResult | null>(null);
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    setVehicleName(vehicle.name);
    setMake(vehicle.make);
    setModel(vehicle.model);
    setGeneration(vehicle.generation);
    setYear(String(vehicle.year));
    setFuelType(vehicle.fuelType);
  }, [vehicle]);

  useEffect(() => {
    setCommissionRate(String(settings.commissionRate));
    setOperatingCostPerKm(String(settings.operatingCostPerKm));
    setFuelPrice(String(settings.fuelPrice));
    setFuelConsumption(String(settings.fuelConsumption));
    setWeeklyTarget(String(settings.weeklyTarget));
    setAccountingMode(settings.accountingMode);
    setProfitableThreshold(String(settings.profitableThresholdPerKm));
    setLowProfitThreshold(String(settings.lowProfitThresholdPerKm));
  }, [settings]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);

    try {
      const parsedCommission = Math.max(0, parseFloat(commissionRate) || 0);
      const parsedOpCost = Math.max(0, parseFloat(operatingCostPerKm) || 0);
      const parsedFuelPrice = Math.max(0, parseFloat(fuelPrice) || 0);
      const parsedFuelCons = Math.max(0, parseFloat(fuelConsumption) || 0);
      const parsedWeeklyTarget = Math.max(0, parseFloat(weeklyTarget) || 0);
      const parsedProfThresh = Math.max(0, parseFloat(profitableThreshold) || 0);
      const parsedLowThresh = Math.max(0, parseFloat(lowProfitThreshold) || 0);

      await db.transaction('rw', db.vehicles, db.settings, async () => {
        await db.vehicles.put({
          ...vehicle,
          name: vehicleName.trim() || `${make} ${model}`,
          make: make.trim() || 'Mercedes-Benz',
          model: model.trim() || 'C280',
          generation: generation.trim(),
          year: parseInt(year, 10) || 2008,
          fuelType: fuelType.trim() || 'بنزين 95',
          defaultCommission: parsedCommission,
          operatingCostPerKm: parsedOpCost,
          accountingMode,
        });

        await db.settings.put({
          ...settings,
          id: DEFAULT_SETTINGS_ID,
          commissionRate: parsedCommission,
          operatingCostPerKm: parsedOpCost,
          fuelPrice: parsedFuelPrice,
          fuelConsumption: parsedFuelCons,
          weeklyTarget: parsedWeeklyTarget,
          accountingMode,
          profitableThresholdPerKm: parsedProfThresh,
          lowProfitThresholdPerKm: parsedLowThresh,
        });
      });

      showToast('تم حفظ الإعدادات وملف السيارة بنجاح. الرحلات القديمة تحتفظ بلقطاتها الأصلية.');
    } catch (err) {
      console.error(err);
      showToast('حدث خطأ أثناء حفظ الإعدادات.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleExportBackup = async () => {
    try {
      const payload = await exportDatabaseToJson();
      triggerJsonDownload(payload);
      showToast('تم تصدير النسخة الاحتياطية (JSON) بنجاح.');
    } catch (err) {
      console.error(err);
      showToast('تعذر تصدير النسخة الاحتياطية.', 'error');
    }
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const validation = validateBackupJson(text);
      if (!validation.valid) {
        showToast(validation.error || 'ملف غير صالح.', 'error');
      } else {
        setPendingImport(validation);
      }
    } catch {
      showToast('تعذر قراءة الملف المختار.', 'error');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingImport?.payload) return;
    setRestoring(true);
    try {
      await restoreDatabaseFromBackup(pendingImport.payload);
      showToast('تم استعادة النسخة الاحتياطية بنجاح.');
      setPendingImport(null);
    } catch (err) {
      console.error(err);
      showToast('حدث خطأ أثناء استعادة البيانات.', 'error');
    } finally {
      setRestoring(false);
    }
  };

  const needsBackupReminder = (() => {
    if (!settings.lastBackupAt) return true;
    const daysSince =
      (Date.now() - new Date(settings.lastBackupAt).getTime()) / (1000 * 60 * 60 * 24);
    return daysSince >= (settings.backupReminderDays || 7);
  })();

  return (
    <div className="space-y-5">
      <PageHeader
        title="الإعدادات وملف السيارة"
        subtitle="تخصيص بيانات السيارة، وضع المحاسبة، حدود الربحية، والنسخ الاحتياطي"
      />

      <form onSubmit={handleSaveSettings} className="space-y-5">
        {/* Accounting Mode Selector */}
        <Card>
          <h2 className="text-base font-bold text-slate-900 dark:text-white mb-1 flex items-center gap-2">
            <SettingsIcon className="w-5 h-5 text-emerald-500" />
            وضع المحاسبة المالية
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">
            اختر الطريقة الأنسب لحساب ربحيتك. التغيير لا يمسح البيانات وجميع الرحلات تحتفظ بلقطتها الأصلية.
          </p>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <button
              type="button"
              onClick={() => setAccountingMode('per_km')}
              className={`text-right p-4 rounded-2xl border-2 transition-all ${
                accountingMode === 'per_km'
                  ? 'border-emerald-500 bg-emerald-500/10'
                  : 'border-slate-200 dark:border-navy-700 hover:border-slate-300 dark:hover:border-navy-600'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-extrabold text-sm text-slate-900 dark:text-white">
                  الوضع أ — التكلفة الشاملة للكيلومتر (الافتراضي)
                </span>
                {accountingMode === 'per_km' && <Badge tone="profit">مُفعّل</Badge>}
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-1.5 leading-relaxed">
                تحدد تكلفة شاملة لكل كم (مثلاً 6 ج.م/كم) تغطي البنزين والزيت والإطارات والصيانة.
                تُسجّل فواتير البنزين والصيانة للمراقبة فقط ولا تُخصم مرة ثانية من أرباح الرحلات.
              </p>
            </button>

            <button
              type="button"
              onClick={() => setAccountingMode('detailed')}
              className={`text-right p-4 rounded-2xl border-2 transition-all ${
                accountingMode === 'detailed'
                  ? 'border-emerald-500 bg-emerald-500/10'
                  : 'border-slate-200 dark:border-navy-700 hover:border-slate-300 dark:hover:border-navy-600'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-extrabold text-sm text-slate-900 dark:text-white">
                  الوضع ب — التكلفة الفعلية التفصيلية
                </span>
                {accountingMode === 'detailed' && <Badge tone="profit">مُفعّل</Badge>}
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-1.5 leading-relaxed">
                يحسب تكلفة الوقود بناءً على الاستهلاك الفعلي وسعر اللتر، ويخصم مصاريف الصيانة
                والإصلاحات المسجلة بشكل منفصل بدون أي خصم مزدوج.
              </p>
            </button>
          </div>
        </Card>

        {/* Vehicle Profile */}
        <Card>
          <h2 className="text-base font-bold text-slate-900 dark:text-white mb-4 flex items-center gap-2">
            <Car className="w-5 h-5 text-emerald-500" />
            ملف السيارة
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            <Input
              label="اسم السيارة"
              value={vehicleName}
              onChange={(e) => setVehicleName(e.target.value)}
            />
            <Input label="الماركة" value={make} onChange={(e) => setMake(e.target.value)} />
            <Input label="الموديل" value={model} onChange={(e) => setModel(e.target.value)} />
            <Input
              label="الجيل / الكود"
              value={generation}
              onChange={(e) => setGeneration(e.target.value)}
            />
            <Input
              label="سنة الصنع"
              type="number"
              inputMode="numeric"
              value={year}
              onChange={(e) => setYear(e.target.value)}
            />
            <Input
              label="نوع الوقود"
              value={fuelType}
              onChange={(e) => setFuelType(e.target.value)}
            />
          </div>
        </Card>

        {/* Financial Defaults & Thresholds */}
        <Card>
          <h2 className="text-base font-bold text-slate-900 dark:text-white mb-4">
            الإعدادات المالية وحدود التوصية
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            <Input
              label="عمولة المنصة الافتراضية"
              type="number"
              inputMode="decimal"
              step="any"
              suffix="%"
              value={commissionRate}
              onChange={(e) => setCommissionRate(e.target.value)}
            />
            <Input
              label="تكلفة التشغيل لكل كيلومتر"
              type="number"
              inputMode="decimal"
              step="any"
              suffix="ج.م/كم"
              value={operatingCostPerKm}
              onChange={(e) => setOperatingCostPerKm(e.target.value)}
            />
            <Input
              label="هدف الربح الأسبوعي"
              type="number"
              inputMode="decimal"
              step="any"
              suffix="ج.م"
              value={weeklyTarget}
              onChange={(e) => setWeeklyTarget(e.target.value)}
            />
            <Input
              label="سعر لتر البنزين الافتراضي"
              type="number"
              inputMode="decimal"
              step="any"
              suffix="ج.م"
              value={fuelPrice}
              onChange={(e) => setFuelPrice(e.target.value)}
            />
            <Input
              label="متوسط استهلاك البنزين"
              type="number"
              inputMode="decimal"
              step="any"
              suffix="لتر/100كم"
              value={fuelConsumption}
              onChange={(e) => setFuelConsumption(e.target.value)}
            />
            <Input
              label="حد المشوار المربح (ربح/كم)"
              type="number"
              inputMode="decimal"
              step="any"
              suffix="ج.م/كم"
              hint="أعلى من هذه القيمة = مشوار مربح"
              value={profitableThreshold}
              onChange={(e) => setProfitableThreshold(e.target.value)}
            />
            <Input
              label="الحد الأدنى للربح الضعيف"
              type="number"
              inputMode="decimal"
              step="any"
              suffix="ج.م/كم"
              hint="أقل من ذلك = نقطة تعادل أو خسارة"
              value={lowProfitThreshold}
              onChange={(e) => setLowProfitThreshold(e.target.value)}
            />
          </div>

          <div className="flex justify-end mt-5">
            <Button type="submit" variant="emerald" disabled={saving}>
              <Save className="w-4 h-4" />
              {saving ? 'جاري الحفظ...' : 'حفظ جميع الإعدادات'}
            </Button>
          </div>
        </Card>
      </form>

      {/* Data Safety & Backup */}
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-emerald-500" />
              حماية البيانات والنسخ الاحتياطي (JSON)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              بياناتك محفوظة محلياً في IndexedDB على جهازك. يُنصح بتصدير نسخة احتياطية أسبوعياً.
            </p>
          </div>
          {settings.lastBackupAt ? (
            <Badge tone="profit">
              <CheckCircle2 className="w-3.5 h-3.5" />
              آخر نسخة: {formatDateTimeEgypt(settings.lastBackupAt)}
            </Badge>
          ) : (
            <Badge tone="warn">لم يتم عمل نسخة احتياطية بعد</Badge>
          )}
        </div>

        {needsBackupReminder && (
          <div className="mb-4 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center gap-2.5 text-xs text-amber-800 dark:text-amber-200">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>تذكير: لم تقم بتصدير نسخة احتياطية مؤخراً. احفظ نسخة JSON الآن لحماية سجلاتك.</span>
          </div>
        )}

        <div className="flex flex-wrap gap-3">
          <Button type="button" variant="primary" onClick={handleExportBackup}>
            <Download className="w-4 h-4" />
            تصدير نسخة احتياطية (JSON)
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload className="w-4 h-4" />
            استيراد نسخة احتياطية
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            onChange={handleFileSelect}
            className="hidden"
          />
        </div>
      </Card>

      {/* License Status Card */}
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <KeyRound className="w-5 h-5 text-emerald-500" />
              {isPromotional ? 'حالة الترخيص الترويجي' : 'حالة الترخيص الدائم'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              بيانات الترخيص محفوظة بشكل مستقل عن النسخ الاحتياطية لبيانات الرحلات.
            </p>
          </div>
          {isPromotional ? (
            <Badge tone="warn">
              <CheckCircle2 className="w-3.5 h-3.5" />
              ترخيص ترويجي (مؤقت)
            </Badge>
          ) : (
            <Badge tone="profit">
              <CheckCircle2 className="w-3.5 h-3.5" />
              مفعّل — مدى الحياة
            </Badge>
          )}
        </div>

        {isPromotional && expiresAt && (
          <div className="mb-4 p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="text-amber-900 dark:text-amber-200">
              <span className="font-bold">تاريخ انتهاء الترخيص الترويجي: </span>
              <span>{formatCairoDateTime(expiresAt)} (توقيت القاهرة)</span>
            </div>
            <Badge tone="warn">المتبقي: {formatRemainingTimeArabic(expiresAt)}</Badge>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-navy-950/60 border border-slate-200/70 dark:border-navy-800">
            <div className="text-slate-500 dark:text-slate-400">
              {isPromotional ? 'نوع الترخيص' : 'مفتاح الترخيص'}
            </div>
            <div className="font-mono font-bold text-slate-900 dark:text-white mt-0.5" dir="ltr">
              {isPromotional
                ? 'PROMO (Single Device)'
                : licenseInfo?.keyPrefix
                  ? `${licenseInfo.keyPrefix}-****-****`
                  : 'DP-****-****-****'}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-navy-950/60 border border-slate-200/70 dark:border-navy-800">
            <div className="text-slate-500 dark:text-slate-400">تاريخ التفعيل</div>
            <div className="font-bold text-slate-900 dark:text-white mt-0.5">
              {activatedAt ? formatDateTimeEgypt(activatedAt) : '—'}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-navy-950/60 border border-slate-200/70 dark:border-navy-800">
            <div className="text-slate-500 dark:text-slate-400">آخر تحقق عبر الإنترنت</div>
            <div className="font-bold text-slate-900 dark:text-white mt-0.5">
              {lastVerifiedAt ? formatDateTimeEgypt(lastVerifiedAt) : 'يعمل بدون إنترنت'}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-navy-950/60 border border-slate-200/70 dark:border-navy-800 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-slate-500 dark:text-slate-400">معرّف الجهاز</div>
              <div className="font-mono text-[11px] font-semibold text-slate-800 dark:text-slate-200 truncate mt-0.5" dir="ltr">
                {deviceId}
              </div>
            </div>
            <button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(deviceId);
                  setCopiedDeviceId(true);
                  window.setTimeout(() => setCopiedDeviceId(false), 2000);
                } catch {
                  // ignore
                }
              }}
              className="p-1.5 rounded-lg hover:bg-slate-200/70 dark:hover:bg-navy-800 text-slate-600 dark:text-slate-300 shrink-0"
              aria-label="نسخ معرّف الجهاز"
            >
              {copiedDeviceId ? (
                <Check className="w-4 h-4 text-emerald-500" />
              ) : (
                <Copy className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {isOnline
              ? 'يمكنك التحقق من حالة الترخيص عبر الخادم في أي وقت.'
              : 'أنت غير متصل حالياً — الترخيص يعمل محلياً عبر الإيصال الموقّع.'}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!isOnline || verifyingLicense}
            onClick={async () => {
              setVerifyingLicense(true);
              try {
                const res = await verifyNow();
                if (res.checked && res.valid) {
                  showToast('الترخيص نشط وصالح لهذا الجهاز.');
                } else if (res.status === 'offline' || res.status === 'network_error') {
                  showToast('تعذر الاتصال بالخادم حالياً، سيستمر التطبيق بالعمل محلياً.', 'info');
                }
              } finally {
                setVerifyingLicense(false);
              }
            }}
          >
            <RefreshCw className={`w-4 h-4 ${verifyingLicense ? 'animate-spin' : ''}`} />
            {verifyingLicense ? 'جاري التحقق...' : 'تحقق من الترخيص الآن'}
          </Button>
        </div>
      </Card>

      {/* PWA Installation Card */}
      <Card>
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Smartphone className="w-5 h-5 text-emerald-500" />
              تثبيت التطبيق والعمل بدون إنترنت
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {isInstalled
                ? 'التطبيق مثبت حالياً ويعمل في وضع التطبيق المستقل (Standalone).'
                : 'ثبّت Drive Profit على شاشة هاتفك (iPhone أو Android) للوصول السريع والعمل بدون إنترنت.'}
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            onClick={() => setInstallModalOpen(true)}
          >
            دليل التثبيت على الهاتف
          </Button>
        </div>
      </Card>

      <InstallGuideModal
        open={installModalOpen}
        onClose={() => setInstallModalOpen(false)}
        canPromptInstall={canPromptInstall}
        onPromptInstall={promptInstall}
      />

      <ConfirmDialog
        open={Boolean(pendingImport?.valid)}
        onClose={() => setPendingImport(null)}
        onConfirm={handleConfirmRestore}
        loading={restoring}
        danger
        title="تأكيد استبدال البيانات الحالية"
        message={
          pendingImport?.summary
            ? `ملف النسخة الاحتياطية سليم ويحتوي على: ${pendingImport.summary.trips} رحلة، ${pendingImport.summary.emptyMovements} حركة فاضية، ${pendingImport.summary.fuelRecords} سجل بنزين، و ${pendingImport.summary.maintenanceRecords} سجل صيانة. هل تريد استبدال جميع البيانات الحالية بهذا الملف؟`
            : ''
        }
        confirmLabel="نعم، استعادة البيانات"
      />
    </div>
  );
};
