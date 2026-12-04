import React, { useEffect, useMemo, useState } from 'react';
import {
  Calculator,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  RotateCcw,
  GitCompareArrows,
  Save,
  Trash2,
} from 'lucide-react';
import { useAppData } from '../hooks/useAppData';
import {
  calculateTripOffer,
  getEffectiveCalculatorCostPerKm,
  parseCalculatorNumericInput,
  reconcileOfferRateInput,
} from '../utils/calculations';
import { formatEGP, formatKm, formatNumber, RECOMMENDATION_META } from '../utils/formatters';
import { PageHeader } from '../components/layout/PageHeader';
import { Card } from '../components/ui/Card';
import { Input } from '../components/ui/Input';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { TripFormModal } from '../components/trips/TripFormModal';
import type { CalculatorResult } from '../types/models';

interface SavedOfferComparison {
  id: string;
  label: string;
  result: CalculatorResult;
}

interface SyncedRateState {
  value: string;
  isManuallyEdited: boolean;
  hasCompletedInitialHydration: boolean;
  prevSettingValue: number;
}

function useSyncedOfferRate(defaultValue: number, isHydrated: boolean) {
  const [state, setState] = useState<SyncedRateState>(() => ({
    value: String(defaultValue),
    isManuallyEdited: false,
    hasCompletedInitialHydration: isHydrated,
    prevSettingValue: defaultValue,
  }));

  useEffect(() => {
    setState((prev) => {
      const decision = reconcileOfferRateInput({
        currentInput: prev.value,
        isManuallyEdited: prev.isManuallyEdited,
        isHydrated,
        hasCompletedInitialHydration: prev.hasCompletedInitialHydration,
        prevSettingValue: prev.prevSettingValue,
        nextSettingValue: defaultValue,
      });
      if (
        decision.nextValue === prev.value &&
        decision.nextIsManuallyEdited === prev.isManuallyEdited &&
        decision.nextHasCompletedInitialHydration === prev.hasCompletedInitialHydration &&
        Object.is(decision.nextPrevSettingValue, prev.prevSettingValue)
      ) {
        return prev;
      }
      return {
        value: decision.nextValue,
        isManuallyEdited: decision.nextIsManuallyEdited,
        hasCompletedInitialHydration: decision.nextHasCompletedInitialHydration,
        prevSettingValue: decision.nextPrevSettingValue,
      };
    });
  }, [defaultValue, isHydrated]);

  const setValue = (nextValue: string) => {
    setState((prev) => ({ ...prev, value: nextValue, isManuallyEdited: true }));
  };

  const reset = () => {
    setState({
      value: String(defaultValue),
      isManuallyEdited: false,
      hasCompletedInitialHydration: isHydrated,
      prevSettingValue: defaultValue,
    });
  };

  return [state.value, setValue, reset] as const;
}

export const CalculatorPage: React.FC = () => {
  const { settings, fuelAnalytics, hydrated } = useAppData();

  const defaultCommissionRate = settings.commissionRate;
  const defaultOperatingCostPerKm = useMemo(
    () => getEffectiveCalculatorCostPerKm(settings, fuelAnalytics.actualFuelCostPerKm),
    [settings, fuelAnalytics.actualFuelCostPerKm]
  );

  const [fare, setFare] = useState<string>('');
  const [paidDistance, setPaidDistance] = useState<string>('');
  const [emptyReturnDistance, setEmptyReturnDistance] = useState<string>('0');
  const [additionalEmptyDistance, setAdditionalEmptyDistance] = useState<string>('0');
  const [commissionRate, setCommissionRate, resetCommissionRate] = useSyncedOfferRate(
    defaultCommissionRate,
    hydrated
  );
  const [operatingCostPerKm, setOperatingCostPerKm, resetOperatingCostPerKm] = useSyncedOfferRate(
    defaultOperatingCostPerKm,
    hydrated
  );

  const [comparisons, setComparisons] = useState<SavedOfferComparison[]>([]);
  const [saveModalOpen, setSaveModalOpen] = useState(false);

  const parsedCommissionRate = parseCalculatorNumericInput(commissionRate);
  const parsedOperatingCostPerKm = parseCalculatorNumericInput(operatingCostPerKm);

  const result = useMemo(
    () =>
      calculateTripOffer(
        {
          fare: parseCalculatorNumericInput(fare),
          paidDistance: parseCalculatorNumericInput(paidDistance),
          emptyReturnDistance: parseCalculatorNumericInput(emptyReturnDistance),
          additionalEmptyDistance: parseCalculatorNumericInput(additionalEmptyDistance),
          commissionRate: parsedCommissionRate,
          operatingCostPerKm: parsedOperatingCostPerKm,
        },
        {
          profitableThresholdPerKm: settings.profitableThresholdPerKm,
          lowProfitThresholdPerKm: settings.lowProfitThresholdPerKm,
        }
      ),
    [
      fare,
      paidDistance,
      emptyReturnDistance,
      additionalEmptyDistance,
      parsedCommissionRate,
      parsedOperatingCostPerKm,
      settings.profitableThresholdPerKm,
      settings.lowProfitThresholdPerKm,
    ]
  );

  const hasValidOffer = result.grossFare > 0 && result.paidDistance > 0;
  const recMeta = RECOMMENDATION_META[result.recommendation];

  const handleClear = () => {
    setFare('');
    setPaidDistance('');
    setEmptyReturnDistance('0');
    setAdditionalEmptyDistance('0');
    resetCommissionRate();
    resetOperatingCostPerKm();
  };

  const handleCompareAnother = () => {
    if (!hasValidOffer) return;
    setComparisons((prev) => [
      {
        id: `${Date.now()}`,
        label: `عرض #${prev.length + 1} (${formatEGP(result.grossFare)} / ${formatKm(result.totalDistance)})`,
        result,
      },
      ...prev.slice(0, 3),
    ]);
    setFare('');
    setPaidDistance('');
    setEmptyReturnDistance('0');
    setAdditionalEmptyDistance('0');
  };

  const RecIcon =
    result.recommendation === 'profitable'
      ? CheckCircle2
      : result.recommendation === 'loss'
        ? XCircle
        : AlertTriangle;

  return (
    <div className="space-y-5">
      <PageHeader
        title="حاسبة ربحية المشوار"
        subtitle="قيّم عرض الرحلة فوراً قبل القبول — لن يتم حفظ أي رحلة إلا عند اختيارك للحفظ"
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Input Form */}
        <Card className="lg:col-span-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Calculator className="w-5 h-5 text-emerald-500" />
              بيانات العرض
            </h2>
            <Button variant="ghost" size="sm" onClick={handleClear}>
              <RotateCcw className="w-4 h-4" />
              مسح الحاسبة
            </Button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <Input
              label="سعر المشوار المعروض"
              type="number"
              inputMode="decimal"
              step="any"
              min="0"
              placeholder="مثال: 350"
              suffix="ج.م"
              value={fare}
              onChange={(e) => setFare(e.target.value)}
            />
            <Input
              label="مسافة المشوار المدفوعة"
              type="number"
              inputMode="decimal"
              step="any"
              min="0"
              placeholder="مثال: 35"
              suffix="كم"
              value={paidDistance}
              onChange={(e) => setPaidDistance(e.target.value)}
            />
            <Input
              label="مسافة العودة الفاضية المتوقعة"
              type="number"
              inputMode="decimal"
              step="any"
              min="0"
              placeholder="0"
              suffix="كم"
              value={emptyReturnDistance}
              onChange={(e) => setEmptyReturnDistance(e.target.value)}
            />
            <Input
              label="مسافة فاضية إضافية (اختياري)"
              type="number"
              inputMode="decimal"
              step="any"
              min="0"
              placeholder="0"
              suffix="كم"
              hint="مثال: الوصول لمكان الراكب"
              value={additionalEmptyDistance}
              onChange={(e) => setAdditionalEmptyDistance(e.target.value)}
            />
            <Input
              label="نسبة العمولة"
              type="number"
              inputMode="decimal"
              step="any"
              min="0"
              max="100"
              suffix="%"
              value={commissionRate}
              onChange={(e) => setCommissionRate(e.target.value)}
            />
            <Input
              label={
                settings.accountingMode === 'detailed'
                  ? 'تكلفة البنزين / كم'
                  : 'تكلفة تشغيل السيارة / كم'
              }
              type="number"
              inputMode="decimal"
              step="any"
              min="0"
              suffix="ج.م/كم"
              hint={
                settings.accountingMode === 'detailed'
                  ? fuelAnalytics.actualFuelCostPerKm !== null
                    ? 'محسوبة من متوسط التفويل الفعلي (تفويل لتفويل)'
                    : 'محسوبة من إعدادات استهلاك وسعر البنزين'
                  : undefined
              }
              value={operatingCostPerKm}
              onChange={(e) => setOperatingCostPerKm(e.target.value)}
            />
          </div>

          {/* Quick empty return shortcut */}
          {parseFloat(paidDistance) > 0 && (
            <div className="flex items-center gap-2 flex-wrap pt-1">
              <span className="text-xs text-slate-500 dark:text-slate-400">عودة سريعة:</span>
              <button
                type="button"
                onClick={() => setEmptyReturnDistance('0')}
                className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-navy-800 hover:bg-slate-200 dark:hover:bg-navy-700"
              >
                بدون عودة (0 كم)
              </button>
              <button
                type="button"
                onClick={() =>
                  setEmptyReturnDistance(String(Math.round((parseFloat(paidDistance) || 0) * 0.5 * 10) / 10))
                }
                className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-navy-800 hover:bg-slate-200 dark:hover:bg-navy-700"
              >
                نصف المسافة
              </button>
              <button
                type="button"
                onClick={() => setEmptyReturnDistance(paidDistance)}
                className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 hover:bg-amber-500/25"
              >
                عودة كاملة ({paidDistance} كم)
              </button>
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
            <Button
              variant="emerald"
              fullWidth
              disabled={!hasValidOffer}
              onClick={() => setSaveModalOpen(true)}
            >
              <Save className="w-4 h-4" />
              حفظ كرحلة مدفوعة
            </Button>
            <Button
              variant="secondary"
              fullWidth
              disabled={!hasValidOffer}
              onClick={handleCompareAnother}
            >
              <GitCompareArrows className="w-4 h-4" />
              مقارنة عرض آخر
            </Button>
          </div>
        </Card>

        {/* Prominent Result Card */}
        <div className="lg:col-span-6 space-y-4">
          <Card
            className={`border-2 transition-all ${
              hasValidOffer
                ? `${recMeta.bgClass} ${recMeta.borderClass}`
                : 'border-slate-200 dark:border-navy-700'
            }`}
          >
            {hasValidOffer ? (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <RecIcon className={`w-7 h-7 shrink-0 ${recMeta.colorClass}`} />
                    <div>
                      <div className={`text-base sm:text-lg font-extrabold ${recMeta.colorClass}`}>
                        {recMeta.label}
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                        {recMeta.description}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="p-4 rounded-2xl bg-white/80 dark:bg-navy-950/70 border border-slate-200/70 dark:border-navy-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                      صافي الربح المتوقع
                    </div>
                    <div
                      className={`num-tabular text-3xl sm:text-4xl font-extrabold mt-0.5 ${
                        result.expectedNetProfit > 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : result.expectedNetProfit < 0
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {formatEGP(result.expectedNetProfit, true)}
                    </div>
                  </div>
                  <div className="flex sm:flex-col gap-3 sm:gap-1.5 sm:text-left">
                    <div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">الربح / كم</div>
                      <div className="num-tabular text-sm font-extrabold text-slate-900 dark:text-white">
                        {formatEGP(result.profitPerKm, true)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">هامش الربح</div>
                      <div className="num-tabular text-sm font-extrabold text-slate-900 dark:text-white">
                        {formatNumber(result.profitMargin, 1)}%
                      </div>
                    </div>
                  </div>
                </div>

                {/* Detailed Breakdown Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                  <div className="p-3 rounded-xl bg-white/70 dark:bg-navy-900/70">
                    <div className="text-slate-500 dark:text-slate-400">الأجرة الإجمالية</div>
                    <div className="num-tabular font-bold text-sm text-slate-900 dark:text-white mt-0.5">
                      {formatEGP(result.grossFare)}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-white/70 dark:bg-navy-900/70">
                    <div className="text-slate-500 dark:text-slate-400">العمولة ({formatNumber(parsedCommissionRate, 2)}%)</div>
                    <div className="num-tabular font-bold text-sm text-amber-600 dark:text-amber-400 mt-0.5">
                      -{formatEGP(result.commission)}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-white/70 dark:bg-navy-900/70">
                    <div className="text-slate-500 dark:text-slate-400">صافي بعد العمولة</div>
                    <div className="num-tabular font-bold text-sm text-slate-900 dark:text-white mt-0.5">
                      {formatEGP(result.netRevenueAfterCommission)}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-white/70 dark:bg-navy-900/70">
                    <div className="text-slate-500 dark:text-slate-400">المسافة المدفوعة</div>
                    <div className="num-tabular font-bold text-sm text-emerald-600 dark:text-emerald-400 mt-0.5">
                      {formatKm(result.paidDistance)}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-white/70 dark:bg-navy-900/70">
                    <div className="text-slate-500 dark:text-slate-400">المسافة الفاضية</div>
                    <div className="num-tabular font-bold text-sm text-amber-600 dark:text-amber-400 mt-0.5">
                      {formatKm(result.emptyDistance)}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-white/70 dark:bg-navy-900/70">
                    <div className="text-slate-500 dark:text-slate-400">إجمالي المسافة</div>
                    <div className="num-tabular font-bold text-sm text-slate-900 dark:text-white mt-0.5">
                      {formatKm(result.totalDistance)}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-white/70 dark:bg-navy-900/70 text-xs">
                  <span className="text-slate-600 dark:text-slate-300 font-semibold">
                    {settings.accountingMode === 'detailed'
                      ? 'تكلفة البنزين المقدرة'
                      : 'تكلفة تشغيل السيارة المقدرة'}{' '}
                    ({formatKm(result.totalDistance)} × {formatNumber(parsedOperatingCostPerKm, 2)} ج.م)
                  </span>
                  <span className="num-tabular font-extrabold text-rose-600 dark:text-rose-400 text-sm">
                    -{formatEGP(result.estimatedOperatingCost)}
                  </span>
                </div>
              </div>
            ) : (
              <div className="py-12 text-center space-y-2">
                <Calculator className="w-10 h-10 mx-auto text-slate-400" />
                <div className="text-base font-bold text-slate-700 dark:text-slate-200">
                  أدخل سعر المشوار والمسافة
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs mx-auto">
                  سيتم حساب صافي الربح والعمولة وتكلفة التشغيل وتوصية القبول لحظياً أثناء الكتابة.
                </p>
              </div>
            )}
          </Card>

          {/* Offer Comparison Table */}
          {comparisons.length > 0 && (
            <Card>
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <GitCompareArrows className="w-4 h-4 text-emerald-500" />
                  مقارنة العروض المحفوظة مؤقتاً
                </h3>
                <button
                  type="button"
                  onClick={() => setComparisons([])}
                  className="text-xs text-rose-500 hover:underline flex items-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  مسح المقارنة
                </button>
              </div>
              <div className="space-y-2">
                {comparisons.map((item) => (
                  <div
                    key={item.id}
                    className="p-3 rounded-xl bg-slate-50 dark:bg-navy-950/60 border border-slate-200 dark:border-navy-800 flex items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <div className="font-bold text-slate-900 dark:text-white">{item.label}</div>
                      <div className="text-slate-500 dark:text-slate-400 mt-0.5">
                        ربح/كم: {formatEGP(item.result.profitPerKm, true)} • هامش:{' '}
                        {formatNumber(item.result.profitMargin, 1)}%
                      </div>
                    </div>
                    <Badge
                      tone={
                        item.result.expectedNetProfit > 0
                          ? 'profit'
                          : item.result.expectedNetProfit < 0
                            ? 'loss'
                            : 'warn'
                      }
                    >
                      {formatEGP(item.result.expectedNetProfit, true)}
                    </Badge>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </div>
      </div>

      {/* Save as Paid Trip Modal */}
      <TripFormModal
        open={saveModalOpen}
        onClose={() => setSaveModalOpen(false)}
        initialValues={{
          fare: result.grossFare,
          paidDistance: result.paidDistance,
          emptyReturnDistance: result.emptyDistance,
          commissionRate: parsedCommissionRate,
          operatingCostPerKm: parsedOperatingCostPerKm,
        }}
      />
    </div>
  );
};
