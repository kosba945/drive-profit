import { describe, expect, it } from 'vitest';
import {
  calculateFuelAnalytics,
  calculatePeriodSummary,
  calculateTripBreakdown,
  calculateTripOffer,
  endOfDay,
  startOfDay,
} from '../utils/calculations';
import { DEFAULT_SETTINGS, DEFAULT_VEHICLE_ID } from '../db/database';
import type { EmptyMovement, FuelRecord, MaintenanceRecord, Trip } from '../types/models';

function makeTrip(overrides: Partial<Trip> = {}): Trip {
  const now = new Date('2026-11-28T10:00:00.000Z').toISOString();
  return {
    id: 'trip_1',
    vehicleId: DEFAULT_VEHICLE_ID,
    date: now,
    platform: 'inDrive',
    pickup: 'مدينة نصر',
    destination: 'الشيخ زايد',
    fare: 350,
    paidDistance: 35,
    commissionRateSnapshot: 10,
    operatingCostSnapshot: 6,
    accountingModeSnapshot: 'per_km',
    fuelPriceSnapshot: 17,
    fuelConsumptionSnapshot: 11.5,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('Drive Profit — Core Financial Calculations', () => {
  it('TEST CASE 1: Paid trip without empty movement (Fare=350, Dist=35, Comm=10%, Cost=6)', () => {
    const calc = calculateTripOffer({
      fare: 350,
      paidDistance: 35,
      emptyReturnDistance: 0,
      additionalEmptyDistance: 0,
      commissionRate: 10,
      operatingCostPerKm: 6,
    });

    expect(calc.commission).toBe(35);
    expect(calc.estimatedOperatingCost).toBe(210);
    expect(calc.expectedNetProfit).toBe(105);
    expect(calc.profitPerKm).toBe(3);
    expect(calc.profitMargin).toBe(30);
    expect(calc.recommendation).toBe('profitable');

    const trip = makeTrip();
    const breakdown = calculateTripBreakdown(trip, []);
    expect(breakdown.commission).toBe(35);
    expect(breakdown.paidOperatingCost).toBe(210);
    expect(breakdown.finalProfit).toBe(105);
  });

  it('TEST CASE 2: Same paid trip plus 35 KM empty return => Empty Cost=210, Final Profit=-105', () => {
    const trip = makeTrip();
    const emptyReturn: EmptyMovement = {
      id: 'empty_1',
      tripId: trip.id,
      date: trip.date,
      distance: 35,
      startLocation: 'الشيخ زايد',
      destination: 'مدينة نصر',
      createdAt: trip.date,
    };

    const breakdown = calculateTripBreakdown(trip, [emptyReturn]);
    expect(breakdown.commission).toBe(35);
    expect(breakdown.paidOperatingCost).toBe(210);
    expect(breakdown.initialProfit).toBe(105);
    expect(breakdown.emptyOperatingCost).toBe(210);
    expect(breakdown.totalOperatingCost).toBe(420);
    expect(breakdown.finalProfit).toBe(-105);
    expect(breakdown.totalDistance).toBe(70);

    // Also verify calculator matches
    const calc = calculateTripOffer({
      fare: 350,
      paidDistance: 35,
      emptyReturnDistance: 35,
      additionalEmptyDistance: 0,
      commissionRate: 10,
      operatingCostPerKm: 6,
    });
    expect(calc.expectedNetProfit).toBe(-105);
    expect(calc.recommendation).toBe('loss');
  });

  it('TEST CASE 3: Fare=500, Paid=40, Empty=20, Comm=10%, Cost=6 => Comm=50, TotalDist=60, Cost=360, Profit=90', () => {
    const calc = calculateTripOffer({
      fare: 500,
      paidDistance: 40,
      emptyReturnDistance: 20,
      additionalEmptyDistance: 0,
      commissionRate: 10,
      operatingCostPerKm: 6,
    });

    expect(calc.commission).toBe(50);
    expect(calc.totalDistance).toBe(60);
    expect(calc.estimatedOperatingCost).toBe(360);
    expect(calc.expectedNetProfit).toBe(90);
    expect(calc.profitPerKm).toBe(1.5);
    expect(calc.recommendation).toBe('low_profit');
  });

  it('TEST CASE 4: Changing operating cost from 6 to 7 preserves old trip snapshots and applies 7 to new trips', () => {
    const oldTrip = makeTrip({ id: 'trip_old', operatingCostSnapshot: 6 });
    const newTrip = makeTrip({ id: 'trip_new', operatingCostSnapshot: 7 });

    const oldBreakdown = calculateTripBreakdown(oldTrip, [], 'per_km');
    const newBreakdown = calculateTripBreakdown(newTrip, [], 'per_km');

    expect(oldBreakdown.totalOperatingCost).toBe(210);
    expect(oldBreakdown.finalProfit).toBe(105);

    expect(newBreakdown.totalOperatingCost).toBe(245);
    expect(newBreakdown.finalProfit).toBe(70);
  });

  it('TEST CASE 5: Fuel full-to-full consumption ignores standalone partial fills and accumulates mid-interval partials accurately', () => {
    const baseDate = new Date('2026-11-01T10:00:00.000Z');
    const partialOnly: FuelRecord[] = [
      {
        id: 'f1',
        vehicleId: DEFAULT_VEHICLE_ID,
        date: baseDate.toISOString(),
        odometer: 100000,
        fuelType: 'بنزين 95',
        liters: 20,
        pricePerLiter: 17,
        totalCost: 340,
        fullTank: false,
        createdAt: baseDate.toISOString(),
      },
      {
        id: 'f2',
        vehicleId: DEFAULT_VEHICLE_ID,
        date: new Date('2026-11-05T10:00:00.000Z').toISOString(),
        odometer: 100250,
        fuelType: 'بنزين 95',
        liters: 25,
        pricePerLiter: 17,
        totalCost: 425,
        fullTank: false,
        createdAt: baseDate.toISOString(),
      },
    ];

    const partialResult = calculateFuelAnalytics(partialOnly, new Date('2026-11-15T10:00:00.000Z'));
    expect(partialResult.averageConsumptionPer100Km).toBeNull();
    expect(partialResult.actualFuelCostPerKm).toBeNull();
    expect(partialResult.totalLiters).toBe(45);
    expect(partialResult.totalSpending).toBe(765);

    // Consecutive full-to-full with a partial refill in between:
    // Full at 100,000 -> Partial 10L at 100,200 -> Full 40L at 100,500
    // Total distance = 500 KM, Total fuel used = 10 + 40 = 50 L => 10.0 L/100KM
    const fullToFull: FuelRecord[] = [
      {
        id: 'ff1',
        vehicleId: DEFAULT_VEHICLE_ID,
        date: '2026-11-01T10:00:00.000Z',
        odometer: 100000,
        fuelType: 'بنزين 95',
        liters: 50,
        pricePerLiter: 17,
        totalCost: 850,
        fullTank: true,
        createdAt: '2026-11-01T10:00:00.000Z',
      },
      {
        id: 'ff2',
        vehicleId: DEFAULT_VEHICLE_ID,
        date: '2026-11-04T10:00:00.000Z',
        odometer: 100200,
        fuelType: 'بنزين 95',
        liters: 10,
        pricePerLiter: 17,
        totalCost: 170,
        fullTank: false,
        createdAt: '2026-11-04T10:00:00.000Z',
      },
      {
        id: 'ff3',
        vehicleId: DEFAULT_VEHICLE_ID,
        date: '2026-11-08T10:00:00.000Z',
        odometer: 100500,
        fuelType: 'بنزين 95',
        liters: 40,
        pricePerLiter: 17,
        totalCost: 680,
        fullTank: true,
        createdAt: '2026-11-08T10:00:00.000Z',
      },
    ];

    const fullResult = calculateFuelAnalytics(fullToFull, new Date('2026-11-15T10:00:00.000Z'));
    expect(fullResult.averageConsumptionPer100Km).toBe(10);
    expect(fullResult.actualFuelCostPerKm).toBe(1.7);
    expect(fullResult.fullToFullPoints).toHaveLength(1);
  });

  it('Mode A vs Mode B accounting: no double deduction of fuel or maintenance', () => {
    const tripDate = new Date('2026-11-28T10:00:00.000Z');
    const trip = makeTrip({ date: tripDate.toISOString(), fare: 500, paidDistance: 40 });
    const mov: EmptyMovement = {
      id: 'm1',
      tripId: trip.id,
      date: tripDate.toISOString(),
      distance: 20,
      createdAt: tripDate.toISOString(),
    };
    const fuel: FuelRecord = {
      id: 'f1',
      vehicleId: DEFAULT_VEHICLE_ID,
      date: tripDate.toISOString(),
      odometer: 150000,
      fuelType: 'بنزين 95',
      liters: 30,
      pricePerLiter: 17,
      totalCost: 510,
      fullTank: true,
      createdAt: tripDate.toISOString(),
    };
    const maint: MaintenanceRecord = {
      id: 'maint1',
      vehicleId: DEFAULT_VEHICLE_ID,
      date: tripDate.toISOString(),
      odometer: 150000,
      category: 'engine_oil',
      amount: 200,
      description: 'تغيير زيت',
      createdAt: tripDate.toISOString(),
    };

    // Mode A: per_km -> Operating cost = 60 * 6 = 360. Fuel (510) & Maint (200) NOT deducted again.
    const summaryModeA = calculatePeriodSummary({
      trips: [trip],
      emptyMovements: [mov, mov], // duplicate check
      fuelRecords: [fuel],
      maintenanceRecords: [maint],
      settings: { ...DEFAULT_SETTINGS, accountingMode: 'per_km' },
      startDate: startOfDay(tripDate),
      endDate: endOfDay(tripDate),
    });

    expect(summaryModeA.tripCount).toBe(1);
    expect(summaryModeA.emptyMovementCount).toBe(1);
    expect(summaryModeA.totalOperatingExpenses).toBe(360);
    expect(summaryModeA.netProfit).toBe(90);
    expect(summaryModeA.fuelSpending).toBe(510);
    expect(summaryModeA.maintenanceSpending).toBe(200);

    // Switching global setting to detailed does NOT recalculate the historical per_km trip
    const summaryModeAUnderDetailedSettings = calculatePeriodSummary({
      trips: [trip],
      emptyMovements: [mov],
      fuelRecords: [fuel],
      maintenanceRecords: [maint],
      settings: { ...DEFAULT_SETTINGS, accountingMode: 'detailed' },
      startDate: startOfDay(tripDate),
      endDate: endOfDay(tripDate),
      actualFuelCostPerKm: 2,
    });
    expect(summaryModeAUnderDetailedSettings.totalOperatingExpenses).toBe(360);
    expect(summaryModeAUnderDetailedSettings.netProfit).toBe(90);

    // Mode B: trip created in detailed mode -> Fuel cost per km = 2.0, 60 km * 2 = 120, plus Maint = 200 => 320.
    // Net Profit = 500 - 50 - 320 = 130. Fuel log (510) is NOT deducted twice!
    const detailedTrip = makeTrip({
      id: 'trip_mode_b',
      date: tripDate.toISOString(),
      fare: 500,
      paidDistance: 40,
      accountingModeSnapshot: 'detailed',
      detailedFuelCostSnapshot: 2,
    });
    const detailedMov: EmptyMovement = { ...mov, tripId: detailedTrip.id };
    const summaryModeB = calculatePeriodSummary({
      trips: [detailedTrip],
      emptyMovements: [detailedMov],
      fuelRecords: [fuel],
      maintenanceRecords: [maint],
      settings: { ...DEFAULT_SETTINGS, accountingMode: 'detailed' },
      startDate: startOfDay(tripDate),
      endDate: endOfDay(tripDate),
      actualFuelCostPerKm: 2,
    });

    expect(summaryModeB.totalOperatingExpenses).toBe(320);
    expect(summaryModeB.netProfit).toBe(130);
  });
});
