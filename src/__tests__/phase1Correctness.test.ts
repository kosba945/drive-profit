import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, DEFAULT_VEHICLE_ID } from '../db/database';
import type { AppSettings, Trip } from '../types/models';
import {
  buildTripSnapshotFields,
  calculateFuelAnalytics,
  calculatePeriodSummary,
  calculateTripBreakdown,
  calculateTripOffer,
  getDetailedFuelCostPerKm,
  getEffectiveCalculatorCostPerKm,
  parseCalculatorNumericInput,
  reconcileOfferRateInput,
  resolveTripAccountingMode,
  resolveTripCostPerKm,
} from '../utils/calculations';
import { subscribeMidnightRollover } from '../hooks/useMidnightRollover';
import type { EmptyMovement, FuelRecord, MaintenanceRecord } from '../types/models';
import {
  cairoDateTimeToDate,
  endOfCairoDay,
  endOfCairoWeek,
  formatCairoDateKey,
  getMsUntilNextCairoMidnight,
  hasCairoDateChanged,
  startOfCairoDay,
  startOfCairoWeek,
} from '../utils/cairoDate';
import { formatDateEgypt, formatShortDayEgypt } from '../utils/formatters';
import {
  buildDailyReportRows,
  buildMonthlyWeeklyBreakdown,
  buildReportCsvExport,
  getReportPeriodRange,
} from '../utils/reports';

function makeTrip(overrides: Partial<Trip> = {}): Trip {
  const iso = '2026-11-28T10:00:00.000Z';
  return {
    id: 'trip_p1_1',
    vehicleId: DEFAULT_VEHICLE_ID,
    date: iso,
    platform: 'inDrive',
    pickup: 'المعادي',
    destination: 'مدينة نصر',
    fare: 350,
    paidDistance: 35,
    commissionRateSnapshot: 10,
    operatingCostSnapshot: 6,
    accountingModeSnapshot: 'per_km',
    fuelPriceSnapshot: 17,
    fuelConsumptionSnapshot: 11.5,
    createdAt: iso,
    updatedAt: iso,
    ...overrides,
  };
}

describe('Phase 1 Correctness Fixes — Regression Suite', () => {
  describe('Fix 1: Cairo local date handling in ReportsPage and CSV export', () => {
    it('formats Cairo midnight instants to the Cairo calendar day instead of previous UTC day', () => {
      // 2026-11-27T22:00:00.000Z is Saturday 2026-11-28 00:00:00 in Africa/Cairo (UTC+2)
      const cairoMidnight = cairoDateTimeToDate(2026, 11, 28, 0, 0, 0, 0);
      expect(cairoMidnight.toISOString()).toBe('2026-11-27T22:00:00.000Z');
      expect(formatCairoDateKey(cairoMidnight)).toBe('2026-11-28');
    });

    it('builds weekly daily rows and CSV export with Cairo YYYY-MM-DD dates and filename stamp', () => {
      // Trip shortly after Cairo midnight on Saturday 2026-11-28 (still 2026-11-27 in UTC!)
      const lateNightCairoTrip = makeTrip({
        id: 'trip_cairo_0030',
        date: '2026-11-27T22:30:00.000Z', // 2026-11-28 00:30 Africa/Cairo
        fare: 200,
        paidDistance: 20,
      });

      const referenceDate = new Date('2026-11-30T12:00:00.000Z');
      const { periodStart, periodEnd } = getReportPeriodRange({
        mode: 'weekly',
        weekOffset: 0,
        monthOffset: 0,
        referenceDate,
      });

      expect(formatCairoDateKey(periodStart)).toBe('2026-11-28');
      expect(formatCairoDateKey(periodEnd)).toBe('2026-12-04');

      const dailyBreakdown = buildDailyReportRows({
        mode: 'weekly',
        periodStart,
        periodEnd,
        trips: [lateNightCairoTrip],
        emptyMovements: [],
        fuelRecords: [],
        maintenanceRecords: [],
        settings: DEFAULT_SETTINGS,
        actualFuelCostPerKm: null,
      });

      expect(dailyBreakdown.map((d) => d.date)).toEqual([
        '2026-11-28',
        '2026-11-29',
        '2026-11-30',
        '2026-12-01',
        '2026-12-02',
        '2026-12-03',
        '2026-12-04',
      ]);
      expect(dailyBreakdown[0].trips).toBe(1);
      expect(dailyBreakdown[0].revenue).toBe(200);

      const summary = calculatePeriodSummary({
        trips: [lateNightCairoTrip],
        emptyMovements: [],
        fuelRecords: [],
        maintenanceRecords: [],
        settings: DEFAULT_SETTINGS,
        startDate: periodStart,
        endDate: periodEnd,
      });

      const csv = buildReportCsvExport({
        mode: 'weekly',
        periodStart,
        summary,
        dailyBreakdown,
      });

      expect(csv.filename).toBe('drive-profit-weekly-2026-11-28.csv');
      expect(csv.rows[0][0]).toBe('2026-11-28');
      expect(csv.rows[0][1]).toBe(1);
    });

    it('uses Cairo month start date in monthly CSV export filename', () => {
      const referenceDate = new Date('2026-11-30T22:15:00.000Z'); // 2026-12-01 00:15 Cairo
      const { periodStart, periodEnd } = getReportPeriodRange({
        mode: 'monthly',
        weekOffset: 0,
        monthOffset: 0,
        referenceDate,
      });

      expect(formatCairoDateKey(periodStart)).toBe('2026-12-01');
      expect(formatCairoDateKey(periodEnd)).toBe('2026-12-31');

      const dailyBreakdown = buildDailyReportRows({
        mode: 'monthly',
        periodStart,
        periodEnd,
        trips: [],
        emptyMovements: [],
        fuelRecords: [],
        maintenanceRecords: [],
        settings: DEFAULT_SETTINGS,
        actualFuelCostPerKm: null,
      });

      expect(dailyBreakdown).toHaveLength(31);
      expect(dailyBreakdown[0].date).toBe('2026-12-01');
      expect(dailyBreakdown[30].date).toBe('2026-12-31');

      const summary = calculatePeriodSummary({
        trips: [],
        emptyMovements: [],
        fuelRecords: [],
        maintenanceRecords: [],
        settings: DEFAULT_SETTINGS,
        startDate: periodStart,
        endDate: periodEnd,
      });

      const csv = buildReportCsvExport({
        mode: 'monthly',
        periodStart,
        summary,
        dailyBreakdown,
      });

      const weeklyBreakdown = buildMonthlyWeeklyBreakdown({
        periodStart,
        periodEnd,
        trips: [],
        emptyMovements: [],
        fuelRecords: [],
        maintenanceRecords: [],
        settings: DEFAULT_SETTINGS,
        actualFuelCostPerKm: null,
      });
      expect(weeklyBreakdown).toHaveLength(5);

      expect(csv.filename).toBe('drive-profit-monthly-2026-12-01.csv');
    });

    it('formats Cairo midnight ISO instants to Cairo calendar day in Egyptian display formatters', () => {
      // 2026-11-27T22:00:00.000Z is 2026-11-28 00:00 Cairo (not 27 Nov)
      const iso = '2026-11-27T22:00:00.000Z';
      expect(formatCairoDateKey(iso)).toBe('2026-11-28');
      expect(formatDateEgypt(iso)).toMatch(/28|٢٨/);
      expect(formatShortDayEgypt(iso)).toMatch(/28|٢٨/);
    });
  });

  describe('Fix 2: CalculatorPage detailed accounting mode without fuel double deduction', () => {
    it('preserves operatingCostPerKm in per_km mode', () => {
      const settings: AppSettings = {
        ...DEFAULT_SETTINGS,
        accountingMode: 'per_km',
        operatingCostPerKm: 6,
        fuelConsumption: 10,
        fuelPrice: 17,
      };

      // Even when actualFuelCostPerKm is present, per_km keeps operatingCostPerKm
      expect(getEffectiveCalculatorCostPerKm(settings, 1.7)).toBe(6);
    });

    it('uses settings fuel consumption and price in detailed mode when no full-to-full analytics exist', () => {
      const settings: AppSettings = {
        ...DEFAULT_SETTINGS,
        accountingMode: 'detailed',
        operatingCostPerKm: 6,
        fuelConsumption: 11.5,
        fuelPrice: 17,
      };

      const expectedFuelCostPerKm = getDetailedFuelCostPerKm(11.5, 17); // 1.96
      expect(expectedFuelCostPerKm).toBe(1.96);
      expect(getEffectiveCalculatorCostPerKm(settings, null)).toBe(1.96);

      // Single deduction in calculateTripOffer: 350 - 35 (10% comm) - 35 * 1.96 (68.6) = 246.4
      const offer = calculateTripOffer({
        fare: 350,
        paidDistance: 35,
        emptyReturnDistance: 0,
        additionalEmptyDistance: 0,
        commissionRate: settings.commissionRate,
        operatingCostPerKm: getEffectiveCalculatorCostPerKm(settings, null),
      });
      expect(offer.estimatedOperatingCost).toBe(68.6);
      expect(offer.expectedNetProfit).toBe(246.4);
    });

    it('uses actualFuelCostPerKm in detailed mode without double-deducting settings fuel rate', () => {
      const settings: AppSettings = {
        ...DEFAULT_SETTINGS,
        accountingMode: 'detailed',
        operatingCostPerKm: 6,
        fuelConsumption: 12,
        fuelPrice: 20,
      };

      const costPerKm = getEffectiveCalculatorCostPerKm(settings, 1.75);
      expect(costPerKm).toBe(1.75);

      const offer = calculateTripOffer({
        fare: 350,
        paidDistance: 40,
        emptyReturnDistance: 0,
        additionalEmptyDistance: 0,
        commissionRate: 10,
        operatingCostPerKm: costPerKm,
      });
      // Cost = 40 * 1.75 = 70; Net = 350 - 35 - 70 = 245 (not 70 + 40 * 2.4)
      expect(offer.estimatedOperatingCost).toBe(70);
      expect(offer.expectedNetProfit).toBe(245);
    });
  });

  describe('Fix 3: Preserve manual offer-rate adjustments and hydration safety', () => {
    it('preserves manual user edits when underlying setting value has not changed', () => {
      const decision = reconcileOfferRateInput({
        currentInput: '14.5',
        isManuallyEdited: true,
        isHydrated: true,
        hasCompletedInitialHydration: true,
        prevSettingValue: 10,
        nextSettingValue: 10,
      });

      expect(decision).toEqual({
        nextValue: '14.5',
        nextIsManuallyEdited: true,
        nextHasCompletedInitialHydration: true,
        nextPrevSettingValue: 10,
      });
    });

    it('updates to new setting post-hydration only when the underlying setting value explicitly changes', () => {
      const decision = reconcileOfferRateInput({
        currentInput: '14.5',
        isManuallyEdited: true,
        isHydrated: true,
        hasCompletedInitialHydration: true,
        prevSettingValue: 10,
        nextSettingValue: 12,
      });

      expect(decision).toEqual({
        nextValue: '12',
        nextIsManuallyEdited: false,
        nextHasCompletedInitialHydration: true,
        nextPrevSettingValue: 12,
      });
    });

    it('does not allow IndexedDB hydration from DEFAULT_SETTINGS to overwrite pre-hydration manual edits', () => {
      // User typed '18' while hydrated=false and DEFAULT_SETTINGS held 10; DB then hydrates 15
      const decision = reconcileOfferRateInput({
        currentInput: '18',
        isManuallyEdited: true,
        isHydrated: true,
        hasCompletedInitialHydration: false,
        prevSettingValue: 10,
        nextSettingValue: 15,
      });

      expect(decision).toEqual({
        nextValue: '18',
        nextIsManuallyEdited: true,
        nextHasCompletedInitialHydration: true,
        nextPrevSettingValue: 15,
      });

      // Subsequent unrelated renders after hydration still keep '18'
      const nextRender = reconcileOfferRateInput({
        currentInput: decision.nextValue,
        isManuallyEdited: decision.nextIsManuallyEdited,
        isHydrated: true,
        hasCompletedInitialHydration: decision.nextHasCompletedInitialHydration,
        prevSettingValue: decision.nextPrevSettingValue,
        nextSettingValue: 15,
      });
      expect(nextRender.nextValue).toBe('18');
    });

    it('adopts hydrated persisted setting on initial hydration when user made no manual edits', () => {
      const decision = reconcileOfferRateInput({
        currentInput: '10',
        isManuallyEdited: false,
        isHydrated: true,
        hasCompletedInitialHydration: false,
        prevSettingValue: 10,
        nextSettingValue: 15,
      });

      expect(decision).toEqual({
        nextValue: '15',
        nextIsManuallyEdited: false,
        nextHasCompletedInitialHydration: true,
        nextPrevSettingValue: 15,
      });
    });

    it('does not reset manual commissionRate when another setting (e.g. operating cost) changes', () => {
      const commissionDecision = reconcileOfferRateInput({
        currentInput: '15',
        isManuallyEdited: true,
        isHydrated: true,
        hasCompletedInitialHydration: true,
        prevSettingValue: 10,
        nextSettingValue: 10,
      });
      const costDecision = reconcileOfferRateInput({
        currentInput: '6',
        isManuallyEdited: false,
        isHydrated: true,
        hasCompletedInitialHydration: true,
        prevSettingValue: 6,
        nextSettingValue: 2.1,
      });

      expect(commissionDecision.nextValue).toBe('15');
      expect(costDecision.nextValue).toBe('2.1');
    });
  });

  describe('Fix 4: DashboardPage midnight rollover & Today/This Week update', () => {
    it('calculates exact delay until next Cairo midnight and detects Cairo day rollover', () => {
      // 2026-12-04 23:59:50 Cairo == 2026-12-04T21:59:50.000Z
      const tenSecondsBeforeMidnight = new Date('2026-12-04T21:59:50.000Z');
      const delayMs = getMsUntilNextCairoMidnight(tenSecondsBeforeMidnight);
      expect(delayMs).toBe(10_050);

      const justAfterMidnight = new Date(tenSecondsBeforeMidnight.getTime() + delayMs);
      expect(formatCairoDateKey(tenSecondsBeforeMidnight)).toBe('2026-12-04');
      expect(formatCairoDateKey(justAfterMidnight)).toBe('2026-12-05');
      expect(hasCairoDateChanged(tenSecondsBeforeMidnight, justAfterMidnight)).toBe(true);
    });

    it('rolls Today and This Week summaries cleanly across Friday midnight to Saturday', () => {
      // Friday 2026-12-04 23:50 Cairo (= 2026-12-04T21:50:00.000Z)
      const fridayTrip = makeTrip({
        id: 'trip_fri',
        date: '2026-12-04T20:00:00.000Z', // 22:00 Cairo Friday
        fare: 300,
        paidDistance: 20,
      });

      const beforeMidnight = new Date('2026-12-04T21:50:00.000Z'); // Fri 23:50 Cairo
      const afterMidnight = new Date('2026-12-04T22:01:00.000Z'); // Sat 00:01 Cairo

      const todayBefore = calculatePeriodSummary({
        trips: [fridayTrip],
        emptyMovements: [],
        fuelRecords: [],
        maintenanceRecords: [],
        settings: DEFAULT_SETTINGS,
        startDate: startOfCairoDay(beforeMidnight),
        endDate: endOfCairoDay(beforeMidnight),
      });
      const weekBefore = calculatePeriodSummary({
        trips: [fridayTrip],
        emptyMovements: [],
        fuelRecords: [],
        maintenanceRecords: [],
        settings: DEFAULT_SETTINGS,
        startDate: startOfCairoWeek(beforeMidnight),
        endDate: endOfCairoWeek(beforeMidnight),
      });

      expect(todayBefore.tripCount).toBe(1);
      expect(todayBefore.totalRevenue).toBe(300);
      expect(weekBefore.tripCount).toBe(1);

      const todayAfter = calculatePeriodSummary({
        trips: [fridayTrip],
        emptyMovements: [],
        fuelRecords: [],
        maintenanceRecords: [],
        settings: DEFAULT_SETTINGS,
        startDate: startOfCairoDay(afterMidnight),
        endDate: endOfCairoDay(afterMidnight),
      });
      const weekAfter = calculatePeriodSummary({
        trips: [fridayTrip],
        emptyMovements: [],
        fuelRecords: [],
        maintenanceRecords: [],
        settings: DEFAULT_SETTINGS,
        startDate: startOfCairoWeek(afterMidnight),
        endDate: endOfCairoWeek(afterMidnight),
      });

      expect(todayAfter.tripCount).toBe(0);
      expect(todayAfter.totalRevenue).toBe(0);
      expect(weekAfter.tripCount).toBe(0);
      expect(weekAfter.totalRevenue).toBe(0);
    });

    it('handles year-end Cairo midnight rollover cleanly', () => {
      const newYearsEveCairo = new Date('2026-12-31T21:59:58.000Z'); // 23:59:58 Cairo Dec 31
      const delayMs = getMsUntilNextCairoMidnight(newYearsEveCairo);
      expect(delayMs).toBe(2_050);

      const newYearsDayCairo = new Date(newYearsEveCairo.getTime() + delayMs);
      expect(formatCairoDateKey(newYearsEveCairo)).toBe('2026-12-31');
      expect(formatCairoDateKey(newYearsDayCairo)).toBe('2027-01-01');
      expect(hasCairoDateChanged(newYearsEveCairo, newYearsDayCairo)).toBe(true);
    });

    it('fires scheduled callback right at Cairo midnight under fake timers', () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date('2026-12-04T21:59:55.000Z')); // 23:59:55 Cairo
        const onRollover = vi.fn();
        const delayMs = getMsUntilNextCairoMidnight(new Date());
        setTimeout(() => {
          onRollover(formatCairoDateKey(new Date()));
        }, delayMs);

        vi.advanceTimersByTime(4_999);
        expect(onRollover).not.toHaveBeenCalled();

        vi.advanceTimersByTime(100);
        expect(onRollover).toHaveBeenCalledWith('2026-12-05');
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('P0: Detailed Accounting Snapshot Consistency', () => {
    it('persists actualFuelCostPerKm from Calculator into saved Trip and matches breakdown & period summary', () => {
      const settings: AppSettings = {
        ...DEFAULT_SETTINGS,
        accountingMode: 'detailed',
        operatingCostPerKm: 6,
        fuelConsumption: 11.5,
        fuelPrice: 17,
      };
      const fuelAnalytics = {
        actualFuelCostPerKm: 1.75,
        latestPricePerLiter: 20,
        averageConsumptionPer100Km: 10,
      };

      const calcRate = getEffectiveCalculatorCostPerKm(settings, fuelAnalytics.actualFuelCostPerKm);
      expect(calcRate).toBe(1.75);

      const calcOffer = calculateTripOffer({
        fare: 400,
        paidDistance: 30,
        emptyReturnDistance: 10,
        additionalEmptyDistance: 0,
        commissionRate: 10,
        operatingCostPerKm: calcRate,
      });

      const snapshots = buildTripSnapshotFields({
        settings,
        fuelAnalytics,
        initialCommissionRate: 10,
        initialOperatingCostPerKm: calcRate,
      });
      const savedTrip = makeTrip({
        id: 'trip_detailed_actual',
        date: '2026-11-28T10:00:00.000Z',
        fare: 400,
        paidDistance: 30,
        ...snapshots,
      });
      const emptyMov: EmptyMovement = {
        id: 'mov_detailed_actual',
        tripId: savedTrip.id,
        date: savedTrip.date,
        distance: 10,
        createdAt: savedTrip.date,
      };

      expect(savedTrip.operatingCostSnapshot).toBe(1.75);
      expect(savedTrip.detailedFuelCostSnapshot).toBe(1.75);

      // Even if global fuel prices & actualFuelCostPerKm jump later, historical saved trip remains immutable
      const futureContext = {
        actualFuelCostPerKm: 3.1,
        settings: { ...settings, fuelPrice: 30 },
      };

      const breakdown = calculateTripBreakdown(savedTrip, [emptyMov], 'detailed', futureContext);
      const summary = calculatePeriodSummary({
        trips: [savedTrip],
        emptyMovements: [emptyMov],
        fuelRecords: [],
        maintenanceRecords: [],
        settings: futureContext.settings,
        startDate: startOfCairoDay(new Date(savedTrip.date)),
        endDate: endOfCairoDay(new Date(savedTrip.date)),
        actualFuelCostPerKm: futureContext.actualFuelCostPerKm,
      });

      expect(breakdown.costPerKmUsed).toBe(1.75);
      expect(breakdown.totalOperatingCost).toBe(calcOffer.estimatedOperatingCost);
      expect(breakdown.finalProfit).toBe(calcOffer.expectedNetProfit);
      expect(summary.totalOperatingExpenses).toBe(breakdown.totalOperatingCost);
      expect(summary.netProfit).toBe(breakdown.finalProfit);
    });

    it('preserves manual Calculator overrides (including 0 and custom rates) in detailed mode', () => {
      const settings: AppSettings = {
        ...DEFAULT_SETTINGS,
        accountingMode: 'detailed',
      };
      const fuelAnalytics = {
        actualFuelCostPerKm: 1.8,
        latestPricePerLiter: 18,
        averageConsumptionPer100Km: 10,
      };

      for (const manualRate of [2.45, 0]) {
        const calcOffer = calculateTripOffer({
          fare: 300,
          paidDistance: 25,
          emptyReturnDistance: 5,
          additionalEmptyDistance: 0,
          commissionRate: 12,
          operatingCostPerKm: manualRate,
        });
        const snapshots = buildTripSnapshotFields({
          settings,
          fuelAnalytics,
          initialCommissionRate: 12,
          initialOperatingCostPerKm: manualRate,
        });
        const trip = makeTrip({
          id: `trip_manual_${manualRate}`,
          fare: 300,
          paidDistance: 25,
          ...snapshots,
        });
        const mov: EmptyMovement = {
          id: `mov_manual_${manualRate}`,
          tripId: trip.id,
          date: trip.date,
          distance: 5,
          createdAt: trip.date,
        };

        const breakdown = calculateTripBreakdown(trip, [mov], 'detailed', {
          actualFuelCostPerKm: 1.8,
          settings,
        });
        const summary = calculatePeriodSummary({
          trips: [trip],
          emptyMovements: [mov],
          fuelRecords: [],
          maintenanceRecords: [],
          settings,
          startDate: startOfCairoDay(new Date(trip.date)),
          endDate: endOfCairoDay(new Date(trip.date)),
          actualFuelCostPerKm: 1.8,
        });

        expect(breakdown.costPerKmUsed).toBe(manualRate);
        expect(breakdown.finalProfit).toBe(calcOffer.expectedNetProfit);
        expect(summary.netProfit).toBe(breakdown.finalProfit);
        expect(summary.totalOperatingExpenses).toBe(breakdown.totalOperatingCost);
      }
    });

    it('freezes mixed historical fuel prices at save time without recalculating when new fuel logs arrive', () => {
      const settings: AppSettings = {
        ...DEFAULT_SETTINGS,
        accountingMode: 'detailed',
      };
      // Two full-to-full intervals with different prices:
      // Interval 1 (200km, 20L @ 15 EGP = 300 EGP) + Interval 2 (200km, 20L @ 22 EGP = 440 EGP)
      // Weighted actualFuelCostPerKm = 740 / 400 = 1.85 (differs from latestPricePerLiter 22 * 10/100 = 2.20)
      const historicalFuel: FuelRecord[] = [
        {
          id: 'hf1',
          vehicleId: DEFAULT_VEHICLE_ID,
          date: '2026-11-01T10:00:00.000Z',
          odometer: 10000,
          fuelType: 'بنزين 95',
          liters: 40,
          pricePerLiter: 15,
          totalCost: 600,
          fullTank: true,
          createdAt: '2026-11-01T10:00:00.000Z',
        },
        {
          id: 'hf2',
          vehicleId: DEFAULT_VEHICLE_ID,
          date: '2026-11-05T10:00:00.000Z',
          odometer: 10200,
          fuelType: 'بنزين 95',
          liters: 20,
          pricePerLiter: 15,
          totalCost: 300,
          fullTank: true,
          createdAt: '2026-11-05T10:00:00.000Z',
        },
        {
          id: 'hf3',
          vehicleId: DEFAULT_VEHICLE_ID,
          date: '2026-11-10T10:00:00.000Z',
          odometer: 10400,
          fuelType: 'بنزين 95',
          liters: 20,
          pricePerLiter: 22,
          totalCost: 440,
          fullTank: true,
          createdAt: '2026-11-10T10:00:00.000Z',
        },
      ];

      const analyticsAtSave = calculateFuelAnalytics(
        historicalFuel,
        new Date('2026-11-11T10:00:00.000Z')
      );
      expect(analyticsAtSave.actualFuelCostPerKm).toBe(1.85);

      const snapshots = buildTripSnapshotFields({
        settings,
        fuelAnalytics: analyticsAtSave,
        initialCommissionRate: 10,
        initialOperatingCostPerKm: getEffectiveCalculatorCostPerKm(
          settings,
          analyticsAtSave.actualFuelCostPerKm
        ),
      });
      const oldTrip = makeTrip({
        id: 'trip_mixed_fuel',
        date: '2026-11-11T10:00:00.000Z',
        fare: 500,
        paidDistance: 40,
        ...snapshots,
      });

      // Later price spike refill
      const updatedAnalytics = calculateFuelAnalytics(
        [
          ...historicalFuel,
          {
            id: 'hf4',
            vehicleId: DEFAULT_VEHICLE_ID,
            date: '2026-11-20T10:00:00.000Z',
            odometer: 10600,
            fuelType: 'بنزين 95',
            liters: 20,
            pricePerLiter: 30,
            totalCost: 600,
            fullTank: true,
            createdAt: '2026-11-20T10:00:00.000Z',
          },
        ],
        new Date('2026-11-21T10:00:00.000Z')
      );
      expect(updatedAnalytics.actualFuelCostPerKm).toBe(2.23);

      // Historical trip keeps 1.85 in both breakdown & period summary (40 * 1.85 = 74)
      const breakdown = calculateTripBreakdown(oldTrip, [], 'detailed', {
        actualFuelCostPerKm: updatedAnalytics.actualFuelCostPerKm,
        settings,
      });
      const summary = calculatePeriodSummary({
        trips: [oldTrip],
        emptyMovements: [],
        fuelRecords: [],
        maintenanceRecords: [],
        settings,
        startDate: startOfCairoDay(new Date(oldTrip.date)),
        endDate: endOfCairoDay(new Date(oldTrip.date)),
        actualFuelCostPerKm: updatedAnalytics.actualFuelCostPerKm,
      });

      expect(breakdown.costPerKmUsed).toBe(1.85);
      expect(breakdown.totalOperatingCost).toBe(74);
      expect(summary.totalOperatingExpenses).toBe(74);
    });

    it('keeps previously saved detailed trips without detailedFuelCostSnapshot on their fuel snapshots and handles missing legacy snapshots safely', () => {
      const settings: AppSettings = {
        ...DEFAULT_SETTINGS,
        accountingMode: 'detailed',
        operatingCostPerKm: 6,
        fuelConsumption: 10,
        fuelPrice: 20,
      };
      const maint: MaintenanceRecord = {
        id: 'm_no_dbl',
        vehicleId: DEFAULT_VEHICLE_ID,
        date: '2026-11-28T12:00:00.000Z',
        odometer: 50000,
        category: 'engine_oil',
        amount: 100,
        description: 'زيت',
        createdAt: '2026-11-28T12:00:00.000Z',
      };

      // Pre-P0 detailed trip: no detailedFuelCostSnapshot, valid historical fuelPrice/Consumption (17 * 10/100 = 1.7)
      const legacyDetailedWithFuel = makeTrip({
        id: 'trip_legacy_detailed',
        date: '2026-11-28T12:00:00.000Z',
        fare: 200,
        paidDistance: 20,
        accountingModeSnapshot: 'detailed',
        fuelPriceSnapshot: 17,
        fuelConsumptionSnapshot: 10,
      });

      const breakdownDetailed = calculateTripBreakdown(
        legacyDetailedWithFuel,
        [],
        'detailed',
        { actualFuelCostPerKm: 2.9, settings }
      );
      const summaryDetailed = calculatePeriodSummary({
        trips: [legacyDetailedWithFuel],
        emptyMovements: [],
        fuelRecords: [],
        maintenanceRecords: [maint],
        settings,
        startDate: startOfCairoDay(new Date(legacyDetailedWithFuel.date)),
        endDate: endOfCairoDay(new Date(legacyDetailedWithFuel.date)),
        actualFuelCostPerKm: 2.9,
      });

      // Uses historical 1.7/km (20 * 1.7 = 34), + 100 maintenance ONCE = 134 total period expense
      expect(breakdownDetailed.costPerKmUsed).toBe(1.7);
      expect(breakdownDetailed.totalOperatingCost).toBe(34);
      expect(summaryDetailed.totalOperatingExpenses).toBe(134);

      // Corrupted/missing legacy snapshots fall back safely without NaN
      const corruptedLegacyTrip = {
        ...makeTrip({ id: 'trip_corrupted', paidDistance: 10, fare: 150 }),
        accountingModeSnapshot: 'detailed' as const,
        operatingCostSnapshot: Number.NaN,
        fuelPriceSnapshot: Number.NaN,
        fuelConsumptionSnapshot: undefined as unknown as number,
      };

      const corruptedDetailedBreakdown = calculateTripBreakdown(
        corruptedLegacyTrip,
        [],
        'detailed',
        { actualFuelCostPerKm: 2.1, settings }
      );
      const corruptedDetailedSummary = calculatePeriodSummary({
        trips: [corruptedLegacyTrip],
        emptyMovements: [],
        fuelRecords: [],
        maintenanceRecords: [],
        settings,
        startDate: startOfCairoDay(new Date(corruptedLegacyTrip.date)),
        endDate: endOfCairoDay(new Date(corruptedLegacyTrip.date)),
        actualFuelCostPerKm: 2.1,
      });

      expect(corruptedDetailedBreakdown.costPerKmUsed).toBe(2.1);
      expect(corruptedDetailedSummary.totalOperatingExpenses).toBe(21);

      // Missing snapshots in per_km mode fall back safely to settings.operatingCostPerKm without NaN
      const corruptedPerKmTrip = {
        ...corruptedLegacyTrip,
        accountingModeSnapshot: 'per_km' as const,
      };
      const corruptedPerKmBreakdown = calculateTripBreakdown(corruptedPerKmTrip, [], { settings });
      expect(corruptedPerKmBreakdown.accountingMode).toBe('per_km');
      expect(corruptedPerKmBreakdown.costPerKmUsed).toBe(6);
      expect(corruptedPerKmBreakdown.totalOperatingCost).toBe(60);
    });
  });

  describe('P1: Midnight Hook Stability', () => {
    it('subscribes once with matching cleanup and avoids duplicate timers or leaked listeners', () => {
      vi.useFakeTimers();
      try {
        let nowMs = new Date('2026-12-04T21:59:50.000Z').getTime(); // 23:59:50 Cairo
        const onRollover = vi.fn();

        const docListeners = new Map<string, Set<() => void>>();
        const winListeners = new Map<string, Set<() => void>>();
        const mockDoc = {
          visibilityState: 'visible' as DocumentVisibilityState,
          addEventListener: vi.fn((type: string, cb: () => void) => {
            if (!docListeners.has(type)) docListeners.set(type, new Set());
            docListeners.get(type)!.add(cb);
          }),
          removeEventListener: vi.fn((type: string, cb: () => void) => {
            docListeners.get(type)?.delete(cb);
          }),
        };
        const mockWin = {
          addEventListener: vi.fn((type: string, cb: () => void) => {
            if (!winListeners.has(type)) winListeners.set(type, new Set());
            winListeners.get(type)!.add(cb);
          }),
          removeEventListener: vi.fn((type: string, cb: () => void) => {
            winListeners.get(type)?.delete(cb);
          }),
        };

        const unsubscribe = subscribeMidnightRollover({
          current: new Date(nowMs),
          getNow: () => new Date(nowMs),
          onRollover,
          setTimeoutFn: (cb, ms) => setTimeout(cb, ms),
          clearTimeoutFn: (id) => clearTimeout(id),
          doc: mockDoc as unknown as Document,
          win: mockWin as unknown as Window,
        });

        expect(mockDoc.addEventListener).toHaveBeenCalledTimes(1);
        expect(mockWin.addEventListener).toHaveBeenCalledTimes(2);

        // Same-day focus event does not trigger rollover
        winListeners.get('focus')?.forEach((fn) => fn());
        expect(onRollover).not.toHaveBeenCalled();

        // Advance across Cairo midnight
        nowMs = new Date('2026-12-04T22:00:00.050Z').getTime();
        vi.advanceTimersByTime(10_050);
        expect(onRollover).toHaveBeenCalledTimes(1);

        // Cleanup removes every listener and prevents future callbacks
        unsubscribe();
        expect(docListeners.get('visibilitychange')?.size ?? 0).toBe(0);
        expect(winListeners.get('focus')?.size ?? 0).toBe(0);
        expect(winListeners.get('pageshow')?.size ?? 0).toBe(0);

        nowMs = new Date('2026-12-05T22:00:01.000Z').getTime();
        docListeners.get('visibilitychange')?.forEach((fn) => fn());
        expect(onRollover).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('P2: Blank Input Consistency', () => {
    it('evaluates cleared calculator inputs to 0 consistently across Calculator live preview and TripFormModal snapshots', () => {
      expect(parseCalculatorNumericInput('')).toBe(0);
      expect(parseCalculatorNumericInput('   ')).toBe(0);
      expect(parseCalculatorNumericInput('-3')).toBe(0);
      expect(parseCalculatorNumericInput('0')).toBe(0);
      expect(parseCalculatorNumericInput('12.5')).toBe(12.5);

      const clearedCommission = parseCalculatorNumericInput('');
      const clearedCostPerKm = parseCalculatorNumericInput('');

      const livePreview = calculateTripOffer({
        fare: parseCalculatorNumericInput('300'),
        paidDistance: parseCalculatorNumericInput('30'),
        emptyReturnDistance: parseCalculatorNumericInput(''),
        additionalEmptyDistance: parseCalculatorNumericInput('0'),
        commissionRate: clearedCommission,
        operatingCostPerKm: clearedCostPerKm,
      });

      const settings: AppSettings = {
        ...DEFAULT_SETTINGS,
        accountingMode: 'detailed',
        commissionRate: 10,
        operatingCostPerKm: 6,
      };
      const snapshots = buildTripSnapshotFields({
        settings,
        fuelAnalytics: {
          actualFuelCostPerKm: 1.9,
          latestPricePerLiter: 17,
          averageConsumptionPer100Km: 11.5,
        },
        initialCommissionRate: clearedCommission,
        initialOperatingCostPerKm: clearedCostPerKm,
      });
      const savedTrip = makeTrip({
        fare: livePreview.grossFare,
        paidDistance: livePreview.paidDistance,
        ...snapshots,
      });
      const breakdown = calculateTripBreakdown(savedTrip, [], 'detailed');

      expect(livePreview.commission).toBe(0);
      expect(livePreview.estimatedOperatingCost).toBe(0);
      expect(livePreview.expectedNetProfit).toBe(300);
      expect(snapshots.commissionRateSnapshot).toBe(0);
      expect(snapshots.operatingCostSnapshot).toBe(0);
      expect(snapshots.detailedFuelCostSnapshot).toBe(0);
      expect(breakdown.finalProfit).toBe(livePreview.expectedNetProfit);
    });
  });

  describe('Immutable Per-Trip Accounting Mode', () => {
    it('Scenario A: per_km trip (6 EGP/km) stays per_km everywhere after switching global mode to detailed', () => {
      const perKmSettings: AppSettings = {
        ...DEFAULT_SETTINGS,
        accountingMode: 'per_km',
        operatingCostPerKm: 6,
      };
      const fuelAnalytics = {
        actualFuelCostPerKm: 1.75,
        latestPricePerLiter: 17,
        averageConsumptionPer100Km: 11.5,
      };

      const snapshots = buildTripSnapshotFields({
        settings: perKmSettings,
        fuelAnalytics,
      });
      const perKmTrip = makeTrip({
        id: 'trip_scen_a',
        date: '2026-11-29T10:00:00.000Z',
        fare: 350,
        paidDistance: 35,
        ...snapshots,
      });
      const linkedMov: EmptyMovement = {
        id: 'mov_scen_a',
        tripId: perKmTrip.id,
        date: perKmTrip.date,
        distance: 5,
        createdAt: perKmTrip.date,
      };
      const maint: MaintenanceRecord = {
        id: 'maint_scen_a',
        vehicleId: DEFAULT_VEHICLE_ID,
        date: perKmTrip.date,
        odometer: 100000,
        category: 'engine_oil',
        amount: 250,
        description: 'زيت',
        createdAt: perKmTrip.date,
      };

      // Switch global settings to detailed mode (with 1.75 fuel rate & maintenance record)
      const switchedDetailedSettings: AppSettings = {
        ...perKmSettings,
        accountingMode: 'detailed',
      };
      const contextAfterSwitch = {
        actualFuelCostPerKm: 1.75,
        settings: switchedDetailedSettings,
      };

      // Trip retains per_km everywhere: resolver, edit preview, TripDetail/Trips/Dashboard breakdown, Reports/Period summary
      expect(resolveTripAccountingMode(perKmTrip)).toBe('per_km');
      expect(resolveTripCostPerKm(perKmTrip, contextAfterSwitch)).toBe(6);

      const breakdown = calculateTripBreakdown(perKmTrip, [linkedMov], contextAfterSwitch);
      expect(breakdown.accountingMode).toBe('per_km');
      expect(breakdown.costPerKmUsed).toBe(6);
      expect(breakdown.paidOperatingCost).toBe(210);
      expect(breakdown.emptyOperatingCost).toBe(30);
      expect(breakdown.totalOperatingCost).toBe(240);
      expect(breakdown.finalProfit).toBe(75); // 350 - 35 - 240

      const periodSummary = calculatePeriodSummary({
        trips: [perKmTrip],
        emptyMovements: [linkedMov],
        fuelRecords: [],
        maintenanceRecords: [maint],
        settings: switchedDetailedSettings,
        startDate: startOfCairoDay(new Date(perKmTrip.date)),
        endDate: endOfCairoDay(new Date(perKmTrip.date)),
        actualFuelCostPerKm: 1.75,
      });
      expect(periodSummary.accountingMode).toBe('per_km');
      expect(periodSummary.totalOperatingExpenses).toBe(240); // NO maintenance double count!
      expect(periodSummary.netProfit).toBe(75);

      const reportRange = getReportPeriodRange({
        mode: 'weekly',
        weekOffset: 0,
        monthOffset: 0,
        referenceDate: new Date(perKmTrip.date),
      });
      const dailyRows = buildDailyReportRows({
        mode: 'weekly',
        periodStart: reportRange.periodStart,
        periodEnd: reportRange.periodEnd,
        trips: [perKmTrip],
        emptyMovements: [linkedMov],
        fuelRecords: [],
        maintenanceRecords: [maint],
        settings: switchedDetailedSettings,
        actualFuelCostPerKm: 1.75,
      });
      const sundayRow = dailyRows.find((r) => r.date === '2026-11-29')!;
      expect(sundayRow.operating).toBe(240);
      expect(sundayRow.profit).toBe(75);

      // Editing fare/distance preserves original accountingModeSnapshot & operatingCostSnapshot
      const editedTrip: Trip = {
        ...perKmTrip,
        fare: 400,
        paidDistance: 40,
      };
      expect(resolveTripAccountingMode(editedTrip)).toBe('per_km');
      expect(resolveTripCostPerKm(editedTrip, contextAfterSwitch)).toBe(6);
      const editedBreakdown = calculateTripBreakdown(editedTrip, [linkedMov], contextAfterSwitch);
      expect(editedBreakdown.totalOperatingCost).toBe(270); // (40 + 5) * 6
      expect(editedBreakdown.finalProfit).toBe(90); // 400 - 40 - 270
    });

    it('Scenario B: detailed trip (1.75 EGP/km) stays detailed everywhere after switching global mode to per_km', () => {
      const detailedSettings: AppSettings = {
        ...DEFAULT_SETTINGS,
        accountingMode: 'detailed',
        operatingCostPerKm: 6,
      };
      const fuelAnalytics = {
        actualFuelCostPerKm: 1.75,
        latestPricePerLiter: 17,
        averageConsumptionPer100Km: 11.5,
      };

      const snapshots = buildTripSnapshotFields({
        settings: detailedSettings,
        fuelAnalytics,
      });
      const detailedTrip = makeTrip({
        id: 'trip_scen_b',
        date: '2026-11-30T10:00:00.000Z',
        fare: 350,
        paidDistance: 35,
        ...snapshots,
      });
      const linkedMov: EmptyMovement = {
        id: 'mov_scen_b',
        tripId: detailedTrip.id,
        date: detailedTrip.date,
        distance: 5,
        createdAt: detailedTrip.date,
      };
      const maint: MaintenanceRecord = {
        id: 'maint_scen_b',
        vehicleId: DEFAULT_VEHICLE_ID,
        date: detailedTrip.date,
        odometer: 100500,
        category: 'engine_oil',
        amount: 100,
        description: 'فلتر',
        createdAt: detailedTrip.date,
      };

      // Switch global settings to per_km (6 EGP/km) and change fuel price
      const switchedPerKmSettings: AppSettings = {
        ...detailedSettings,
        accountingMode: 'per_km',
        operatingCostPerKm: 6,
        fuelPrice: 28,
      };
      const contextAfterSwitch = {
        actualFuelCostPerKm: 3.2,
        settings: switchedPerKmSettings,
      };

      expect(resolveTripAccountingMode(detailedTrip)).toBe('detailed');
      expect(resolveTripCostPerKm(detailedTrip, contextAfterSwitch)).toBe(1.75);

      const breakdown = calculateTripBreakdown(detailedTrip, [linkedMov], contextAfterSwitch);
      expect(breakdown.accountingMode).toBe('detailed');
      expect(breakdown.costPerKmUsed).toBe(1.75);
      expect(breakdown.paidOperatingCost).toBe(61.25);
      expect(breakdown.emptyOperatingCost).toBe(8.75);
      expect(breakdown.totalOperatingCost).toBe(70); // 40 * 1.75
      expect(breakdown.finalProfit).toBe(245); // 350 - 35 - 70

      const periodSummary = calculatePeriodSummary({
        trips: [detailedTrip],
        emptyMovements: [linkedMov],
        fuelRecords: [],
        maintenanceRecords: [maint],
        settings: switchedPerKmSettings,
        startDate: startOfCairoDay(new Date(detailedTrip.date)),
        endDate: endOfCairoDay(new Date(detailedTrip.date)),
        actualFuelCostPerKm: 3.2,
      });
      expect(periodSummary.accountingMode).toBe('detailed');
      expect(periodSummary.totalOperatingExpenses).toBe(170); // 70 fuel + 100 maintenance
      expect(periodSummary.netProfit).toBe(145); // 350 - 35 - 170

      // Editing fare/distance preserves original detailed mode & 1.75 fuel snapshot
      const editedTrip: Trip = {
        ...detailedTrip,
        fare: 450,
        paidDistance: 40,
      };
      expect(resolveTripAccountingMode(editedTrip)).toBe('detailed');
      expect(resolveTripCostPerKm(editedTrip, contextAfterSwitch)).toBe(1.75);
      const editedBreakdown = calculateTripBreakdown(editedTrip, [linkedMov], contextAfterSwitch);
      expect(editedBreakdown.totalOperatingCost).toBe(78.75); // 45 * 1.75
      expect(editedBreakdown.finalProfit).toBe(326.25); // 450 - 45 - 78.75
    });

    it('creates new trips with current global mode alongside historical trips without cross-contamination', () => {
      const settingsPerKm: AppSettings = {
        ...DEFAULT_SETTINGS,
        accountingMode: 'per_km',
        operatingCostPerKm: 6,
      };
      const fuelAnalytics = {
        actualFuelCostPerKm: 1.75,
        latestPricePerLiter: 17,
        averageConsumptionPer100Km: 10,
      };

      const morningPerKmTrip = makeTrip({
        id: 'trip_morning_perkm',
        date: '2026-12-01T08:00:00.000Z',
        fare: 200,
        paidDistance: 20,
        ...buildTripSnapshotFields({ settings: settingsPerKm, fuelAnalytics }),
      });

      const settingsDetailed: AppSettings = {
        ...DEFAULT_SETTINGS,
        accountingMode: 'detailed',
        operatingCostPerKm: 6,
      };
      const eveningDetailedTrip = makeTrip({
        id: 'trip_evening_detailed',
        date: '2026-12-01T16:00:00.000Z',
        fare: 200,
        paidDistance: 20,
        ...buildTripSnapshotFields({ settings: settingsDetailed, fuelAnalytics }),
      });

      expect(morningPerKmTrip.accountingModeSnapshot).toBe('per_km');
      expect(eveningDetailedTrip.accountingModeSnapshot).toBe('detailed');

      const mixedSummary = calculatePeriodSummary({
        trips: [morningPerKmTrip, eveningDetailedTrip],
        emptyMovements: [],
        fuelRecords: [],
        maintenanceRecords: [],
        settings: settingsPerKm, // even when switched back to per_km later
        startDate: startOfCairoDay(new Date('2026-12-01T12:00:00.000Z')),
        endDate: endOfCairoDay(new Date('2026-12-01T12:00:00.000Z')),
        actualFuelCostPerKm: 2.5,
      });

      // Morning trip stays 20 * 6 = 120; Evening trip stays 20 * 1.75 = 35 => Total = 155
      expect(mixedSummary.totalOperatingExpenses).toBe(155);
      expect(mixedSummary.netProfit).toBe(205); // 400 - 40 - 155
    });

    it('handles legacy trips with missing/invalid accountingModeSnapshot and orphan empty movements consistently', () => {
      const globalDetailedSettings: AppSettings = {
        ...DEFAULT_SETTINGS,
        accountingMode: 'detailed',
        operatingCostPerKm: 6,
      };

      // Legacy trip missing accountingModeSnapshot and detailedFuelCostSnapshot => deterministically 'per_km'
      const legacyPerKmTrip = {
        ...makeTrip({
          id: 'trip_legacy_no_mode',
          date: '2026-12-02T10:00:00.000Z',
          fare: 300,
          paidDistance: 20,
          operatingCostSnapshot: 5.5,
        }),
        accountingModeSnapshot: undefined as unknown as Trip['accountingModeSnapshot'],
      };

      expect(resolveTripAccountingMode(legacyPerKmTrip)).toBe('per_km');
      expect(
        resolveTripCostPerKm(legacyPerKmTrip, {
          actualFuelCostPerKm: 1.75,
          settings: globalDetailedSettings,
        })
      ).toBe(5.5);

      // Legacy trip with invalid mode string but valid detailedFuelCostSnapshot => deterministically 'detailed'
      const legacyInferredDetailed = {
        ...makeTrip({
          id: 'trip_legacy_detailed_inferred',
          date: '2026-12-02T11:00:00.000Z',
          fare: 300,
          paidDistance: 20,
          detailedFuelCostSnapshot: 1.9,
        }),
        accountingModeSnapshot: 'invalid_mode' as unknown as Trip['accountingModeSnapshot'],
      };
      expect(resolveTripAccountingMode(legacyInferredDetailed)).toBe('detailed');
      expect(
        resolveTripCostPerKm(legacyInferredDetailed, {
          actualFuelCostPerKm: 2.5,
          settings: globalDetailedSettings,
        })
      ).toBe(1.9);

      // Orphan empty movement (parentTrip missing) follows deterministic per_km fallback regardless of global mode
      const orphanMovement: EmptyMovement = {
        id: 'mov_orphan',
        tripId: 'missing_parent_id',
        date: '2026-12-02T12:00:00.000Z',
        distance: 10,
        createdAt: '2026-12-02T12:00:00.000Z',
      };

      const summaryUnderDetailed = calculatePeriodSummary({
        trips: [],
        emptyMovements: [orphanMovement],
        fuelRecords: [],
        maintenanceRecords: [],
        settings: globalDetailedSettings,
        startDate: startOfCairoDay(new Date(orphanMovement.date)),
        endDate: endOfCairoDay(new Date(orphanMovement.date)),
        actualFuelCostPerKm: 1.75,
      });
      const summaryUnderPerKm = calculatePeriodSummary({
        trips: [],
        emptyMovements: [orphanMovement],
        fuelRecords: [],
        maintenanceRecords: [],
        settings: { ...globalDetailedSettings, accountingMode: 'per_km' },
        startDate: startOfCairoDay(new Date(orphanMovement.date)),
        endDate: endOfCairoDay(new Date(orphanMovement.date)),
        actualFuelCostPerKm: 1.75,
      });

      // Orphan movement evaluates identically at settings.operatingCostPerKm (10 * 6 = 60) in both global modes
      expect(summaryUnderDetailed.totalOperatingExpenses).toBe(60);
      expect(summaryUnderPerKm.totalOperatingExpenses).toBe(60);
    });
  });
});
