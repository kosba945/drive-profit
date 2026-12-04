import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Search, Route, Filter, ArrowLeft, Car } from 'lucide-react';
import { useAppData } from '../hooks/useAppData';
import {
  calculateTripBreakdown,
  endOfDay,
  endOfMonth,
  endOfWeekEgypt,
  isDateInRange,
  round2,
  startOfDay,
  startOfMonth,
  startOfWeekEgypt,
} from '../utils/calculations';
import {
  formatDateTimeEgypt,
  formatEGP,
  formatKm,
  PLATFORM_LABELS,
} from '../utils/formatters';
import { PageHeader } from '../components/layout/PageHeader';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { EmptyState } from '../components/ui/EmptyState';
import { TripFormModal } from '../components/trips/TripFormModal';

type DateFilter = 'all' | 'today' | 'week' | 'month' | 'custom';
type ProfitFilter = 'all' | 'profitable' | 'loss' | 'with_empty';

export const TripsPage: React.FC = () => {
  const { trips, movementsByTripId, settings, fuelAnalytics } = useAppData();

  const [tripModalOpen, setTripModalOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFilter, setDateFilter] = useState<DateFilter>('all');
  const [profitFilter, setProfitFilter] = useState<ProfitFilter>('all');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');

  const breakdowns = useMemo(() => {
    return trips.map((trip) =>
      calculateTripBreakdown(trip, movementsByTripId.get(trip.id) ?? [], {
        actualFuelCostPerKm: fuelAnalytics.actualFuelCostPerKm,
        settings,
      })
    );
  }, [trips, movementsByTripId, settings, fuelAnalytics.actualFuelCostPerKm]);

  const filtered = useMemo(() => {
    const now = new Date();
    const q = searchQuery.trim().toLowerCase();

    return breakdowns.filter((b) => {
      if (q) {
        const hay = `${b.trip.pickup} ${b.trip.destination} ${b.trip.notes ?? ''} ${b.trip.platform}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }

      if (dateFilter === 'today') {
        if (!isDateInRange(b.trip.date, startOfDay(now), endOfDay(now))) return false;
      } else if (dateFilter === 'week') {
        if (!isDateInRange(b.trip.date, startOfWeekEgypt(now), endOfWeekEgypt(now))) return false;
      } else if (dateFilter === 'month') {
        if (!isDateInRange(b.trip.date, startOfMonth(now), endOfMonth(now))) return false;
      } else if (dateFilter === 'custom') {
        if (customStart) {
          const s = startOfDay(new Date(customStart));
          if (new Date(b.trip.date).getTime() < s.getTime()) return false;
        }
        if (customEnd) {
          const e = endOfDay(new Date(customEnd));
          if (new Date(b.trip.date).getTime() > e.getTime()) return false;
        }
      }

      if (profitFilter === 'profitable' && b.finalProfit <= 0) return false;
      if (profitFilter === 'loss' && b.finalProfit >= 0) return false;
      if (profitFilter === 'with_empty' && b.emptyDistance <= 0) return false;

      return true;
    });
  }, [breakdowns, searchQuery, dateFilter, profitFilter, customStart, customEnd]);

  const totals = useMemo(() => {
    return filtered.reduce(
      (acc, b) => ({
        fare: round2(acc.fare + b.grossFare),
        profit: round2(acc.profit + b.finalProfit),
        paidKm: round2(acc.paidKm + b.paidDistance),
        emptyKm: round2(acc.emptyKm + b.emptyDistance),
      }),
      { fare: 0, profit: 0, paidKm: 0, emptyKm: 0 }
    );
  }, [filtered]);

  return (
    <div className="space-y-5">
      <PageHeader
        title="سجل الرحلات"
        subtitle={`إجمالي ${trips.length} رحلة مدفوعة مسجلة`}
        actions={
          <Button variant="emerald" size="sm" onClick={() => setTripModalOpen(true)}>
            <Plus className="w-4 h-4" />
            إضافة رحلة جديدة
          </Button>
        }
      />

      {/* Search and Filters */}
      <Card padding="sm" className="space-y-3">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            placeholder="ابحث بنقطة الانطلاق، الوجهة، أو الملاحظات..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full rounded-xl bg-slate-50 dark:bg-navy-950/80 border border-slate-200 dark:border-navy-700 pr-10 pl-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Filter className="w-3.5 h-3.5 text-slate-400 ml-1" />
          {(
            [
              { id: 'all', label: 'الكل' },
              { id: 'today', label: 'اليوم' },
              { id: 'week', label: 'هذا الأسبوع' },
              { id: 'month', label: 'هذا الشهر' },
              { id: 'custom', label: 'فترة مخصصة' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setDateFilter(f.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                dateFilter === f.id
                  ? 'bg-navy-800 text-white dark:bg-emerald-600'
                  : 'bg-slate-100 dark:bg-navy-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-navy-700'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {dateFilter === 'custom' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">من تاريخ</label>
              <input
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                className="w-full rounded-xl bg-slate-50 dark:bg-navy-950 border border-slate-300 dark:border-navy-700 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">إلى تاريخ</label>
              <input
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="w-full rounded-xl bg-slate-50 dark:bg-navy-950 border border-slate-300 dark:border-navy-700 px-3 py-2 text-xs"
              />
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-100 dark:border-navy-800">
          {(
            [
              { id: 'all', label: 'كل الحالات' },
              { id: 'profitable', label: 'رحلات مربحة' },
              { id: 'loss', label: 'رحلات خاسرة' },
              { id: 'with_empty', label: 'بها حركات فاضية' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setProfitFilter(f.id)}
              className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
                profitFilter === f.id
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/40'
                  : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-navy-800 border border-transparent'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </Card>

      {/* Filtered Summary Strip */}
      {filtered.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <Card padding="sm">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">عدد الرحلات</div>
            <div className="num-tabular text-base font-extrabold text-slate-900 dark:text-white">
              {filtered.length}
            </div>
          </Card>
          <Card padding="sm">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">إجمالي الأجرة</div>
            <div className="num-tabular text-base font-extrabold text-slate-900 dark:text-white">
              {formatEGP(totals.fare)}
            </div>
          </Card>
          <Card padding="sm">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">صافي الربح</div>
            <div
              className={`num-tabular text-base font-extrabold ${
                totals.profit >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {formatEGP(totals.profit, true)}
            </div>
          </Card>
          <Card padding="sm">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">مدفوع / فاضي</div>
            <div className="num-tabular text-sm font-bold text-slate-900 dark:text-white">
              {formatKm(totals.paidKm)}{' '}
              <span className="text-amber-500">/ {formatKm(totals.emptyKm)}</span>
            </div>
          </Card>
        </div>
      )}

      {/* Trips List */}
      {filtered.length === 0 ? (
        <EmptyState
          icon={<Route className="w-6 h-6" />}
          title={trips.length === 0 ? 'لم تسجّل أي رحلة بعد' : 'لا توجد رحلات مطابقة للفلتر'}
          description={
            trips.length === 0
              ? 'اضغط على "إضافة رحلة جديدة" أو استخدم حاسبة المشوار لتسجيل أول رحلة.'
              : 'جرّب تغيير معايير البحث أو الفترة الزمنية.'
          }
          action={
            trips.length === 0 ? (
              <Button variant="emerald" onClick={() => setTripModalOpen(true)}>
                <Plus className="w-4 h-4" />
                إضافة رحلة
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-3">
          {filtered.map((b) => (
            <Link key={b.trip.id} to={`/trips/${b.trip.id}`} className="block group">
              <Card className="hover:border-emerald-500/50 transition-all">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Badge tone="navy">{PLATFORM_LABELS[b.trip.platform]}</Badge>
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        {formatDateTimeEgypt(b.trip.date)}
                      </span>
                      {b.emptyMovements.length > 0 && (
                        <Badge tone="warn">
                          <Car className="w-3 h-3" />
                          {b.emptyMovements.length} حركة فاضية ({formatKm(b.emptyDistance)})
                        </Badge>
                      )}
                    </div>
                    <div className="text-base font-extrabold text-slate-900 dark:text-white group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors">
                      {b.trip.pickup} ← {b.trip.destination}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400 num-tabular">
                      <span>الأجرة: <strong className="text-slate-700 dark:text-slate-200">{formatEGP(b.grossFare)}</strong></span>
                      <span>المدفوعة: <strong>{formatKm(b.paidDistance)}</strong></span>
                      <span>العمولة: <strong className="text-amber-600 dark:text-amber-400">-{formatEGP(b.commission)}</strong></span>
                      <span>التكلفة: <strong className="text-rose-600 dark:text-rose-400">-{formatEGP(b.totalOperatingCost)}</strong></span>
                    </div>
                  </div>

                  <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-100 dark:border-navy-800 shrink-0">
                    <div className="text-left">
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">صافي الربح النهائي</div>
                      <div
                        className={`num-tabular text-lg font-extrabold ${
                          b.finalProfit > 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : b.finalProfit < 0
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {formatEGP(b.finalProfit, true)}
                      </div>
                    </div>
                    <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-600 dark:text-emerald-400">
                      التفاصيل
                      <ArrowLeft className="w-3.5 h-3.5" />
                    </span>
                  </div>
                </div>
              </Card>
            </Link>
          ))}
        </div>
      )}

      <TripFormModal open={tripModalOpen} onClose={() => setTripModalOpen(false)} />
    </div>
  );
};
