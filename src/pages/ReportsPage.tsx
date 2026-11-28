import React, { useMemo, useState } from 'react';
import {
  ChevronRight,
  ChevronLeft,
  Download,
  BarChart3,
  Fuel,
  Wrench,
  Route,
  Car,
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Cell,
} from 'recharts';
import { useAppData } from '../hooks/useAppData';
import {
  calculateFuelAnalytics,
  calculatePeriodSummary,
  endOfDay,
  endOfMonth,
  endOfWeekEgypt,
  isDateInRange,
  startOfDay,
  startOfMonth,
  startOfWeekEgypt,
} from '../utils/calculations';
import {
  formatDateEgypt,
  formatEGP,
  formatKm,
  formatNumber,
  formatShortDayEgypt,
} from '../utils/formatters';
import { downloadCsv } from '../utils/csvExport';
import { useToast } from '../context/ToastContext';
import { PageHeader } from '../components/layout/PageHeader';
import { StatCard } from '../components/ui/StatCard';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';

type ReportMode = 'weekly' | 'monthly';

export const ReportsPage: React.FC = () => {
  const { trips, emptyMovements, fuelRecords, maintenanceRecords, settings, fuelAnalytics } =
    useAppData();
  const { showToast } = useToast();

  const [mode, setMode] = useState<ReportMode>('weekly');
  const [weekOffset, setWeekOffset] = useState(0);
  const [monthOffset, setMonthOffset] = useState(0);

  const { periodStart, periodEnd, periodLabel } = useMemo(() => {
    const now = new Date();
    if (mode === 'weekly') {
      const ref = new Date(now);
      ref.setDate(ref.getDate() + weekOffset * 7);
      const s = startOfWeekEgypt(ref);
      const e = endOfWeekEgypt(ref);
      return {
        periodStart: s,
        periodEnd: e,
        periodLabel: `${formatDateEgypt(s.toISOString())} — ${formatDateEgypt(e.toISOString())}`,
      };
    }
    const ref = new Date(now.getFullYear(), now.getMonth() + monthOffset, 1);
    const s = startOfMonth(ref);
    const e = endOfMonth(ref);
    const label = new Intl.DateTimeFormat('ar-EG', { month: 'long', year: 'numeric' }).format(ref);
    return { periodStart: s, periodEnd: e, periodLabel: label };
  }, [mode, weekOffset, monthOffset]);

  const summary = useMemo(
    () =>
      calculatePeriodSummary({
        trips,
        emptyMovements,
        fuelRecords,
        maintenanceRecords,
        settings,
        startDate: periodStart,
        endDate: periodEnd,
        actualFuelCostPerKm: fuelAnalytics.actualFuelCostPerKm,
      }),
    [
      trips,
      emptyMovements,
      fuelRecords,
      maintenanceRecords,
      settings,
      periodStart,
      periodEnd,
      fuelAnalytics.actualFuelCostPerKm,
    ]
  );

  const periodFuelAnalytics = useMemo(() => {
    const inPeriod = fuelRecords.filter((f) => isDateInRange(f.date, periodStart, periodEnd));
    return calculateFuelAnalytics(inPeriod, periodEnd);
  }, [fuelRecords, periodStart, periodEnd]);

  // Daily chart data for the selected week or month
  const dailyBreakdown = useMemo(() => {
    const rows: Array<{
      date: string;
      label: string;
      revenue: number;
      commission: number;
      operating: number;
      profit: number;
      paidKm: number;
      emptyKm: number;
      trips: number;
    }> = [];

    const cursor = new Date(periodStart);
    while (cursor <= periodEnd) {
      const daySummary = calculatePeriodSummary({
        trips,
        emptyMovements,
        fuelRecords,
        maintenanceRecords,
        settings,
        startDate: startOfDay(cursor),
        endDate: endOfDay(cursor),
        actualFuelCostPerKm: fuelAnalytics.actualFuelCostPerKm,
      });
      rows.push({
        date: cursor.toISOString().slice(0, 10),
        label:
          mode === 'weekly'
            ? formatShortDayEgypt(cursor.toISOString())
            : String(cursor.getDate()),
        revenue: daySummary.totalRevenue,
        commission: daySummary.totalCommission,
        operating: daySummary.totalOperatingExpenses,
        profit: daySummary.netProfit,
        paidKm: daySummary.paidDistance,
        emptyKm: daySummary.emptyDistance,
        trips: daySummary.tripCount,
      });
      cursor.setDate(cursor.getDate() + 1);
    }
    return rows;
  }, [
    periodStart,
    periodEnd,
    trips,
    emptyMovements,
    fuelRecords,
    maintenanceRecords,
    settings,
    mode,
    fuelAnalytics.actualFuelCostPerKm,
  ]);

  // Weekly breakdown inside monthly report
  const monthlyWeeklyBreakdown = useMemo(() => {
    if (mode !== 'monthly') return [];
    const weeks: Array<{ label: string; revenue: number; profit: number; km: number; trips: number }> = [];
    let cursor = new Date(periodStart);
    let idx = 1;
    while (cursor <= periodEnd) {
      const wStart = startOfDay(cursor);
      const wEndCandidate = new Date(cursor);
      wEndCandidate.setDate(wEndCandidate.getDate() + 6);
      const wEnd = wEndCandidate > periodEnd ? periodEnd : endOfDay(wEndCandidate);

      const s = calculatePeriodSummary({
        trips,
        emptyMovements,
        fuelRecords,
        maintenanceRecords,
        settings,
        startDate: wStart,
        endDate: wEnd,
        actualFuelCostPerKm: fuelAnalytics.actualFuelCostPerKm,
      });

      weeks.push({
        label: `الأسبوع ${idx}`,
        revenue: s.totalRevenue,
        profit: s.netProfit,
        km: s.totalDistance,
        trips: s.tripCount,
      });

      cursor = new Date(wEnd);
      cursor.setDate(cursor.getDate() + 1);
      idx += 1;
    }
    return weeks;
  }, [
    mode,
    periodStart,
    periodEnd,
    trips,
    emptyMovements,
    fuelRecords,
    maintenanceRecords,
    settings,
    fuelAnalytics.actualFuelCostPerKm,
  ]);

  const periodMovements = useMemo(
    () => emptyMovements.filter((m) => isDateInRange(m.date, periodStart, periodEnd)),
    [emptyMovements, periodStart, periodEnd]
  );

  const handleExportCsv = () => {
    const headers = [
      'التاريخ',
      'عدد الرحلات',
      'الإيرادات (ج.م)',
      'العمولة (ج.م)',
      'تكلفة التشغيل (ج.م)',
      'صافي الربح (ج.م)',
      'كم مدفوعة',
      'كم فاضية',
    ];
    const rows = dailyBreakdown.map((d) => [
      d.date,
      d.trips,
      d.revenue,
      d.commission,
      d.operating,
      d.profit,
      d.paidKm,
      d.emptyKm,
    ]);
    rows.push([
      'الإجمالي',
      summary.tripCount,
      summary.totalRevenue,
      summary.totalCommission,
      summary.totalOperatingExpenses,
      summary.netProfit,
      summary.paidDistance,
      summary.emptyDistance,
    ]);

    const filePrefix = mode === 'weekly' ? 'drive-profit-weekly' : 'drive-profit-monthly';
    const stamp = periodStart.toISOString().slice(0, 10);
    downloadCsv(`${filePrefix}-${stamp}.csv`, headers, rows);
    showToast('تم تصدير التقرير بصيغة CSV بنجاح.');
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="التقارير الأسبوعية والشهرية"
        subtitle="تحليل مالي شامل حسب التواريخ الفعلية للرحلات والحركات الفاضية والمصاريف"
        actions={
          <Button variant="emerald" size="sm" onClick={handleExportCsv}>
            <Download className="w-4 h-4" />
            تصدير CSV
          </Button>
        }
      />

      {/* Mode Switch + Period Navigator */}
      <Card padding="sm" className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-navy-950 w-fit">
          <button
            type="button"
            onClick={() => setMode('weekly')}
            className={`px-4 py-1.5 rounded-lg text-xs font-bold transition-colors ${
              mode === 'weekly'
                ? 'bg-white dark:bg-navy-800 text-emerald-600 dark:text-emerald-400 shadow-xs'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            تقرير أسبوعي
          </button>
          <button
            type="button"
            onClick={() => setMode('monthly')}
            className={`px-4 py-1.5 rounded-lg text-xs font-bold transition-colors ${
              mode === 'monthly'
                ? 'bg-white dark:bg-navy-800 text-emerald-600 dark:text-emerald-400 shadow-xs'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            تقرير شهري
          </button>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              mode === 'weekly' ? setWeekOffset((v) => v - 1) : setMonthOffset((v) => v - 1)
            }
            aria-label="الفترة السابقة"
          >
            <ChevronRight className="w-4 h-4" />
          </Button>
          <div className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white px-2 text-center min-w-[180px]">
            {periodLabel}
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              mode === 'weekly' ? setWeekOffset((v) => v + 1) : setMonthOffset((v) => v + 1)
            }
            disabled={mode === 'weekly' ? weekOffset >= 0 : monthOffset >= 0}
            aria-label="الفترة التالية"
          >
            <ChevronLeft className="w-4 h-4" />
          </Button>
          {((mode === 'weekly' && weekOffset !== 0) || (mode === 'monthly' && monthOffset !== 0)) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => (mode === 'weekly' ? setWeekOffset(0) : setMonthOffset(0))}
            >
              الحالي
            </Button>
          )}
        </div>
      </Card>

      {/* Financial KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <StatCard
          compact
          title="صافي الربح"
          value={formatEGP(summary.netProfit, true)}
          subtitle={`متوسط ${formatEGP(summary.averageProfitPerKm)} / كم`}
          tone={summary.netProfit > 0 ? 'profit' : summary.netProfit < 0 ? 'loss' : 'default'}
        />
        <StatCard
          compact
          title="إجمالي الإيرادات"
          value={formatEGP(summary.totalRevenue)}
          subtitle={`${summary.tripCount} رحلة • متوسط ${formatEGP(summary.averageTripFare)}`}
        />
        <StatCard
          compact
          title="إجمالي العمولة"
          value={formatEGP(summary.totalCommission)}
          tone="warn"
        />
        <StatCard
          compact
          title="المصاريف التشغيلية"
          value={formatEGP(summary.totalOperatingExpenses)}
          subtitle={
            settings.accountingMode === 'per_km' ? 'حسب تكلفة الكيلومتر' : 'بنزين فعلي + صيانة'
          }
          tone="loss"
        />
      </div>

      {/* Distance, Fuel, Maintenance Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <StatCard
          compact
          title="المسافة الإجمالية"
          value={formatKm(summary.totalDistance)}
          subtitle={`${formatKm(summary.paidDistance)} مدفوع • ${formatKm(summary.emptyDistance)} فاضي`}
          icon={<Route className="w-4 h-4" />}
        />
        <StatCard
          compact
          title="متوسط ربح الرحلة"
          value={formatEGP(summary.averageProfitPerTrip, true)}
          subtitle={`${summary.emptyMovementCount} حركة فاضية`}
          icon={<BarChart3 className="w-4 h-4" />}
        />
        <StatCard
          compact
          title="إنفاق البنزين المسجل"
          value={formatEGP(summary.fuelSpending)}
          subtitle={
            periodFuelAnalytics.averageConsumptionPer100Km !== null
              ? `الاستهلاك: ${formatNumber(periodFuelAnalytics.averageConsumptionPer100Km, 1)} لتر/100كم`
              : `${formatNumber(periodFuelAnalytics.totalLiters, 1)} لتر`
          }
          icon={<Fuel className="w-4 h-4" />}
        />
        <StatCard
          compact
          title="مصاريف الصيانة المسجلة"
          value={formatEGP(summary.maintenanceSpending)}
          subtitle={
            settings.accountingMode === 'per_km' ? 'للمتابعة (غير مخصومة مرتين)' : 'مضمنة في المصاريف'
          }
          icon={<Wrench className="w-4 h-4" />}
        />
      </div>

      {/* Daily Performance Chart */}
      <Card>
        <h2 className="text-base font-bold text-slate-900 dark:text-white mb-4">
          {mode === 'weekly' ? 'الأداء اليومي خلال الأسبوع' : 'الأداء اليومي خلال الشهر'}
        </h2>
        <div className="h-64 w-full" dir="ltr">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={dailyBreakdown} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.2} />
              <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#94a3b8' }} />
              <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} />
              <Tooltip
                formatter={(v: number) => [formatEGP(v, true), 'صافي الربح']}
                contentStyle={{
                  backgroundColor: '#0b152c',
                  borderColor: '#1d3260',
                  borderRadius: '12px',
                  color: '#f8fafc',
                }}
              />
              <Bar dataKey="profit" radius={[6, 6, 0, 0]}>
                {dailyBreakdown.map((entry, idx) => (
                  <Cell key={idx} fill={entry.profit >= 0 ? '#10b981' : '#ef4444'} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Card>

      {/* Weekly Breakdown inside Monthly Report */}
      {mode === 'monthly' && monthlyWeeklyBreakdown.length > 0 && (
        <Card>
          <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">
            الأداء الأسبوعي داخل الشهر
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            {monthlyWeeklyBreakdown.map((w) => (
              <div
                key={w.label}
                className="p-3.5 rounded-xl bg-slate-50 dark:bg-navy-950/60 border border-slate-200 dark:border-navy-800 space-y-1"
              >
                <div className="text-xs font-bold text-slate-500 dark:text-slate-400">{w.label}</div>
                <div
                  className={`num-tabular text-base font-extrabold ${
                    w.profit >= 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {formatEGP(w.profit, true)}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 num-tabular">
                  {w.trips} رحلة • {formatKm(w.km)}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Separate Empty Movements View in Reports */}
      <Card>
        <div className="flex items-center justify-between gap-2 mb-3">
          <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Car className="w-5 h-5 text-amber-500" />
            الحركات الفاضية في هذه الفترة ({periodMovements.length})
          </h2>
          <Badge tone="warn">إجمالي: {formatKm(summary.emptyDistance)}</Badge>
        </div>
        {periodMovements.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            لا توجد حركات فاضية مسجلة خلال هذه الفترة.
          </p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-navy-800">
            {periodMovements.map((m) => (
              <div key={m.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                <div>
                  <div className="font-bold text-slate-800 dark:text-slate-100">
                    {m.startLocation || 'نقطة البداية'} ← {m.destination || 'الوجهة'}
                  </div>
                  <div className="text-slate-500 dark:text-slate-400">
                    {formatDateEgypt(m.date)} {m.notes ? `• ${m.notes}` : ''}
                  </div>
                </div>
                <Badge tone="warn">{formatKm(m.distance)}</Badge>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
};
