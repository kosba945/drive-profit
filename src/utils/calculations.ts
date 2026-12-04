import type {
  AccountingMode,
  AppSettings,
  CalculatorInput,
  CalculatorResult,
  CustomExpenseCategory,
  EmptyMovement,
  ExpenseGroupId,
  ExpenseGroupSummary,
  FuelAnalytics,
  FuelConsumptionPoint,
  FuelRecord,
  MaintenanceRecord,
  MaintenanceReminder,
  MonthlyExpenseTrendPoint,
  PeriodSummary,
  Trip,
  TripFinancialBreakdown,
  TripRecommendation,
  VehicleExpenseAnalytics,
} from '../types/models';
import { endOfCairoMonth, getCairoDateParts, startOfCairoMonth } from './cairoDate';
import { formatShortMonthEgypt } from './formatters';
import {
  EXPENSE_GROUPS,
  EXPENSE_GROUP_LABELS,
  resolveExpenseClassification,
} from './vehicleExpenses';

export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function classifyTripProfitability(
  expectedNetProfit: number,
  profitPerKm: number,
  profitableThresholdPerKm = 2.5,
  lowProfitThresholdPerKm = 0.5
): TripRecommendation {
  if (expectedNetProfit < -0.01) return 'loss';
  if (Math.abs(expectedNetProfit) <= 0.01 || profitPerKm < lowProfitThresholdPerKm) {
    return expectedNetProfit <= 0.01 ? 'break_even' : 'low_profit';
  }
  if (profitPerKm >= profitableThresholdPerKm) return 'profitable';
  return 'low_profit';
}

export function calculateTripOffer(
  input: CalculatorInput,
  thresholds?: { profitableThresholdPerKm?: number; lowProfitThresholdPerKm?: number }
): CalculatorResult {
  const grossFare = Math.max(0, Number(input.fare) || 0);
  const paidDistance = Math.max(0, Number(input.paidDistance) || 0);
  const emptyReturn = Math.max(0, Number(input.emptyReturnDistance) || 0);
  const additionalEmpty = Math.max(0, Number(input.additionalEmptyDistance) || 0);
  const commissionRate = Math.max(0, Number(input.commissionRate) || 0);
  const operatingCostPerKm = Math.max(0, Number(input.operatingCostPerKm) || 0);

  const emptyDistance = round2(emptyReturn + additionalEmpty);
  const totalDistance = round2(paidDistance + emptyDistance);
  const commission = round2((grossFare * commissionRate) / 100);
  const netRevenueAfterCommission = round2(grossFare - commission);
  const estimatedOperatingCost = round2(totalDistance * operatingCostPerKm);
  const expectedNetProfit = round2(grossFare - commission - estimatedOperatingCost);
  const profitPerKm = totalDistance > 0 ? round2(expectedNetProfit / totalDistance) : 0;
  const profitMargin = grossFare > 0 ? round2((expectedNetProfit / grossFare) * 100) : 0;

  const recommendation = classifyTripProfitability(
    expectedNetProfit,
    profitPerKm,
    thresholds?.profitableThresholdPerKm ?? 2.5,
    thresholds?.lowProfitThresholdPerKm ?? 0.5
  );

  return {
    grossFare,
    commission,
    netRevenueAfterCommission,
    paidDistance,
    emptyDistance,
    totalDistance,
    estimatedOperatingCost,
    expectedNetProfit,
    profitPerKm,
    profitMargin,
    recommendation,
  };
}

export function getDetailedFuelCostPerKm(
  fuelConsumptionPer100Km: number,
  fuelPricePerLiter: number
): number {
  const consumption = Math.max(0, Number(fuelConsumptionPer100Km) || 0);
  const price = Math.max(0, Number(fuelPricePerLiter) || 0);
  return round2((consumption / 100) * price);
}

/**
 * Returns the default per-km cost used by the offer calculator for the active accounting mode.
 * - per_km: returns settings.operatingCostPerKm.
 * - detailed: returns actual full-to-full fuel cost/km when available, else estimated fuel rate.
 * Maintenance is accounted for at period level in detailed mode and is never added here.
 */
export function getEffectiveCalculatorCostPerKm(
  settings: Pick<AppSettings, 'accountingMode' | 'operatingCostPerKm' | 'fuelConsumption' | 'fuelPrice'>,
  actualFuelCostPerKm?: number | null
): number {
  if (settings.accountingMode === 'detailed') {
    if (actualFuelCostPerKm !== null && actualFuelCostPerKm !== undefined && Number.isFinite(actualFuelCostPerKm)) {
      return round2(Math.max(0, actualFuelCostPerKm));
    }
    return getDetailedFuelCostPerKm(settings.fuelConsumption, settings.fuelPrice);
  }
  return round2(Math.max(0, Number(settings.operatingCostPerKm) || 0));
}

export function isNonNegativeFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/**
 * Parses a calculator numeric text input consistently across live preview and TripFormModal.
 * Blank, invalid, or negative values evaluate to 0 so clearing an input behaves identically everywhere.
 */
export function parseCalculatorNumericInput(raw: string): number {
  const trimmed = raw.trim();
  if (trimmed === '') return 0;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return parsed;
}

export interface TripCostFallbackContext {
  actualFuelCostPerKm?: number | null;
  settings?: Pick<AppSettings, 'operatingCostPerKm' | 'fuelConsumption' | 'fuelPrice'>;
}

/**
 * Resolves a trip's authoritative historical accounting mode without consulting current global settings.
 * Fallback rule for legacy or corrupted trips with missing/invalid accountingModeSnapshot:
 * - If a valid non-negative detailedFuelCostSnapshot exists, treat as 'detailed'.
 * - Otherwise default deterministically to 'per_km' (Drive Profit's original schema default)
 *   so historical trips and orphan empty movements never change basis when global settings change.
 */
export function resolveTripAccountingMode(trip: Partial<Trip> | undefined): AccountingMode {
  if (trip?.accountingModeSnapshot === 'per_km' || trip?.accountingModeSnapshot === 'detailed') {
    return trip.accountingModeSnapshot;
  }
  if (trip && isNonNegativeFiniteNumber(trip.detailedFuelCostSnapshot)) {
    return 'detailed';
  }
  return 'per_km';
}

/**
 * Resolves the effective per-km cost for a trip using its authoritative saved accounting mode.
 * Shared across calculateTripBreakdown, calculatePeriodSummary, TripFormModal, and EmptyMovementModal
 * so trip breakdowns, period summaries, edit previews, and empty movements always match.
 */
export function resolveTripCostPerKm(
  trip: Partial<Trip> | undefined,
  fallback?: TripCostFallbackContext
): number {
  const mode = resolveTripAccountingMode(trip);

  if (mode === 'per_km') {
    if (trip && isNonNegativeFiniteNumber(trip.operatingCostSnapshot)) {
      return trip.operatingCostSnapshot;
    }
    const fallbackPerKm = fallback?.settings?.operatingCostPerKm;
    return isNonNegativeFiniteNumber(fallbackPerKm) ? fallbackPerKm : 0;
  }

  // Detailed mode:
  // 1. Explicit detailed cost snapshot preserves manual Calculator overrides and saved actualFuelCostPerKm.
  if (trip && isNonNegativeFiniteNumber(trip.detailedFuelCostSnapshot)) {
    return trip.detailedFuelCostSnapshot;
  }

  // 2. Historical detailed-mode trip with valid fuel consumption & price snapshots.
  if (
    trip &&
    isNonNegativeFiniteNumber(trip.fuelConsumptionSnapshot) &&
    isNonNegativeFiniteNumber(trip.fuelPriceSnapshot)
  ) {
    return getDetailedFuelCostPerKm(trip.fuelConsumptionSnapshot, trip.fuelPriceSnapshot);
  }

  // 3. Corrupted/legacy detailed trip missing valid snapshots: fall back safely to active fuel analytics or settings.
  if (isNonNegativeFiniteNumber(fallback?.actualFuelCostPerKm)) {
    return round2(fallback.actualFuelCostPerKm);
  }
  if (fallback?.settings) {
    return getDetailedFuelCostPerKm(
      fallback.settings.fuelConsumption,
      fallback.settings.fuelPrice
    );
  }
  return 0;
}

export interface BuildTripSnapshotParams {
  settings: Pick<
    AppSettings,
    'accountingMode' | 'commissionRate' | 'operatingCostPerKm' | 'fuelConsumption' | 'fuelPrice'
  >;
  fuelAnalytics: Pick<
    FuelAnalytics,
    'actualFuelCostPerKm' | 'latestPricePerLiter' | 'averageConsumptionPer100Km'
  >;
  initialCommissionRate?: number;
  initialOperatingCostPerKm?: number;
}

/**
 * Builds immutable cost snapshots for a new Trip from Calculator inputs or active settings.
 */
export function buildTripSnapshotFields({
  settings,
  fuelAnalytics,
  initialCommissionRate,
  initialOperatingCostPerKm,
}: BuildTripSnapshotParams): Pick<
  Trip,
  | 'commissionRateSnapshot'
  | 'operatingCostSnapshot'
  | 'detailedFuelCostSnapshot'
  | 'accountingModeSnapshot'
  | 'fuelPriceSnapshot'
  | 'fuelConsumptionSnapshot'
> {
  const defaultCostPerKm = getEffectiveCalculatorCostPerKm(
    settings,
    fuelAnalytics.actualFuelCostPerKm
  );
  const commissionRateSnapshot = isNonNegativeFiniteNumber(initialCommissionRate)
    ? initialCommissionRate
    : Math.max(0, Number(settings.commissionRate) || 0);
  const effectiveCostPerKm = isNonNegativeFiniteNumber(initialOperatingCostPerKm)
    ? initialOperatingCostPerKm
    : defaultCostPerKm;

  const rawFuelPrice = fuelAnalytics.latestPricePerLiter ?? settings.fuelPrice;
  const rawFuelConsumption =
    fuelAnalytics.averageConsumptionPer100Km ?? settings.fuelConsumption;

  return {
    commissionRateSnapshot,
    operatingCostSnapshot: effectiveCostPerKm,
    detailedFuelCostSnapshot:
      settings.accountingMode === 'detailed' ? effectiveCostPerKm : undefined,
    accountingModeSnapshot: settings.accountingMode,
    fuelPriceSnapshot: isNonNegativeFiniteNumber(rawFuelPrice) ? rawFuelPrice : 0,
    fuelConsumptionSnapshot: isNonNegativeFiniteNumber(rawFuelConsumption)
      ? rawFuelConsumption
      : 0,
  };
}

export interface OfferRateSyncParams {
  currentInput: string;
  isManuallyEdited: boolean;
  isHydrated: boolean;
  hasCompletedInitialHydration: boolean;
  prevSettingValue: number;
  nextSettingValue: number;
}

export interface OfferRateSyncResult {
  nextValue: string;
  nextIsManuallyEdited: boolean;
  nextHasCompletedInitialHydration: boolean;
  nextPrevSettingValue: number;
}

/**
 * Synchronizes an offer-rate input (commission % or per-km cost) with underlying defaults.
 * Prevents temporary DEFAULT_SETTINGS from overwriting early user edits before DB hydration completes,
 * and preserves post-hydration manual edits unless the field's underlying default explicitly changes.
 */
export function reconcileOfferRateInput({
  currentInput,
  isManuallyEdited,
  isHydrated,
  hasCompletedInitialHydration,
  prevSettingValue,
  nextSettingValue,
}: OfferRateSyncParams): OfferRateSyncResult {
  if (!hasCompletedInitialHydration) {
    if (!isHydrated) {
      if (isManuallyEdited || Object.is(prevSettingValue, nextSettingValue)) {
        return {
          nextValue: currentInput,
          nextIsManuallyEdited: isManuallyEdited,
          nextHasCompletedInitialHydration: false,
          nextPrevSettingValue: nextSettingValue,
        };
      }
      return {
        nextValue: String(nextSettingValue),
        nextIsManuallyEdited: false,
        nextHasCompletedInitialHydration: false,
        nextPrevSettingValue: nextSettingValue,
      };
    }

    return {
      nextValue: isManuallyEdited ? currentInput : String(nextSettingValue),
      nextIsManuallyEdited: isManuallyEdited,
      nextHasCompletedInitialHydration: true,
      nextPrevSettingValue: nextSettingValue,
    };
  }

  if (Object.is(prevSettingValue, nextSettingValue)) {
    return {
      nextValue: currentInput,
      nextIsManuallyEdited: isManuallyEdited,
      nextHasCompletedInitialHydration: true,
      nextPrevSettingValue: prevSettingValue,
    };
  }

  return {
    nextValue: String(nextSettingValue),
    nextIsManuallyEdited: false,
    nextHasCompletedInitialHydration: true,
    nextPrevSettingValue: nextSettingValue,
  };
}

/**
 * Calculates complete trip profitability including all linked empty movements.
 * Always enforces the trip's authoritative historical accounting mode and snapshots.
 */
export function calculateTripBreakdown(
  trip: Trip,
  linkedMovements: EmptyMovement[],
  fallbackOrLegacyArg?: TripCostFallbackContext | AccountingMode,
  fallbackArg?: TripCostFallbackContext
): TripFinancialBreakdown {
  const mode = resolveTripAccountingMode(trip);
  const fallback =
    typeof fallbackOrLegacyArg === 'object' && fallbackOrLegacyArg !== null
      ? fallbackOrLegacyArg
      : fallbackArg;
  const grossFare = Math.max(0, Number(trip.fare) || 0);
  const paidDistance = Math.max(0, Number(trip.paidDistance) || 0);
  const commissionRate = Math.max(0, Number(trip.commissionRateSnapshot) || 0);

  const costPerKmUsed = resolveTripCostPerKm(trip, fallback);

  // Deduplicate by movement ID just in case
  const seen = new Set<string>();
  const uniqueMovements = linkedMovements.filter((m) => {
    if (m.tripId !== trip.id || seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });

  const emptyDistance = round2(
    uniqueMovements.reduce((sum, m) => sum + Math.max(0, Number(m.distance) || 0), 0)
  );
  const totalDistance = round2(paidDistance + emptyDistance);
  const commission = round2((grossFare * commissionRate) / 100);
  const netRevenue = round2(grossFare - commission);

  const paidOperatingCost = round2(paidDistance * costPerKmUsed);
  const emptyOperatingCost = round2(emptyDistance * costPerKmUsed);
  const totalOperatingCost = round2(paidOperatingCost + emptyOperatingCost);

  const initialProfit = round2(grossFare - commission - paidOperatingCost);
  const finalProfit = round2(initialProfit - emptyOperatingCost);
  const profitPerKm = totalDistance > 0 ? round2(finalProfit / totalDistance) : 0;
  const profitMargin = grossFare > 0 ? round2((finalProfit / grossFare) * 100) : 0;

  return {
    trip,
    emptyMovements: uniqueMovements,
    grossFare,
    commission,
    netRevenue,
    paidDistance,
    emptyDistance,
    totalDistance,
    paidOperatingCost,
    emptyOperatingCost,
    totalOperatingCost,
    initialProfit,
    finalProfit,
    profitPerKm,
    profitMargin,
    costPerKmUsed,
    accountingMode: mode,
  };
}

/**
 * Full-to-full fuel consumption analytics.
 * Partial fills between two full tanks are accumulated into the next full tank interval.
 * Partial fills without an enclosing pair of full tanks never produce misleading consumption numbers.
 */
export function calculateFuelAnalytics(
  records: FuelRecord[],
  referenceDate: Date = new Date()
): FuelAnalytics {
  if (records.length === 0) {
    return {
      averageConsumptionPer100Km: null,
      actualFuelCostPerKm: null,
      totalLiters: 0,
      totalSpending: 0,
      monthlySpending: 0,
      latestOdometer: null,
      latestPricePerLiter: null,
      fullToFullPoints: [],
    };
  }

  const sortedByOdometer = [...records].sort((a, b) => {
    if (a.odometer !== b.odometer) return a.odometer - b.odometer;
    return new Date(a.date).getTime() - new Date(b.date).getTime();
  });

  const sortedByDateDesc = [...records].sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
  );

  const refYear = referenceDate.getFullYear();
  const refMonth = referenceDate.getMonth();

  let totalLiters = 0;
  let totalSpending = 0;
  let monthlySpending = 0;

  for (const r of records) {
    const liters = Math.max(0, Number(r.liters) || 0);
    const cost = Math.max(0, Number(r.totalCost) || round2(liters * (Number(r.pricePerLiter) || 0)));
    totalLiters += liters;
    totalSpending += cost;
    const d = new Date(r.date);
    if (d.getFullYear() === refYear && d.getMonth() === refMonth) {
      monthlySpending += cost;
    }
  }

  const fullToFullPoints: FuelConsumptionPoint[] = [];
  let prevFull: FuelRecord | null = null;
  let partialLitersAcc = 0;
  let partialCostAcc = 0;

  for (const record of sortedByOdometer) {
    const recordCost =
      Number(record.totalCost) || round2((Number(record.liters) || 0) * (Number(record.pricePerLiter) || 0));

    if (!record.fullTank) {
      if (prevFull) {
        partialLitersAcc += Math.max(0, Number(record.liters) || 0);
        partialCostAcc += Math.max(0, recordCost);
      }
      continue;
    }

    if (prevFull) {
      const distanceTraveled = round2(record.odometer - prevFull.odometer);
      const litersUsed = round2(partialLitersAcc + Math.max(0, Number(record.liters) || 0));
      const costUsed = round2(partialCostAcc + Math.max(0, recordCost));

      if (distanceTraveled > 0 && litersUsed > 0) {
        fullToFullPoints.push({
          id: record.id,
          date: record.date,
          odometer: record.odometer,
          distanceTraveled,
          litersUsed,
          consumptionPer100Km: round2((litersUsed / distanceTraveled) * 100),
          costPerKm: round2(costUsed / distanceTraveled),
          pricePerLiter: record.pricePerLiter,
        });
      }
    }

    prevFull = record;
    partialLitersAcc = 0;
    partialCostAcc = 0;
  }

  let averageConsumptionPer100Km: number | null = null;
  let actualFuelCostPerKm: number | null = null;

  if (fullToFullPoints.length > 0) {
    const totalFullDist = fullToFullPoints.reduce((s, p) => s + p.distanceTraveled, 0);
    const totalFullLiters = fullToFullPoints.reduce((s, p) => s + p.litersUsed, 0);
    const totalFullCost = fullToFullPoints.reduce(
      (s, p) => s + p.costPerKm * p.distanceTraveled,
      0
    );

    if (totalFullDist > 0) {
      averageConsumptionPer100Km = round2((totalFullLiters / totalFullDist) * 100);
      actualFuelCostPerKm = round2(totalFullCost / totalFullDist);
    }
  }

  return {
    averageConsumptionPer100Km,
    actualFuelCostPerKm,
    totalLiters: round2(totalLiters),
    totalSpending: round2(totalSpending),
    monthlySpending: round2(monthlySpending),
    latestOdometer: sortedByOdometer[sortedByOdometer.length - 1]?.odometer ?? null,
    latestPricePerLiter: sortedByDateDesc[0]?.pricePerLiter ?? null,
    fullToFullPoints,
  };
}

/**
 * Computes comprehensive Vehicle Expenses analytics (non-fuel categories A–F)
 * alongside separate fuel spend integration without double counting.
 */
export function calculateVehicleExpenseAnalytics(params: {
  expenses: MaintenanceRecord[];
  fuelRecords: FuelRecord[];
  trips: Trip[];
  emptyMovements: EmptyMovement[];
  customCategories?: CustomExpenseCategory[];
  referenceDate?: Date;
}): VehicleExpenseAnalytics {
  const {
    expenses,
    fuelRecords,
    trips,
    emptyMovements,
    customCategories = [],
    referenceDate = new Date(),
  } = params;

  const refParts = getCairoDateParts(referenceDate);
  const currentYear = refParts.year;
  const currentMonth = refParts.month;

  let totalExpenses = 0;
  let monthlyExpenses = 0;
  let yearlyExpenses = 0;

  const groupTotals = new Map<ExpenseGroupId, { amount: number; count: number }>(
    EXPENSE_GROUPS.map((g) => [g.id, { amount: 0, count: 0 }])
  );

  for (const exp of expenses) {
    const amount = Math.max(0, Number(exp.amount) || 0);
    totalExpenses += amount;

    const parts = getCairoDateParts(exp.date);
    if (parts.year === currentYear) {
      yearlyExpenses += amount;
      if (parts.month === currentMonth) {
        monthlyExpenses += amount;
      }
    }

    const { groupId } = resolveExpenseClassification(exp, customCategories);
    const entry = groupTotals.get(groupId)!;
    entry.amount = round2(entry.amount + amount);
    entry.count += 1;
  }

  let totalFuelExpenses = 0;
  let monthlyFuelExpenses = 0;
  let yearlyFuelExpenses = 0;

  for (const fuel of fuelRecords) {
    const liters = Math.max(0, Number(fuel.liters) || 0);
    const cost = Math.max(
      0,
      Number(fuel.totalCost) || round2(liters * (Number(fuel.pricePerLiter) || 0))
    );
    totalFuelExpenses += cost;

    const parts = getCairoDateParts(fuel.date);
    if (parts.year === currentYear) {
      yearlyFuelExpenses += cost;
      if (parts.month === currentMonth) {
        monthlyFuelExpenses += cost;
      }
    }
  }

  totalExpenses = round2(totalExpenses);
  monthlyExpenses = round2(monthlyExpenses);
  yearlyExpenses = round2(yearlyExpenses);
  totalFuelExpenses = round2(totalFuelExpenses);
  monthlyFuelExpenses = round2(monthlyFuelExpenses);
  yearlyFuelExpenses = round2(yearlyFuelExpenses);

  const paidKm = trips.reduce((s, t) => s + Math.max(0, Number(t.paidDistance) || 0), 0);
  const emptyKm = emptyMovements.reduce((s, m) => s + Math.max(0, Number(m.distance) || 0), 0);
  const totalTrackedKm = round2(paidKm + emptyKm);
  const expenseCostPerKm = totalTrackedKm > 0 ? round2(totalExpenses / totalTrackedKm) : 0;
  const fuelCostPerKmTracked = totalTrackedKm > 0 ? round2(totalFuelExpenses / totalTrackedKm) : 0;

  const byGroup: ExpenseGroupSummary[] = EXPENSE_GROUPS.map((g) => {
    const data = groupTotals.get(g.id)!;
    const percentage = totalExpenses > 0 ? round2((data.amount / totalExpenses) * 100) : 0;
    return {
      groupId: g.id,
      label: EXPENSE_GROUP_LABELS[g.id],
      amount: data.amount,
      count: data.count,
      percentage,
    };
  });

  const monthlyTrends: MonthlyExpenseTrendPoint[] = [];
  for (let i = 5; i >= 0; i--) {
    const mStart = startOfCairoMonth(referenceDate, -i);
    const mEnd = endOfCairoMonth(referenceDate, -i);
    const mParts = getCairoDateParts(mStart);
    const monthKey = `${String(mParts.year).padStart(4, '0')}-${String(mParts.month).padStart(2, '0')}`;

    const vehicleExpenses = round2(
      expenses
        .filter((e) => isDateInRange(e.date, mStart, mEnd))
        .reduce((s, e) => s + Math.max(0, Number(e.amount) || 0), 0)
    );
    const fuelExpenses = round2(
      fuelRecords
        .filter((f) => isDateInRange(f.date, mStart, mEnd))
        .reduce((s, f) => {
          const liters = Math.max(0, Number(f.liters) || 0);
          return s + Math.max(0, Number(f.totalCost) || round2(liters * (Number(f.pricePerLiter) || 0)));
        }, 0)
    );

    monthlyTrends.push({
      monthKey,
      label: formatShortMonthEgypt(mStart.toISOString()),
      vehicleExpenses,
      fuelExpenses,
      combinedExpenses: round2(vehicleExpenses + fuelExpenses),
    });
  }

  return {
    totalExpenses,
    monthlyExpenses,
    yearlyExpenses,
    totalFuelExpenses,
    monthlyFuelExpenses,
    yearlyFuelExpenses,
    totalTrackedKm,
    expenseCostPerKm,
    fuelCostPerKmTracked,
    byGroup,
    monthlyTrends,
  };
}

export function calculateMaintenanceReminders(
  records: MaintenanceRecord[],
  currentOdometer: number | null,
  referenceDate: Date = new Date()
): MaintenanceReminder[] {
  const reminders: MaintenanceReminder[] = [];
  const msPerDay = 1000 * 60 * 60 * 24;

  for (const record of records) {
    if (record.completed) continue;
    if (!record.nextServiceDate && !record.nextServiceOdometer) continue;

    let daysRemaining: number | null = null;
    if (record.nextServiceDate) {
      const target = new Date(record.nextServiceDate);
      daysRemaining = Math.ceil((target.getTime() - referenceDate.getTime()) / msPerDay);
    }

    let kmRemaining: number | null = null;
    if (record.nextServiceOdometer && currentOdometer !== null) {
      kmRemaining = round2(record.nextServiceOdometer - currentOdometer);
    }

    const isOverdue =
      (daysRemaining !== null && daysRemaining < 0) ||
      (kmRemaining !== null && kmRemaining <= 0);
    const isUpcoming =
      !isOverdue &&
      ((daysRemaining !== null && daysRemaining <= 14) ||
        (kmRemaining !== null && kmRemaining <= 1000));

    reminders.push({
      record,
      status: isOverdue ? 'overdue' : isUpcoming ? 'upcoming' : 'ok',
      daysRemaining,
      kmRemaining,
    });
  }

  const order = { overdue: 0, upcoming: 1, ok: 2 };
  return reminders.sort((a, b) => order[a.status] - order[b.status]);
}

export function isDateInRange(isoDate: string, start: Date, end: Date): boolean {
  const t = new Date(isoDate).getTime();
  return t >= start.getTime() && t <= end.getTime();
}

/**
 * Period summary respecting both Accounting Modes:
 * - Mode A (per_km): Operating expenses come purely from per-km trip & empty-movement snapshots.
 *   Fuel & maintenance spending are reported for visibility, NEVER double-deducted.
 * - Mode B (detailed): Fuel expense is allocated via actual consumption * fuel price per KM,
 *   and non-fuel expenses come from actual maintenance records in the period. Never double-deducted.
 * - Empty movements are allocated according to their own dates in reports, without double-counting.
 */
export function calculatePeriodSummary(params: {
  trips: Trip[];
  emptyMovements: EmptyMovement[];
  fuelRecords: FuelRecord[];
  maintenanceRecords: MaintenanceRecord[];
  settings: AppSettings;
  startDate: Date;
  endDate: Date;
  actualFuelCostPerKm?: number | null;
}): PeriodSummary {
  const {
    trips,
    emptyMovements,
    fuelRecords,
    maintenanceRecords,
    settings,
    startDate,
    endDate,
    actualFuelCostPerKm,
  } = params;

  const tripsById = new Map<string, Trip>(trips.map((t) => [t.id, t]));

  const periodTrips = trips.filter((t) => isDateInRange(t.date, startDate, endDate));

  // Deduplicate empty movements by ID and filter by movement's actual date
  const seenMovements = new Set<string>();
  const periodMovements = emptyMovements.filter((m) => {
    if (seenMovements.has(m.id)) return false;
    seenMovements.add(m.id);
    return isDateInRange(m.date, startDate, endDate);
  });

  const periodFuel = fuelRecords.filter((f) => isDateInRange(f.date, startDate, endDate));
  const periodMaintenance = maintenanceRecords.filter((m) =>
    isDateInRange(m.date, startDate, endDate)
  );

  const fuelSpending = round2(periodFuel.reduce((sum, f) => sum + (Number(f.totalCost) || 0), 0));
  const maintenanceSpending = round2(
    periodMaintenance.reduce((sum, m) => sum + (Number(m.amount) || 0), 0)
  );

  let totalRevenue = 0;
  let totalCommission = 0;
  let paidDistance = 0;
  let paidOperatingExpenses = 0;
  let hasDetailedTrips = false;

  const fallbackContext: TripCostFallbackContext = {
    actualFuelCostPerKm,
    settings,
  };

  for (const trip of periodTrips) {
    const fare = Math.max(0, Number(trip.fare) || 0);
    const dist = Math.max(0, Number(trip.paidDistance) || 0);
    const comm = round2((fare * (Number(trip.commissionRateSnapshot) || 0)) / 100);
    if (resolveTripAccountingMode(trip) === 'detailed') {
      hasDetailedTrips = true;
    }
    const rate = resolveTripCostPerKm(trip, fallbackContext);

    totalRevenue += fare;
    totalCommission += comm;
    paidDistance += dist;
    paidOperatingExpenses += round2(dist * rate);
  }

  let emptyDistance = 0;
  let emptyOperatingExpenses = 0;

  for (const mov of periodMovements) {
    const dist = Math.max(0, Number(mov.distance) || 0);
    emptyDistance += dist;
    const parentTrip = tripsById.get(mov.tripId);
    if (resolveTripAccountingMode(parentTrip) === 'detailed') {
      hasDetailedTrips = true;
    }
    const rate = resolveTripCostPerKm(parentTrip, fallbackContext);
    emptyOperatingExpenses += round2(dist * rate);
  }

  totalRevenue = round2(totalRevenue);
  totalCommission = round2(totalCommission);
  paidDistance = round2(paidDistance);
  emptyDistance = round2(emptyDistance);
  const totalDistance = round2(paidDistance + emptyDistance);

  const mode: AccountingMode =
    periodTrips.length > 0 || periodMovements.length > 0
      ? hasDetailedTrips
        ? 'detailed'
        : 'per_km'
      : settings.accountingMode;

  // Deduct non-fuel vehicle expenses according to each record's immutable mode snapshot
  // (or period mode for legacy records lacking accountingModeSnapshot).
  // Mode A ('per_km') expenses are for tracking only and NEVER deducted again.
  let deductibleMaintenanceExpenses = 0;
  for (const m of periodMaintenance) {
    const amt = Math.max(0, Number(m.amount) || 0);
    if (m.accountingModeSnapshot === 'per_km') {
      continue;
    }
    if (m.accountingModeSnapshot === 'detailed') {
      deductibleMaintenanceExpenses += amt;
      continue;
    }
    if (mode === 'detailed') {
      deductibleMaintenanceExpenses += amt;
    }
  }
  deductibleMaintenanceExpenses = round2(deductibleMaintenanceExpenses);

  const totalOperatingExpenses = round2(
    paidOperatingExpenses + emptyOperatingExpenses + deductibleMaintenanceExpenses
  );

  const netProfit = round2(totalRevenue - totalCommission - totalOperatingExpenses);
  const tripCount = periodTrips.length;
  const averageTripFare = tripCount > 0 ? round2(totalRevenue / tripCount) : 0;
  const averageProfitPerTrip = tripCount > 0 ? round2(netProfit / tripCount) : 0;
  const averageProfitPerKm = totalDistance > 0 ? round2(netProfit / totalDistance) : 0;

  return {
    totalRevenue,
    totalCommission,
    totalOperatingExpenses,
    netProfit,
    paidDistance,
    emptyDistance,
    totalDistance,
    tripCount,
    emptyMovementCount: periodMovements.length,
    averageTripFare,
    averageProfitPerTrip,
    averageProfitPerKm,
    fuelSpending,
    maintenanceSpending,
    accountingMode: mode,
  };
}

export function startOfDay(date: Date): Date {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function endOfDay(date: Date): Date {
  const d = new Date(date);
  d.setHours(23, 59, 59, 999);
  return d;
}

/**
 * In Egypt, the work week commonly starts on Saturday.
 */
export function startOfWeekEgypt(date: Date): Date {
  const d = startOfDay(date);
  const day = d.getDay(); // 0=Sun .. 6=Sat
  const diff = (day + 1) % 7; // Sat->0, Sun->1, ..., Fri->6
  d.setDate(d.getDate() - diff);
  return d;
}

export function endOfWeekEgypt(date: Date): Date {
  const start = startOfWeekEgypt(date);
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  return endOfDay(end);
}

export function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1, 0, 0, 0, 0);
}

export function endOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0, 23, 59, 59, 999);
}
