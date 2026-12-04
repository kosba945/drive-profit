import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  TrendingUp,
  TrendingDown,
  Wallet,
  Percent,
  Gauge,
  Route,
  Calculator,
  Plus,
  Wrench,
  Target,
  Award,
  AlertTriangle,
  ArrowLeft,
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  AreaChart,
  Area,
  PieChart,
  Pie,
  Cell,
  Legend,
} from 'recharts';
import { useAppData } from '../hooks/useAppData';
import { useMidnightRollover } from '../hooks/useMidnightRollover';
import {
  calculatePeriodSummary,
  calculateTripBreakdown,
  round2,
} from '../utils/calculations';
import {
  endOfCairoDay,
  endOfCairoMonth,
  endOfCairoWeek,
  getCairoDateParts,
  shiftCairoDays,
  startOfCairoDay,
  startOfCairoMonth,
  startOfCairoWeek,
} from '../utils/cairoDate';
import {
  formatDateEgypt,
  formatEGP,
  formatKm,
  formatNumber,
  formatShortDayEgypt,
  formatShortMonthEgypt,
} from '../utils/formatters';
import { getExpenseCategoryLabel } from '../utils/vehicleExpenses';
import { PageHeader } from '../components/layout/PageHeader';
import { StatCard } from '../components/ui/StatCard';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { WhatsAppSupportLink } from '../components/ui/WhatsAppSupportLink';
import { Badge } from '../components/ui/Badge';
import { EmptyState } from '../components/ui/EmptyState';
import { TripFormModal } from '../components/trips/TripFormModal';

type ChartTab = 'daily' | 'weekly' | 'monthly';

export const DashboardPage: React.FC = () => {
  const {
    trips,
    emptyMovements,
    movementsByTripId,
    fuelRecords,
    maintenanceRecords,
    settings,
    fuelAnalytics,
    expenseAnalytics,
    customExpenseCategories,
    maintenanceReminders,
  } = useAppData();

  const [tripModalOpen, setTripModalOpen] = useState(false);
  const [chartTab, setChartTab] = useState<ChartTab>('daily');

  const now = useMidnightRollover();

  const todaySummary = useMemo(
    () =>
      calculatePeriodSummary({
        trips,
        emptyMovements,
        fuelRecords,
        maintenanceRecords,
        settings,
        startDate: startOfCairoDay(now),
        endDate: endOfCairoDay(now),
        actualFuelCostPerKm: fuelAnalytics.actualFuelCostPerKm,
      }),
    [trips, emptyMovements, fuelRecords, maintenanceRecords, settings, now, fuelAnalytics.actualFuelCostPerKm]
  );

  const weekSummary = useMemo(
    () =>
      calculatePeriodSummary({
        trips,
        emptyMovements,
        fuelRecords,
        maintenanceRecords,
        settings,
        startDate: startOfCairoWeek(now),
        endDate: endOfCairoWeek(now),
        actualFuelCostPerKm: fuelAnalytics.actualFuelCostPerKm,
      }),
    [trips, emptyMovements, fuelRecords, maintenanceRecords, settings, now, fuelAnalytics.actualFuelCostPerKm]
  );

  const monthSummary = useMemo(
    () =>
      calculatePeriodSummary({
        trips,
        emptyMovements,
        fuelRecords,
        maintenanceRecords,
        settings,
        startDate: startOfCairoMonth(now),
        endDate: endOfCairoMonth(now),
        actualFuelCostPerKm: fuelAnalytics.actualFuelCostPerKm,
      }),
    [trips, emptyMovements, fuelRecords, maintenanceRecords, settings, now, fuelAnalytics.actualFuelCostPerKm]
  );

  const weeklyTargetPct = useMemo(() => {
    if (!settings.weeklyTarget || settings.weeklyTarget <= 0) return 0;
    return Math.max(0, round2((weekSummary.netProfit / settings.weeklyTarget) * 100));
  }, [weekSummary.netProfit, settings.weeklyTarget]);

  // Last 7 days profit series + Best/Worst day (over last 30 days with activity)
  const dailySeries = useMemo(() => {
    const items: Array<{ label: string; iso: string; profit: number; revenue: number; trips: number }> = [];
    for (let i = 6; i >= 0; i--) {
      const d = shiftCairoDays(now, -i);
      const summary = calculatePeriodSummary({
        trips,
        emptyMovements,
        fuelRecords,
        maintenanceRecords,
        settings,
        startDate: startOfCairoDay(d),
        endDate: endOfCairoDay(d),
        actualFuelCostPerKm: fuelAnalytics.actualFuelCostPerKm,
      });
      items.push({
        label: formatShortDayEgypt(d.toISOString()),
        iso: d.toISOString(),
        profit: summary.netProfit,
        revenue: summary.totalRevenue,
        trips: summary.tripCount,
      });
    }
    return items;
  }, [trips, emptyMovements, fuelRecords, maintenanceRecords, settings, now, fuelAnalytics.actualFuelCostPerKm]);

  const weeklySeries = useMemo(() => {
    const items: Array<{ label: string; profit: number; revenue: number }> = [];
    for (let i = 5; i >= 0; i--) {
      const ref = shiftCairoDays(now, -i * 7);
      const ws = startOfCairoWeek(ref);
      const we = endOfCairoWeek(ref);
      const wsParts = getCairoDateParts(ws);
      const summary = calculatePeriodSummary({
        trips,
        emptyMovements,
        fuelRecords,
        maintenanceRecords,
        settings,
        startDate: ws,
        endDate: we,
        actualFuelCostPerKm: fuelAnalytics.actualFuelCostPerKm,
      });
      items.push({
        label: i === 0 ? 'هذا الأسبوع' : `${wsParts.day}/${wsParts.month}`,
        profit: summary.netProfit,
        revenue: summary.totalRevenue,
      });
    }
    return items;
  }, [trips, emptyMovements, fuelRecords, maintenanceRecords, settings, now, fuelAnalytics.actualFuelCostPerKm]);

  const monthlySeries = useMemo(() => {
    const items: Array<{ label: string; profit: number; revenue: number }> = [];
    for (let i = 5; i >= 0; i--) {
      const mStart = startOfCairoMonth(now, -i);
      const summary = calculatePeriodSummary({
        trips,
        emptyMovements,
        fuelRecords,
        maintenanceRecords,
        settings,
        startDate: mStart,
        endDate: endOfCairoMonth(now, -i),
        actualFuelCostPerKm: fuelAnalytics.actualFuelCostPerKm,
      });
      items.push({
        label: formatShortMonthEgypt(mStart.toISOString()),
        profit: summary.netProfit,
        revenue: summary.totalRevenue,
      });
    }
    return items;
  }, [trips, emptyMovements, fuelRecords, maintenanceRecords, settings, now, fuelAnalytics.actualFuelCostPerKm]);

  const { bestDay, worstDay } = useMemo(() => {
    const activeDays = dailySeries.filter((d) => d.trips > 0);
    if (activeDays.length === 0) return { bestDay: null, worstDay: null };
    const sorted = [...activeDays].sort((a, b) => b.profit - a.profit);
    return { bestDay: sorted[0], worstDay: sorted[sorted.length - 1] };
  }, [dailySeries]);

  const distancePieData = useMemo(
    () => [
      { name: 'كم مدفوعة', value: monthSummary.paidDistance },
      { name: 'كم فاضية', value: monthSummary.emptyDistance },
    ],
    [monthSummary.paidDistance, monthSummary.emptyDistance]
  );

  const recentTrips = useMemo(() => {
    return trips.slice(0, 5).map((trip) =>
      calculateTripBreakdown(trip, movementsByTripId.get(trip.id) ?? [], {
        actualFuelCostPerKm: fuelAnalytics.actualFuelCostPerKm,
        settings,
      })
    );
  }, [trips, movementsByTripId, settings, fuelAnalytics.actualFuelCostPerKm]);

  const activeChartData =
    chartTab === 'daily' ? dailySeries : chartTab === 'weekly' ? weeklySeries : monthlySeries;

  return (
    <div className="space-y-5">
      <PageHeader
        title="لوحة التحكم المالية"
        subtitle={`وضع المحاسبة الحالي: ${
          settings.accountingMode === 'per_km'
            ? `تكلفة شاملة للكيلومتر (${settings.operatingCostPerKm} ج.م/كم)`
            : 'التكلفة الفعلية التفصيلية (بنزين فعلي + صيانة)'
        }`}
        actions={
          <>
            <WhatsAppSupportLink size="sm" testId="dashboard-whatsapp-support-link" />
            <Link to="/calculator">
              <Button variant="secondary" size="sm">
                <Calculator className="w-4 h-4" />
                حاسبة المشوار
              </Button>
            </Link>
            <Button variant="emerald" size="sm" onClick={() => setTripModalOpen(true)}>
              <Plus className="w-4 h-4" />
              إضافة رحلة
            </Button>
          </>
        }
      />

      {/* Primary Net Profit Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        <StatCard
          title="صافي ربح اليوم"
          value={formatEGP(todaySummary.netProfit, true)}
          subtitle={`${todaySummary.tripCount} رحلة • ${formatKm(todaySummary.totalDistance)}`}
          tone={todaySummary.netProfit > 0 ? 'profit' : todaySummary.netProfit < 0 ? 'loss' : 'default'}
          icon={
            todaySummary.netProfit >= 0 ? (
              <TrendingUp className="w-5 h-5" />
            ) : (
              <TrendingDown className="w-5 h-5" />
            )
          }
        />
        <StatCard
          title="صافي ربح هذا الأسبوع"
          value={formatEGP(weekSummary.netProfit, true)}
          subtitle={`${weekSummary.tripCount} رحلة • متوسط ${formatEGP(weekSummary.averageProfitPerKm)}/كم`}
          tone={weekSummary.netProfit > 0 ? 'profit' : weekSummary.netProfit < 0 ? 'loss' : 'default'}
          icon={<Wallet className="w-5 h-5" />}
        />
        <StatCard
          title="صافي ربح هذا الشهر"
          value={formatEGP(monthSummary.netProfit, true)}
          subtitle={`${monthSummary.tripCount} رحلة • ${formatKm(monthSummary.totalDistance)}`}
          tone={monthSummary.netProfit > 0 ? 'profit' : monthSummary.netProfit < 0 ? 'loss' : 'default'}
          icon={<TrendingUp className="w-5 h-5" />}
        />
      </div>

      {/* Revenue / Commission / Operating Costs (This Month) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        <StatCard
          compact
          title="إجمالي الإيرادات (الشهر)"
          value={formatEGP(monthSummary.totalRevenue)}
          subtitle={`متوسط الأجرة: ${formatEGP(monthSummary.averageTripFare)}`}
          icon={<Wallet className="w-4 h-4" />}
        />
        <StatCard
          compact
          title="إجمالي العمولة (الشهر)"
          value={formatEGP(monthSummary.totalCommission)}
          subtitle={`عمولة افتراضية: ${settings.commissionRate}%`}
          tone="warn"
          icon={<Percent className="w-4 h-4" />}
        />
        <StatCard
          compact
          title="إجمالي تكاليف التشغيل (الشهر)"
          value={formatEGP(monthSummary.totalOperatingExpenses)}
          subtitle={
            monthSummary.accountingMode === 'per_km'
              ? 'حسب تكلفة الكيلومتر (بدون خصم مزدوج)'
              : 'بنزين فعلي + صيانة مسجلة'
          }
          tone="loss"
          icon={<Gauge className="w-4 h-4" />}
        />
      </div>

      {/* Weekly Target + Best/Worst Day */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card className="lg:col-span-2">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <Target className="w-5 h-5 text-emerald-500" />
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                هدف الربح الأسبوعي
              </h2>
            </div>
            <Badge tone={weeklyTargetPct >= 100 ? 'profit' : weeklyTargetPct >= 50 ? 'warn' : 'neutral'}>
              {formatNumber(weeklyTargetPct, 0)}% مكتمل
            </Badge>
          </div>
          <div className="flex items-baseline justify-between text-sm mb-2">
            <span className="num-tabular font-bold text-slate-900 dark:text-white">
              {formatEGP(weekSummary.netProfit)}
            </span>
            <span className="num-tabular text-xs text-slate-500 dark:text-slate-400">
              الهدف: {formatEGP(settings.weeklyTarget)}
            </span>
          </div>
          <div className="w-full h-3 rounded-full bg-slate-200 dark:bg-navy-800 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-500 ${
                weeklyTargetPct >= 100
                  ? 'bg-emerald-500'
                  : weeklyTargetPct >= 50
                    ? 'bg-amber-500'
                    : 'bg-sky-500'
              }`}
              style={{ width: `${Math.min(100, Math.max(0, weeklyTargetPct))}%` }}
            />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4 pt-4 border-t border-slate-100 dark:border-navy-800">
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">كم مدفوعة (الشهر)</div>
              <div className="text-sm font-bold num-tabular text-emerald-600 dark:text-emerald-400">
                {formatKm(monthSummary.paidDistance)}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">كم فاضية (الشهر)</div>
              <div className="text-sm font-bold num-tabular text-amber-600 dark:text-amber-400">
                {formatKm(monthSummary.emptyDistance)}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">متوسط ربح الرحلة</div>
              <div className="text-sm font-bold num-tabular text-slate-900 dark:text-white">
                {formatEGP(monthSummary.averageProfitPerTrip)}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">متوسط الربح / كم</div>
              <div className="text-sm font-bold num-tabular text-slate-900 dark:text-white">
                {formatEGP(monthSummary.averageProfitPerKm)}
              </div>
            </div>
          </div>
        </Card>

        <Card className="flex flex-col justify-between gap-3">
          <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Award className="w-5 h-5 text-amber-500" />
            أداء آخر 7 أيام
          </h2>
          {bestDay ? (
            <div className="space-y-3">
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
                <div className="text-xs text-emerald-700 dark:text-emerald-300 font-semibold">
                  أفضل يوم أداءً
                </div>
                <div className="flex items-center justify-between mt-1">
                  <span className="text-sm font-bold text-slate-900 dark:text-white">
                    {bestDay.label}
                  </span>
                  <span className="num-tabular text-sm font-extrabold text-emerald-600 dark:text-emerald-400">
                    {formatEGP(bestDay.profit, true)}
                  </span>
                </div>
              </div>
              {worstDay && (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20">
                  <div className="text-xs text-rose-700 dark:text-rose-300 font-semibold">
                    أقل يوم أداءً
                  </div>
                  <div className="flex items-center justify-between mt-1">
                    <span className="text-sm font-bold text-slate-900 dark:text-white">
                      {worstDay.label}
                    </span>
                    <span className="num-tabular text-sm font-extrabold text-rose-600 dark:text-rose-400">
                      {formatEGP(worstDay.profit, true)}
                    </span>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              سجّل رحلاتك اليومية ليتم تحديد أفضل وأقل يوم أداءً تلقائياً.
            </p>
          )}
        </Card>
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Profit Chart (Daily / Weekly / Monthly) */}
        <Card className="lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              تطور صافي الربح
            </h2>
            <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-navy-950">
              {(
                [
                  { id: 'daily', label: 'يومي' },
                  { id: 'weekly', label: 'أسبوعي' },
                  { id: 'monthly', label: 'شهري' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setChartTab(tab.id)}
                  className={`px-3 py-1 rounded-lg text-xs font-bold transition-colors ${
                    chartTab === tab.id
                      ? 'bg-white dark:bg-navy-800 text-emerald-600 dark:text-emerald-400 shadow-xs'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="h-64 w-full" dir="ltr">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={activeChartData} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.2} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} />
                <Tooltip
                  formatter={(value: number) => [formatEGP(value, true), 'صافي الربح']}
                  contentStyle={{
                    backgroundColor: '#0b152c',
                    borderColor: '#1d3260',
                    borderRadius: '12px',
                    color: '#f8fafc',
                    direction: 'rtl',
                  }}
                />
                <Bar dataKey="profit" radius={[6, 6, 0, 0]}>
                  {activeChartData.map((entry, idx) => (
                    <Cell key={idx} fill={entry.profit >= 0 ? '#10b981' : '#ef4444'} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>

        {/* Paid vs Empty Distance Chart */}
        <Card>
          <h2 className="text-base font-bold text-slate-900 dark:text-white mb-2">
            المسافة المدفوعة مقابل الفاضية
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
            إجمالي مسافة هذا الشهر: {formatKm(monthSummary.totalDistance)}
          </p>
          {monthSummary.totalDistance > 0 ? (
            <div className="h-56 w-full" dir="ltr">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={distancePieData}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="48%"
                    innerRadius={52}
                    outerRadius={76}
                    paddingAngle={4}
                  >
                    <Cell fill="#10b981" />
                    <Cell fill="#f59e0b" />
                  </Pie>
                  <Tooltip
                    formatter={(value: number) => [formatKm(value), 'المسافة']}
                    contentStyle={{
                      backgroundColor: '#0b152c',
                      borderColor: '#1d3260',
                      borderRadius: '12px',
                      color: '#f8fafc',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-56 flex items-center justify-center text-xs text-slate-500 dark:text-slate-400">
              لا توجد مسافات مسجلة هذا الشهر بعد.
            </div>
          )}
        </Card>
      </div>

      {/* Fuel Consumption Trend (if available) */}
      {fuelAnalytics.fullToFullPoints.length > 0 && (
        <Card>
          <div className="flex items-center justify-between gap-2 mb-3">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                اتجاه استهلاك البنزين (تفويل كامل)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                المتوسط الفعلي: {formatNumber(fuelAnalytics.averageConsumptionPer100Km ?? 0, 1)} لتر/100 كم
              </p>
            </div>
            <Link to="/fuel" className="text-xs font-bold text-emerald-500 hover:underline">
              سجل البنزين
            </Link>
          </div>
          <div className="h-52 w-full" dir="ltr">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={fuelAnalytics.fullToFullPoints.map((p) => ({
                  date: formatDateEgypt(p.date),
                  consumption: p.consumptionPer100Km,
                }))}
                margin={{ top: 8, right: 8, left: -12, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.2} />
                <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} />
                <Tooltip
                  formatter={(v: number) => [`${v} لتر/100كم`, 'الاستهلاك']}
                  contentStyle={{
                    backgroundColor: '#0b152c',
                    borderColor: '#1d3260',
                    borderRadius: '12px',
                    color: '#f8fafc',
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="consumption"
                  stroke="#34d399"
                  fill="#10b981"
                  fillOpacity={0.18}
                  strokeWidth={2.5}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}

      {/* Bottom Row: Recent Trips & Upcoming Maintenance */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Route className="w-5 h-5 text-emerald-500" />
              أحدث الرحلات
            </h2>
            <Link
              to="/trips"
              className="inline-flex items-center gap-1 text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:underline"
            >
              عرض الكل
              <ArrowLeft className="w-3.5 h-3.5" />
            </Link>
          </div>
          {recentTrips.length === 0 ? (
            <EmptyState
              icon={<Route className="w-6 h-6" />}
              title="لا توجد رحلات مسجلة بعد"
              description="ابدأ بتقييم عرض رحلة في الحاسبة أو أضف رحلتك الأولى مباشرة."
              action={
                <Button size="sm" variant="emerald" onClick={() => setTripModalOpen(true)}>
                  <Plus className="w-4 h-4" />
                  إضافة أول رحلة
                </Button>
              }
            />
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-navy-800">
              {recentTrips.map((b) => (
                <Link
                  key={b.trip.id}
                  to={`/trips/${b.trip.id}`}
                  className="flex items-center justify-between gap-3 py-3 hover:bg-slate-50 dark:hover:bg-navy-800/50 -mx-2 px-2 rounded-xl transition-colors"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                      {b.trip.pickup} ← {b.trip.destination}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-2 flex-wrap">
                      <span>{formatDateEgypt(b.trip.date)}</span>
                      <span>• {formatKm(b.paidDistance)}</span>
                      {b.emptyDistance > 0 && (
                        <span className="text-amber-600 dark:text-amber-400">
                          + {formatKm(b.emptyDistance)} فاضي
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="text-left shrink-0">
                    <div
                      className={`num-tabular text-sm font-extrabold ${
                        b.finalProfit >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {formatEGP(b.finalProfit, true)}
                    </div>
                    <div className="num-tabular text-[11px] text-slate-500 dark:text-slate-400">
                      أجرة {formatEGP(b.grossFare)}
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </Card>

        <Card>
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Wrench className="w-5 h-5 text-amber-500" />
              مصاريف العربية والتنبيهات
            </h2>
            <Link
              to="/maintenance"
              className="inline-flex items-center gap-1 text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:underline"
            >
              إدارة المصاريف
              <ArrowLeft className="w-3.5 h-3.5" />
            </Link>
          </div>
          <div className="grid grid-cols-2 gap-2.5 mb-3 text-xs">
            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-navy-950/60 border border-slate-200/70 dark:border-navy-800">
              <div className="text-slate-500 dark:text-slate-400">مصاريف الشهر</div>
              <div className="num-tabular font-extrabold text-slate-900 dark:text-white mt-0.5">
                {formatEGP(expenseAnalytics.monthlyExpenses)}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-navy-950/60 border border-slate-200/70 dark:border-navy-800">
              <div className="text-slate-500 dark:text-slate-400">مصاريف السنة</div>
              <div className="num-tabular font-extrabold text-slate-900 dark:text-white mt-0.5">
                {formatEGP(expenseAnalytics.yearlyExpenses)}
              </div>
            </div>
          </div>
          {maintenanceReminders.length === 0 ? (
            <EmptyState
              icon={<Wrench className="w-6 h-6" />}
              title="لا توجد تنبيهات مصاريف حالياً"
              description="أضف سجلات مصاريف العربية مع موعد أو عداد التذكير القادم لمتابعتها مبكراً."
            />
          ) : (
            <div className="space-y-2.5">
              {maintenanceReminders.slice(0, 4).map((rem) => (
                <div
                  key={rem.record.id}
                  className={`p-3 rounded-xl border flex items-center justify-between gap-3 ${
                    rem.status === 'overdue'
                      ? 'bg-rose-500/10 border-rose-500/30'
                      : rem.status === 'upcoming'
                        ? 'bg-amber-500/10 border-amber-500/30'
                        : 'bg-slate-50 dark:bg-navy-950/60 border-slate-200 dark:border-navy-800'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      {rem.status === 'overdue' && (
                        <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0" />
                      )}
                      <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                        {getExpenseCategoryLabel(rem.record, customExpenseCategories)}
                      </span>
                    </div>
                    <div className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                      {rem.record.nextServiceDate && (
                        <span>الموعد: {formatDateEgypt(rem.record.nextServiceDate)} </span>
                      )}
                      {rem.record.nextServiceOdometer && (
                        <span>• العداد: {formatNumber(rem.record.nextServiceOdometer, 0)} كم</span>
                      )}
                    </div>
                  </div>
                  <Badge
                    tone={
                      rem.status === 'overdue'
                        ? 'loss'
                        : rem.status === 'upcoming'
                          ? 'warn'
                          : 'neutral'
                    }
                  >
                    {rem.status === 'overdue'
                      ? 'متأخر'
                      : rem.status === 'upcoming'
                        ? 'قريب'
                        : 'مجدول'}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <TripFormModal open={tripModalOpen} onClose={() => setTripModalOpen(false)} />
    </div>
  );
};
