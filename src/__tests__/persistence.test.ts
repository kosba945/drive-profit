import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS_ID,
  DEFAULT_VEHICLE_ID,
  DriveProfitDatabase,
  createId,
  deleteTripWithMovements,
  initializeDatabase,
  saveTripWithOptionalEmptyReturn,
} from '../db/database';
import {
  exportDatabaseToJson,
  restoreDatabaseFromBackup,
  validateBackupJson,
} from '../db/backup';
import { calculatePeriodSummary, endOfDay, startOfDay } from '../utils/calculations';
import type { Trip } from '../types/models';

describe('Drive Profit — IndexedDB Persistence, Edit/Delete & Backup', () => {
  let testDb: DriveProfitDatabase;

  beforeEach(async () => {
    testDb = new DriveProfitDatabase(`DriveProfitTest_${Math.random().toString(36).slice(2)}`);
    await initializeDatabase(testDb);
  });

  it('Seeds default Mercedes-Benz C280 W204 (2008) vehicle and default settings', async () => {
    const vehicle = await testDb.vehicles.get(DEFAULT_VEHICLE_ID);
    const settings = await testDb.settings.get(DEFAULT_SETTINGS_ID);

    expect(vehicle).toBeDefined();
    expect(vehicle?.make).toBe('Mercedes-Benz');
    expect(vehicle?.model).toBe('C280');
    expect(vehicle?.generation).toBe('W204');
    expect(vehicle?.year).toBe(2008);
    expect(vehicle?.operatingCostPerKm).toBe(6);

    expect(settings).toBeDefined();
    expect(settings?.commissionRate).toBe(10);
    expect(settings?.operatingCostPerKm).toBe(6);
    expect(settings?.accountingMode).toBe('per_km');
  });

  it('TEST CASE 6: Edit and delete trips updates linked empty movements and reports without duplicated expenses', async () => {
    const date = new Date('2026-11-28T12:00:00.000Z');
    const trip: Trip = {
      id: createId('trip'),
      vehicleId: DEFAULT_VEHICLE_ID,
      date: date.toISOString(),
      platform: 'inDrive',
      pickup: 'المعادي',
      destination: 'التجمع الخامس',
      fare: 350,
      paidDistance: 35,
      commissionRateSnapshot: 10,
      operatingCostSnapshot: 6,
      accountingModeSnapshot: 'per_km',
      fuelPriceSnapshot: 17,
      fuelConsumptionSnapshot: 11.5,
      createdAt: date.toISOString(),
      updatedAt: date.toISOString(),
    };

    await saveTripWithOptionalEmptyReturn(trip, 35, 'رجوع فاضي', testDb);

    let trips = await testDb.trips.toArray();
    let movements = await testDb.emptyMovements.toArray();
    const settings = (await testDb.settings.get(DEFAULT_SETTINGS_ID))!;

    expect(trips).toHaveLength(1);
    expect(movements).toHaveLength(1);

    let summary = calculatePeriodSummary({
      trips,
      emptyMovements: movements,
      fuelRecords: [],
      maintenanceRecords: [],
      settings,
      startDate: startOfDay(date),
      endDate: endOfDay(date),
    });
    expect(summary.netProfit).toBe(-105);

    // Edit trip fare to 600
    await testDb.trips.update(trip.id, { fare: 600 });
    trips = await testDb.trips.toArray();
    summary = calculatePeriodSummary({
      trips,
      emptyMovements: movements,
      fuelRecords: [],
      maintenanceRecords: [],
      settings,
      startDate: startOfDay(date),
      endDate: endOfDay(date),
    });
    // 600 - 60 (10%) - 420 (70km * 6) = 120
    expect(summary.netProfit).toBe(120);

    // Delete trip => cascades to linked empty movements
    await deleteTripWithMovements(trip.id, testDb);
    trips = await testDb.trips.toArray();
    movements = await testDb.emptyMovements.toArray();
    expect(trips).toHaveLength(0);
    expect(movements).toHaveLength(0);
  });

  it('TEST CASE 7: Local persistence, JSON backup export/import validation, and corrupted file rejection', async () => {
    const now = new Date('2026-11-28T14:00:00.000Z').toISOString();
    const trip: Trip = {
      id: 'trip_persist',
      vehicleId: DEFAULT_VEHICLE_ID,
      date: now,
      platform: 'inDrive',
      pickup: 'الزمالك',
      destination: 'المطار',
      fare: 500,
      paidDistance: 40,
      commissionRateSnapshot: 10,
      operatingCostSnapshot: 6,
      accountingModeSnapshot: 'per_km',
      fuelPriceSnapshot: 17,
      fuelConsumptionSnapshot: 11.5,
      createdAt: now,
      updatedAt: now,
    };
    await saveTripWithOptionalEmptyReturn(trip, 20, 'رجوع', testDb);

    // Export JSON backup
    const backup = await exportDatabaseToJson(testDb);
    const jsonString = JSON.stringify(backup);

    // Validate valid backup
    const validCheck = validateBackupJson(jsonString);
    expect(validCheck.valid).toBe(true);
    expect(validCheck.summary?.trips).toBe(1);
    expect(validCheck.summary?.emptyMovements).toBe(1);

    // Validate corrupted JSON fails gracefully
    const badJson = validateBackupJson('{not valid json');
    expect(badJson.valid).toBe(false);

    const wrongApp = validateBackupJson(JSON.stringify({ app: 'OtherApp', version: 1, data: {} }));
    expect(wrongApp.valid).toBe(false);

    // Restore into a fresh database (simulating reinstall / offline reopen)
    const freshDb = new DriveProfitDatabase(`DriveProfitRestore_${Math.random().toString(36).slice(2)}`);
    await restoreDatabaseFromBackup(validCheck.payload!, freshDb);

    const restoredTrips = await freshDb.trips.toArray();
    const restoredMovements = await freshDb.emptyMovements.toArray();
    expect(restoredTrips).toHaveLength(1);
    expect(restoredTrips[0].fare).toBe(500);
    expect(restoredMovements).toHaveLength(1);
    expect(restoredMovements[0].distance).toBe(20);
  });
});
