import type {
  AppSettings,
  EmptyMovement,
  FuelRecord,
  MaintenanceRecord,
  PeriodSummary,
  Trip,
} from '../types/models';
import { calculatePeriodSummary } from './calculations';
import {
  endOfCairoDay,
  endOfCairoMonth,
  endOfCairoWeek,
  formatCairoDateKey,
  getCairoDateParts,
  shiftCairoDays,
  startOfCairoDay,
  startOfCairoMonth,
  startOfCairoWeek,
} from './cairoDate';
import { formatDateEgypt, formatMonthYearEgypt, formatShortDayEgypt } from './formatters';

export type ReportMode = 'weekly' | 'monthly';

export interface DailyReportRow {
  date: string;
  label: string;
  revenue: number;
  commission: number;
  operating: number;
  profit: number;
  paidKm: number;
  emptyKm: number;
  trips: number;
}

export interface MonthlyWeeklyRow {
  label: string;
  revenue: number;
  profit: number;
  km: number;
  trips: number;
}

export interface ReportPeriodInput {
  mode: ReportMode;
  weekOffset: number;
  monthOffset: number;
  referenceDate: Date;
}

export interface ReportPeriodDataInput {
  trips: Trip[];
  emptyMovements: EmptyMovement[];
  fuelRecords: FuelRecord[];
  maintenanceRecords: MaintenanceRecord[];
  settings: AppSettings;
  actualFuelCostPerKm: number | null;
}

/**
 * Computes Cairo-calendar report period bounds and localized period label.
 */
export function getReportPeriodRange(input: ReportPeriodInput): {
  periodStart: Date;
  periodEnd: Date;
  periodLabel: string;
} {
  const { mode, weekOffset, monthOffset, referenceDate } = input;
  if (mode === 'weekly') {
    const ref = shiftCairoDays(referenceDate, weekOffset * 7);
    const periodStart = startOfCairoWeek(ref);
    const periodEnd = endOfCairoWeek(ref);
    return {
      periodStart,
      periodEnd,
      periodLabel: `${formatDateEgypt(periodStart.toISOString())} — ${formatDateEgypt(periodEnd.toISOString())}`,
    };
  }

  const periodStart = startOfCairoMonth(referenceDate, monthOffset);
  const periodEnd = endOfCairoMonth(referenceDate, monthOffset);
  return {
    periodStart,
    periodEnd,
    periodLabel: formatMonthYearEgypt(periodStart.toISOString()),
  };
}

/**
 * Builds per-day summary rows keyed by Africa/Cairo local calendar dates (YYYY-MM-DD).
 */
export function buildDailyReportRows(
  params: ReportPeriodDataInput & {
    mode: ReportMode;
    periodStart: Date;
    periodEnd: Date;
  }
): DailyReportRow[] {
  const {
    mode,
    periodStart,
    periodEnd,
    trips,
    emptyMovements,
    fuelRecords,
    maintenanceRecords,
    settings,
    actualFuelCostPerKm,
  } = params;

  const rows: DailyReportRow[] = [];
  const endKey = formatCairoDateKey(periodEnd);
  let dayOffset = 0;

  while (dayOffset < 32) {
    const dayRef = shiftCairoDays(periodStart, dayOffset);
    const dateKey = formatCairoDateKey(dayRef);
    if (!dateKey || dateKey > endKey) break;

    const dayStart = startOfCairoDay(dayRef);
    const dayEnd = endOfCairoDay(dayRef);
    const daySummary = calculatePeriodSummary({
      trips,
      emptyMovements,
      fuelRecords,
      maintenanceRecords,
      settings,
      startDate: dayStart,
      endDate: dayEnd,
      actualFuelCostPerKm,
    });

    rows.push({
      date: dateKey,
      label:
        mode === 'weekly'
          ? formatShortDayEgypt(dayRef.toISOString())
          : String(getCairoDateParts(dayRef).day),
      revenue: daySummary.totalRevenue,
      commission: daySummary.totalCommission,
      operating: daySummary.totalOperatingExpenses,
      profit: daySummary.netProfit,
      paidKm: daySummary.paidDistance,
      emptyKm: daySummary.emptyDistance,
      trips: daySummary.tripCount,
    });

    dayOffset += 1;
  }

  return rows;
}

/**
 * Builds 7-day chunk summaries within a monthly period using Cairo local days.
 */
export function buildMonthlyWeeklyBreakdown(
  params: ReportPeriodDataInput & {
    periodStart: Date;
    periodEnd: Date;
  }
): MonthlyWeeklyRow[] {
  const {
    periodStart,
    periodEnd,
    trips,
    emptyMovements,
    fuelRecords,
    maintenanceRecords,
    settings,
    actualFuelCostPerKm,
  } = params;

  const weeks: MonthlyWeeklyRow[] = [];
  const endKey = formatCairoDateKey(periodEnd);
  let dayOffset = 0;
  let idx = 1;

  while (dayOffset < 32) {
    const startRef = shiftCairoDays(periodStart, dayOffset);
    if (formatCairoDateKey(startRef) > endKey) break;

    const endCandidateRef = shiftCairoDays(periodStart, dayOffset + 6);
    const wStart = startOfCairoDay(startRef);
    const candidateEnd = endOfCairoDay(endCandidateRef);
    const wEnd = candidateEnd > periodEnd ? periodEnd : candidateEnd;

    const s = calculatePeriodSummary({
      trips,
      emptyMovements,
      fuelRecords,
      maintenanceRecords,
      settings,
      startDate: wStart,
      endDate: wEnd,
      actualFuelCostPerKm,
    });

    weeks.push({
      label: `الأسبوع ${idx}`,
      revenue: s.totalRevenue,
      profit: s.netProfit,
      km: s.totalDistance,
      trips: s.tripCount,
    });

    dayOffset += 7;
    idx += 1;
  }

  return weeks;
}

/**
 * Builds the CSV filename (stamped with Cairo local start date) and tabular rows.
 */
export function buildReportCsvExport(params: {
  mode: ReportMode;
  periodStart: Date;
  summary: PeriodSummary;
  dailyBreakdown: DailyReportRow[];
}): {
  filename: string;
  headers: string[];
  rows: Array<Array<string | number>>;
} {
  const { mode, periodStart, summary, dailyBreakdown } = params;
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

  const rows: Array<Array<string | number>> = dailyBreakdown.map((d) => [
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
  const stamp = formatCairoDateKey(periodStart);
  return {
    filename: `${filePrefix}-${stamp}.csv`,
    headers,
    rows,
  };
}
