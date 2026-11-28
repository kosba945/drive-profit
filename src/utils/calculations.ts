import type {
  AccountingMode,
  AppSettings,
  CalculatorInput,
  CalculatorResult,
  EmptyMovement,
  FuelAnalytics,
  FuelConsumptionPoint,
  FuelRecord,
  MaintenanceRecord,
  MaintenanceReminder,
  PeriodSummary,
  Trip,
  TripFinancialBreakdown,
  TripRecommendation,
} from '../types/models';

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
 * Calculates complete trip profitability including all linked empty movements.
 * Preserves historical snapshots saved on the trip record.
 */
export function calculateTripBreakdown(
  trip: Trip,
  linkedMovements: EmptyMovement[],
  overrideMode?: AccountingMode
): TripFinancialBreakdown {
  const mode = overrideMode ?? trip.accountingModeSnapshot ?? 'per_km';
  const grossFare = Math.max(0, Number(trip.fare) || 0);
  const paidDistance = Math.max(0, Number(trip.paidDistance) || 0);
  const commissionRate = Math.max(0, Number(trip.commissionRateSnapshot) || 0);

  const costPerKmUsed =
    mode === 'per_km'
      ? Math.max(0, Number(trip.operatingCostSnapshot) || 0)
      : getDetailedFuelCostPerKm(trip.fuelConsumptionSnapshot, trip.fuelPriceSnapshot);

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

  const mode = settings.accountingMode;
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

  const detailedFallbackFuelPerKm =
    actualFuelCostPerKm ?? getDetailedFuelCostPerKm(settings.fuelConsumption, settings.fuelPrice);

  for (const trip of periodTrips) {
    const fare = Math.max(0, Number(trip.fare) || 0);
    const dist = Math.max(0, Number(trip.paidDistance) || 0);
    const comm = round2((fare * (Number(trip.commissionRateSnapshot) || 0)) / 100);

    totalRevenue += fare;
    totalCommission += comm;
    paidDistance += dist;

    if (mode === 'per_km') {
      paidOperatingExpenses += round2(dist * (Number(trip.operatingCostSnapshot) || settings.operatingCostPerKm));
    } else {
      const tripFuelPerKm =
        actualFuelCostPerKm ??
        getDetailedFuelCostPerKm(
          trip.fuelConsumptionSnapshot ?? settings.fuelConsumption,
          trip.fuelPriceSnapshot ?? settings.fuelPrice
        );
      paidOperatingExpenses += round2(dist * tripFuelPerKm);
    }
  }

  let emptyDistance = 0;
  let emptyOperatingExpenses = 0;

  for (const mov of periodMovements) {
    const dist = Math.max(0, Number(mov.distance) || 0);
    emptyDistance += dist;
    const parentTrip = tripsById.get(mov.tripId);

    if (mode === 'per_km') {
      const rate = parentTrip?.operatingCostSnapshot ?? settings.operatingCostPerKm;
      emptyOperatingExpenses += round2(dist * rate);
    } else {
      const rate =
        actualFuelCostPerKm ??
        (parentTrip
          ? getDetailedFuelCostPerKm(
              parentTrip.fuelConsumptionSnapshot ?? settings.fuelConsumption,
              parentTrip.fuelPriceSnapshot ?? settings.fuelPrice
            )
          : detailedFallbackFuelPerKm);
      emptyOperatingExpenses += round2(dist * rate);
    }
  }

  totalRevenue = round2(totalRevenue);
  totalCommission = round2(totalCommission);
  paidDistance = round2(paidDistance);
  emptyDistance = round2(emptyDistance);
  const totalDistance = round2(paidDistance + emptyDistance);

  const totalOperatingExpenses =
    mode === 'per_km'
      ? round2(paidOperatingExpenses + emptyOperatingExpenses)
      : round2(paidOperatingExpenses + emptyOperatingExpenses + maintenanceSpending);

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
