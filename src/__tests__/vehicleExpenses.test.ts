import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Dexie from 'dexie';
import {
  DEFAULT_SETTINGS,
  DEFAULT_SETTINGS_ID,
  DEFAULT_VEHICLE_ID,
  DriveProfitDatabase,
  createId,
  initializeDatabase,
  transitionToDetailedAccountingModeWithReset,
} from '../db/database';
import {
  exportDatabaseToJson,
  restoreDatabaseFromBackup,
  validateBackupJson,
} from '../db/backup';
import type {
  AppSettings,
  CustomExpenseCategory,
  FuelRecord,
  MaintenanceRecord,
  Trip,
} from '../types/models';
import {
  calculateFuelAnalytics,
  calculateMaintenanceReminders,
  calculatePeriodSummary,
  calculateVehicleExpenseAnalytics,
} from '../utils/calculations';
import { endOfCairoDay, startOfCairoDay } from '../utils/cairoDate';
import {
  EXPENSE_GROUPS,
  EXPENSE_SUBCATEGORIES,
  computeRecurringExpenseTargets,
  getExpenseGroupSubcategories,
  normalizeVehicleExpenseRecord,
  resolveExpenseClassification,
} from '../utils/vehicleExpenses';

function makeTrip(overrides: Partial<Trip> = {}): Trip {
  const iso = '2026-12-03T10:00:00.000Z';
  return {
    id: createId('trip'),
    vehicleId: DEFAULT_VEHICLE_ID,
    date: iso,
    platform: 'inDrive',
    pickup: 'المعادي',
    destination: 'مدينة نصر',
    fare: 400,
    paidDistance: 40,
    commissionRateSnapshot: 10,
    operatingCostSnapshot: 6,
    accountingModeSnapshot: 'per_km',
    fuelPriceSnapshot: 17,
    fuelConsumptionSnapshot: 10,
    createdAt: iso,
    updatedAt: iso,
    ...overrides,
  };
}

describe('Vehicle Expenses System (مصاريف العربية)', () => {
  let testDb: DriveProfitDatabase;

  beforeEach(async () => {
    testDb = new DriveProfitDatabase(`DriveProfitExpenses_${Math.random().toString(36).slice(2)}`);
    await initializeDatabase(testDb);
  });

  describe('1. Expense Categories & Subcategories', () => {
    it('defines all 6 organized groups A-F and all 43 built-in subcategories with Arabic labels', () => {
      expect(EXPENSE_GROUPS.map((g) => g.code)).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
      expect(EXPENSE_SUBCATEGORIES).toHaveLength(43);

      for (const sub of EXPENSE_SUBCATEGORIES) {
        const cls = resolveExpenseClassification({ category: sub.id });
        expect(cls.groupId).toBe(sub.groupId);
        expect(cls.subcategoryId).toBe(sub.id);
        expect(cls.subcategoryLabel).toBe(sub.label);
        expect(cls.subcategoryLabel.length).toBeGreaterThan(0);
        expect(cls.isCustom).toBe(false);
      }

      // Verify expected group counts: A=11, B=10, C=6, D=5, E=5, F=6
      expect(getExpenseGroupSubcategories('periodic_maintenance')).toHaveLength(11);
      expect(getExpenseGroupSubcategories('repairs')).toHaveLength(10);
      expect(getExpenseGroupSubcategories('tires_wheels')).toHaveLength(6);
      expect(getExpenseGroupSubcategories('cleaning_care')).toHaveLength(5);
      expect(getExpenseGroupSubcategories('legal_admin')).toHaveLength(5);
      expect(getExpenseGroupSubcategories('operating')).toHaveLength(6);
    });

    it('supports user-added custom expense categories without code changes', async () => {
      const customCat: CustomExpenseCategory = {
        id: 'cat_airport_permit',
        groupId: 'operating',
        label: 'تصريح دخول المطار',
        createdAt: '2026-12-03T10:00:00.000Z',
      };

      const settings = (await testDb.settings.get(DEFAULT_SETTINGS_ID))!;
      await testDb.settings.put({
        ...settings,
        customExpenseCategories: [customCat],
      });

      const groupItems = getExpenseGroupSubcategories('operating', [customCat]);
      expect(groupItems.some((item) => item.id === 'cat_airport_permit' && item.isCustom)).toBe(
        true
      );

      const expense: MaintenanceRecord = {
        id: createId('maint'),
        vehicleId: DEFAULT_VEHICLE_ID,
        category: customCat.id,
        expenseGroup: 'operating',
        subcategory: customCat.id,
        customCategoryLabel: customCat.label,
        date: '2026-12-03T12:00:00.000Z',
        odometer: 150000,
        amount: 120,
        description: 'تجديد شهري',
        createdAt: '2026-12-03T12:00:00.000Z',
      };

      const resolved = resolveExpenseClassification(expense, [customCat]);
      expect(resolved).toEqual({
        groupId: 'operating',
        groupLabel: 'مصاريف التشغيل',
        subcategoryId: 'cat_airport_permit',
        subcategoryLabel: 'تصريح دخول المطار',
        isCustom: true,
      });
    });
  });

  describe('2. CRUD, Recurrence, Attachments, and Reminders in IndexedDB', () => {
    it('creates, edits, deletes vehicle expenses and preserves attachment + recurrence targets', async () => {
      const recurrence = { enabled: true, intervalMonths: 6, intervalKm: 10000 };
      const dateIso = '2026-12-01T12:00:00.000Z';
      const autoTargets = computeRecurringExpenseTargets({
        dateIso,
        odometer: 180000,
        recurrence,
      });

      const created: MaintenanceRecord = {
        id: createId('maint'),
        vehicleId: DEFAULT_VEHICLE_ID,
        category: 'tire_purchase',
        expenseGroup: 'tires_wheels',
        subcategory: 'tire_purchase',
        date: dateIso,
        odometer: 180000,
        amount: 6400,
        description: '',
        serviceProvider: 'مركز كاوتش مصر الجديدة',
        attachment: {
          name: 'invoice.jpg',
          mimeType: 'image/jpeg',
          dataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
        },
        recurrence,
        nextServiceDate: autoTargets.nextServiceDate,
        nextServiceOdometer: autoTargets.nextServiceOdometer,
        accountingModeSnapshot: 'detailed',
        completed: false,
        createdAt: dateIso,
      };

      await testDb.maintenanceRecords.add(created);

      let stored = await testDb.maintenanceRecords.get(created.id);
      expect(stored?.amount).toBe(6400);
      expect(stored?.attachment?.name).toBe('invoice.jpg');
      expect(stored?.nextServiceOdometer).toBe(190000);
      expect(stored?.nextServiceDate).toBeDefined();

      // Reminders work cleanly with new categories
      const reminders = calculateMaintenanceReminders(
        [stored!],
        189500,
        new Date('2026-12-10T12:00:00.000Z')
      );
      expect(reminders).toHaveLength(1);
      expect(reminders[0].status).toBe('upcoming');
      expect(reminders[0].kmRemaining).toBe(500);

      // Edit
      await testDb.maintenanceRecords.update(created.id, {
        amount: 6800,
        description: 'طقم كاوتش خلفي',
      });
      stored = await testDb.maintenanceRecords.get(created.id);
      expect(stored?.amount).toBe(6800);
      expect(stored?.description).toBe('طقم كاوتش خلفي');
      expect(stored?.accountingModeSnapshot).toBe('detailed');

      // Delete
      await testDb.maintenanceRecords.delete(created.id);
      expect(await testDb.maintenanceRecords.get(created.id)).toBeUndefined();
    });
  });

  describe('3. Monthly & Yearly Analytics + Fuel Integration', () => {
    it('computes monthly, yearly, all-time totals, per-group breakdown, cost/km, and 6-month trends without double-counting fuel', () => {
      const refDate = new Date('2026-12-10T12:00:00.000Z');
      const expenses: MaintenanceRecord[] = [
        {
          id: 'e1',
          vehicleId: DEFAULT_VEHICLE_ID,
          category: 'car_wash',
          expenseGroup: 'cleaning_care',
          subcategory: 'car_wash',
          date: '2026-12-05T12:00:00.000Z',
          odometer: 100000,
          amount: 150,
          description: 'غسيل',
          createdAt: '2026-12-05T12:00:00.000Z',
        },
        {
          id: 'e2',
          vehicleId: DEFAULT_VEHICLE_ID,
          category: 'tolls',
          expenseGroup: 'operating',
          subcategory: 'tolls',
          date: '2026-11-15T12:00:00.000Z',
          odometer: 99000,
          amount: 50,
          description: 'كارتة',
          createdAt: '2026-11-15T12:00:00.000Z',
        },
        {
          id: 'e3',
          vehicleId: DEFAULT_VEHICLE_ID,
          category: 'insurance',
          expenseGroup: 'legal_admin',
          subcategory: 'insurance',
          date: '2025-12-01T12:00:00.000Z',
          odometer: 85000,
          amount: 3000,
          description: 'تأمين 2025',
          createdAt: '2025-12-01T12:00:00.000Z',
        },
      ];

      const fuelRecords: FuelRecord[] = [
        {
          id: 'f1',
          vehicleId: DEFAULT_VEHICLE_ID,
          date: '2026-12-06T12:00:00.000Z',
          odometer: 100200,
          fuelType: 'بنزين 95',
          liters: 40,
          pricePerLiter: 17,
          totalCost: 680,
          fullTank: true,
          createdAt: '2026-12-06T12:00:00.000Z',
        },
      ];

      const trips = [makeTrip({ paidDistance: 100 })];
      const analytics = calculateVehicleExpenseAnalytics({
        expenses,
        fuelRecords,
        trips,
        emptyMovements: [],
        referenceDate: refDate,
      });

      expect(analytics.monthlyExpenses).toBe(150);
      expect(analytics.yearlyExpenses).toBe(200); // 150 (Dec 2026) + 50 (Nov 2026)
      expect(analytics.totalExpenses).toBe(3200); // 200 + 3000 (2025)
      expect(analytics.monthlyFuelExpenses).toBe(680);
      expect(analytics.yearlyFuelExpenses).toBe(680);
      expect(analytics.expenseCostPerKm).toBe(32); // 3200 / 100

      const cleaningGroup = analytics.byGroup.find((g) => g.groupId === 'cleaning_care');
      const operatingGroup = analytics.byGroup.find((g) => g.groupId === 'operating');
      expect(cleaningGroup?.amount).toBe(150);
      expect(operatingGroup?.amount).toBe(50);

      expect(analytics.monthlyTrends).toHaveLength(6);
      const decPoint = analytics.monthlyTrends[5];
      expect(decPoint.monthKey).toBe('2026-12');
      expect(decPoint.vehicleExpenses).toBe(150);
      expect(decPoint.fuelExpenses).toBe(680);
      expect(decPoint.combinedExpenses).toBe(830);
    });
  });

  describe('4. Exclusive Accounting Rules & Zero Double Counting', () => {
    it('Mode A (per_km): tracks all vehicle expenses without deducting them from trip profit', () => {
      const tripDate = new Date('2026-12-03T12:00:00.000Z');
      const trip = makeTrip({
        date: tripDate.toISOString(),
        fare: 500,
        paidDistance: 40,
        operatingCostSnapshot: 6,
        accountingModeSnapshot: 'per_km',
      });
      const expenses: MaintenanceRecord[] = [
        {
          id: 'm_tire',
          vehicleId: DEFAULT_VEHICLE_ID,
          category: 'tire_purchase',
          expenseGroup: 'tires_wheels',
          subcategory: 'tire_purchase',
          date: tripDate.toISOString(),
          odometer: 100000,
          amount: 1200,
          description: 'كاوتش',
          accountingModeSnapshot: 'per_km',
          createdAt: tripDate.toISOString(),
        },
        {
          id: 'm_wash',
          vehicleId: DEFAULT_VEHICLE_ID,
          category: 'car_wash',
          expenseGroup: 'cleaning_care',
          subcategory: 'car_wash',
          date: tripDate.toISOString(),
          odometer: 100000,
          amount: 100,
          description: 'غسيل',
          accountingModeSnapshot: 'per_km',
          createdAt: tripDate.toISOString(),
        },
      ];
      const fuel: FuelRecord = {
        id: 'f_mode_a',
        vehicleId: DEFAULT_VEHICLE_ID,
        date: tripDate.toISOString(),
        odometer: 100000,
        fuelType: 'بنزين 95',
        liters: 30,
        pricePerLiter: 17,
        totalCost: 510,
        fullTank: true,
        createdAt: tripDate.toISOString(),
      };

      const summary = calculatePeriodSummary({
        trips: [trip],
        emptyMovements: [],
        fuelRecords: [fuel],
        maintenanceRecords: expenses,
        settings: { ...DEFAULT_SETTINGS, accountingMode: 'per_km' },
        startDate: startOfCairoDay(tripDate),
        endDate: endOfCairoDay(tripDate),
      });

      // Tracked for analytics, zero double deduction on profit
      expect(summary.maintenanceSpending).toBe(1300);
      expect(summary.fuelSpending).toBe(510);
      expect(summary.totalOperatingExpenses).toBe(240); // 40 * 6 only!
      expect(summary.netProfit).toBe(210); // 500 - 50 - 240
    });

    it('Mode B (detailed): deducts non-fuel vehicle expenses separately while computing fuel once from fuel tracking', () => {
      const tripDate = new Date('2026-12-03T12:00:00.000Z');
      const fuelLogs: FuelRecord[] = [
        {
          id: 'f_b1',
          vehicleId: DEFAULT_VEHICLE_ID,
          date: '2026-12-01T10:00:00.000Z',
          odometer: 100000,
          fuelType: 'بنزين 95',
          liters: 40,
          pricePerLiter: 17,
          totalCost: 680,
          fullTank: true,
          createdAt: '2026-12-01T10:00:00.000Z',
        },
        {
          id: 'f_b2',
          vehicleId: DEFAULT_VEHICLE_ID,
          date: tripDate.toISOString(),
          odometer: 100200,
          fuelType: 'بنزين 95',
          liters: 20,
          pricePerLiter: 17,
          totalCost: 340,
          fullTank: true,
          createdAt: tripDate.toISOString(),
        },
      ];
      const fuelAnalytics = calculateFuelAnalytics(fuelLogs, tripDate);
      expect(fuelAnalytics.actualFuelCostPerKm).toBe(1.7);

      const trip = makeTrip({
        date: tripDate.toISOString(),
        fare: 500,
        paidDistance: 40,
        accountingModeSnapshot: 'detailed',
        detailedFuelCostSnapshot: fuelAnalytics.actualFuelCostPerKm!,
      });
      const nonFuelExpenses: MaintenanceRecord[] = [
        {
          id: 'exp_wash',
          vehicleId: DEFAULT_VEHICLE_ID,
          category: 'car_wash',
          expenseGroup: 'cleaning_care',
          subcategory: 'car_wash',
          date: tripDate.toISOString(),
          odometer: 100200,
          amount: 80,
          description: 'غسيل',
          accountingModeSnapshot: 'detailed',
          createdAt: tripDate.toISOString(),
        },
        {
          id: 'exp_parking',
          vehicleId: DEFAULT_VEHICLE_ID,
          category: 'parking',
          expenseGroup: 'operating',
          subcategory: 'parking',
          date: tripDate.toISOString(),
          odometer: 100200,
          amount: 40,
          description: 'ركنة',
          accountingModeSnapshot: 'detailed',
          createdAt: tripDate.toISOString(),
        },
        {
          id: 'exp_insurance',
          vehicleId: DEFAULT_VEHICLE_ID,
          category: 'insurance',
          expenseGroup: 'legal_admin',
          subcategory: 'insurance',
          date: tripDate.toISOString(),
          odometer: 100200,
          amount: 100,
          description: 'تأمين',
          accountingModeSnapshot: 'detailed',
          createdAt: tripDate.toISOString(),
        },
      ];

      const summary = calculatePeriodSummary({
        trips: [trip],
        emptyMovements: [],
        fuelRecords: fuelLogs,
        maintenanceRecords: nonFuelExpenses,
        settings: { ...DEFAULT_SETTINGS, accountingMode: 'detailed' },
        startDate: startOfCairoDay(tripDate),
        endDate: endOfCairoDay(tripDate),
        actualFuelCostPerKm: fuelAnalytics.actualFuelCostPerKm,
      });

      // Paid fuel = 40 * 1.7 = 68. Non-fuel expenses = 80 + 40 + 100 = 220.
      // Total operating = 68 + 220 = 288 (fuel refill 340 is NOT added again!).
      expect(summary.fuelSpending).toBe(340);
      expect(summary.maintenanceSpending).toBe(220);
      expect(summary.totalOperatingExpenses).toBe(288);
      expect(summary.netProfit).toBe(162); // 500 - 50 - 288
    });

    it('preserves expense accountingModeSnapshot across global mode switches including zero-trip off-days', () => {
      const offDay = new Date('2026-12-04T12:00:00.000Z');
      const modeAExpense: MaintenanceRecord = {
        id: 'off_a',
        vehicleId: DEFAULT_VEHICLE_ID,
        category: 'tolls',
        expenseGroup: 'operating',
        subcategory: 'tolls',
        date: offDay.toISOString(),
        odometer: 120000,
        amount: 300,
        description: 'كارتة',
        accountingModeSnapshot: 'per_km',
        createdAt: offDay.toISOString(),
      };
      const modeBExpense: MaintenanceRecord = {
        id: 'off_b',
        vehicleId: DEFAULT_VEHICLE_ID,
        category: 'tire_repair',
        expenseGroup: 'tires_wheels',
        subcategory: 'tire_repair',
        date: offDay.toISOString(),
        odometer: 120000,
        amount: 150,
        description: 'لحام كاوتش',
        accountingModeSnapshot: 'detailed',
        createdAt: offDay.toISOString(),
      };

      const settingsAsModeB: AppSettings = { ...DEFAULT_SETTINGS, accountingMode: 'detailed' };
      const settingsAsModeA: AppSettings = { ...DEFAULT_SETTINGS, accountingMode: 'per_km' };

      const summaryUnderB = calculatePeriodSummary({
        trips: [],
        emptyMovements: [],
        fuelRecords: [],
        maintenanceRecords: [modeAExpense, modeBExpense],
        settings: settingsAsModeB,
        startDate: startOfCairoDay(offDay),
        endDate: endOfCairoDay(offDay),
      });
      const summaryUnderA = calculatePeriodSummary({
        trips: [],
        emptyMovements: [],
        fuelRecords: [],
        maintenanceRecords: [modeAExpense, modeBExpense],
        settings: settingsAsModeA,
        startDate: startOfCairoDay(offDay),
        endDate: endOfCairoDay(offDay),
      });

      // Only modeBExpense (150) is deducted in both views; modeAExpense (300) is tracked only!
      expect(summaryUnderB.maintenanceSpending).toBe(450);
      expect(summaryUnderB.totalOperatingExpenses).toBe(150);
      expect(summaryUnderA.totalOperatingExpenses).toBe(150);
    });
  });

  describe('5. Legacy Compatibility, Dexie Migration, Backup/Restore, and Reset', () => {
    it('migrates legacy v1 IndexedDB maintenanceRecords into v2 safely without data loss', async () => {
      const dbName = `DriveProfitV1Upgrade_${Math.random().toString(36).slice(2)}`;
      const v1Db = new Dexie(dbName);
      v1Db.version(1).stores({
        vehicles: 'id, make, model, createdAt',
        trips: 'id, vehicleId, date, platform, createdAt',
        emptyMovements: 'id, tripId, date, createdAt',
        fuelRecords: 'id, vehicleId, date, odometer, fullTank',
        maintenanceRecords: 'id, vehicleId, date, odometer, category, nextServiceDate',
        settings: 'id',
      });
      await v1Db.open();
      await v1Db.table('maintenanceRecords').bulkAdd([
        {
          id: 'legacy_tires',
          vehicleId: DEFAULT_VEHICLE_ID,
          date: '2026-11-10T12:00:00.000Z',
          odometer: 90000,
          category: 'tires',
          amount: 4000,
          description: 'كاوتش قديم',
          createdAt: '2026-11-10T12:00:00.000Z',
        },
        {
          id: 'legacy_other',
          vehicleId: DEFAULT_VEHICLE_ID,
          date: '2026-11-12T12:00:00.000Z',
          odometer: 90200,
          category: 'other',
          amount: 250,
          description: 'مصروف قديم',
          createdAt: '2026-11-12T12:00:00.000Z',
        },
      ]);
      v1Db.close();

      // Open with current DriveProfitDatabase (runs Dexie version 2 upgrade)
      const upgradedDb = new DriveProfitDatabase(dbName);
      await initializeDatabase(upgradedDb);
      const records = await upgradedDb.maintenanceRecords.toArray();
      expect(records).toHaveLength(2);

      const tires = records.find((r) => r.id === 'legacy_tires')!;
      const other = records.find((r) => r.id === 'legacy_other')!;
      expect(tires.category).toBe('tires');
      expect(tires.expenseGroup).toBe('tires_wheels');
      expect(other.expenseGroup).toBe('operating');

      upgradedDb.close();
      await Dexie.delete(dbName);
    });

    it('restores both legacy v1 JSON backups and new expense JSON backups (with custom categories & attachments)', async () => {
      // Legacy backup JSON without expenseGroup/subcategory/customExpenseCategories
      const legacyBackupJson = JSON.stringify({
        app: 'DriveProfit',
        version: 1,
        exportedAt: '2026-11-28T10:00:00.000Z',
        data: {
          vehicles: [],
          trips: [],
          emptyMovements: [],
          fuelRecords: [],
          maintenanceRecords: [
            {
              id: 'm_old_1',
              vehicleId: DEFAULT_VEHICLE_ID,
              date: '2026-11-20T12:00:00.000Z',
              odometer: 88000,
              category: 'engine_oil',
              amount: 1400,
              description: 'زيت موبيل',
              createdAt: '2026-11-20T12:00:00.000Z',
            },
          ],
          settings: [{ ...DEFAULT_SETTINGS }],
        },
      });

      const legacyValidation = validateBackupJson(legacyBackupJson);
      expect(legacyValidation.valid).toBe(true);
      await restoreDatabaseFromBackup(legacyValidation.payload!, testDb);

      const restoredLegacy = await testDb.maintenanceRecords.get('m_old_1');
      expect(restoredLegacy?.expenseGroup).toBe('periodic_maintenance');
      expect(restoredLegacy?.subcategory).toBe('engine_oil');

      // Now add a custom category + modern expense with attachment, export, reset, and restore
      const customCat: CustomExpenseCategory = {
        id: 'cat_special',
        groupId: 'legal_admin',
        label: 'ملصق إلكتروني',
        createdAt: '2026-12-03T10:00:00.000Z',
      };
      const curSettings = (await testDb.settings.get(DEFAULT_SETTINGS_ID))!;
      await testDb.settings.put({ ...curSettings, customExpenseCategories: [customCat] });
      await testDb.maintenanceRecords.put(
        normalizeVehicleExpenseRecord({
          id: 'm_new_1',
          vehicleId: DEFAULT_VEHICLE_ID,
          date: '2026-12-03T12:00:00.000Z',
          odometer: 100000,
          category: customCat.id,
          expenseGroup: 'legal_admin',
          subcategory: customCat.id,
          customCategoryLabel: customCat.label,
          amount: 200,
          description: 'ملصق المرور',
          attachment: {
            name: 'tag.jpg',
            mimeType: 'image/jpeg',
            dataUrl: 'data:image/jpeg;base64,/9j/1234',
          },
          createdAt: '2026-12-03T12:00:00.000Z',
        })
      );

      const exported = await exportDatabaseToJson(testDb);
      const revalidated = validateBackupJson(JSON.stringify(exported));
      expect(revalidated.valid).toBe(true);

      // Simulate fresh DB after data reset
      const resetDbName = `DriveProfitReset_${Math.random().toString(36).slice(2)}`;
      const freshDb = new DriveProfitDatabase(resetDbName);
      await initializeDatabase(freshDb);
      await restoreDatabaseFromBackup(revalidated.payload!, freshDb);

      const restoredSettings = await freshDb.settings.get(DEFAULT_SETTINGS_ID);
      expect(restoredSettings?.customExpenseCategories).toHaveLength(1);
      expect(restoredSettings?.customExpenseCategories?.[0].label).toBe('ملصق إلكتروني');

      const restoredNew = await freshDb.maintenanceRecords.get('m_new_1');
      expect(restoredNew?.attachment?.name).toBe('tag.jpg');
      expect(restoredNew?.customCategoryLabel).toBe('ملصق إلكتروني');
    });
  });

  describe('6. P0 Safe Accounting Mode Transition (Mode A -> Mode B Reset & Rollback)', () => {
    it('deletes all operational tables atomically on confirmed transition while preserving vehicle, settings, custom categories, and license state', async () => {
      const customCat: CustomExpenseCategory = {
        id: 'cat_mode_a_kept',
        groupId: 'operating',
        label: 'رسوم بوابات خاصة',
        createdAt: '2026-12-03T10:00:00.000Z',
      };
      const curVehicle = (await testDb.vehicles.get(DEFAULT_VEHICLE_ID))!;
      const curSettings = (await testDb.settings.get(DEFAULT_SETTINGS_ID))!;

      await testDb.vehicles.put({
        ...curVehicle,
        make: 'Hyundai',
        model: 'Elantra',
        year: 2022,
        accountingMode: 'per_km',
      });
      await testDb.settings.put({
        ...curSettings,
        accountingMode: 'per_km',
        weeklyTarget: 4500,
        commissionRate: 12,
        customExpenseCategories: [customCat],
      });

      await testDb.trips.add(makeTrip({ id: 't_mode_a', accountingModeSnapshot: 'per_km' }));
      await testDb.emptyMovements.add({
        id: 'em_mode_a',
        tripId: 't_mode_a',
        date: '2026-12-03T11:00:00.000Z',
        distance: 15,
        startLocation: 'مدينة نصر',
        destination: 'المعادي',
        createdAt: '2026-12-03T11:00:00.000Z',
      });
      await testDb.fuelRecords.add({
        id: 'f_mode_a',
        vehicleId: DEFAULT_VEHICLE_ID,
        date: '2026-12-03T09:00:00.000Z',
        odometer: 100000,
        fuelType: '92',
        liters: 40,
        pricePerLiter: 17,
        totalCost: 680,
        fullTank: true,
        createdAt: '2026-12-03T09:00:00.000Z',
      });
      await testDb.maintenanceRecords.add(
        normalizeVehicleExpenseRecord({
          id: 'm_mode_a',
          vehicleId: DEFAULT_VEHICLE_ID,
          date: '2026-12-03T12:00:00.000Z',
          odometer: 100050,
          category: 'engine_oil',
          amount: 1200,
          description: 'زيت وضع أ',
          accountingModeSnapshot: 'per_km',
          createdAt: '2026-12-03T12:00:00.000Z',
        })
      );

      // Perform confirmed transition
      const updatedVehicle = {
        ...curVehicle,
        make: 'Hyundai',
        model: 'Elantra',
        year: 2022,
        accountingMode: 'detailed' as const,
      };
      const updatedSettings: AppSettings = {
        ...curSettings,
        accountingMode: 'detailed',
        weeklyTarget: 4500,
        commissionRate: 12,
        customExpenseCategories: [customCat],
      };

      await transitionToDetailedAccountingModeWithReset(
        { nextVehicle: updatedVehicle, nextSettings: updatedSettings },
        testDb
      );

      // Operational stores must all be empty
      expect(await testDb.trips.count()).toBe(0);
      expect(await testDb.emptyMovements.count()).toBe(0);
      expect(await testDb.fuelRecords.count()).toBe(0);
      expect(await testDb.maintenanceRecords.count()).toBe(0);

      // Mode and preserved profile/settings/custom categories must be intact
      const postVehicle = (await testDb.vehicles.get(DEFAULT_VEHICLE_ID))!;
      const postSettings = (await testDb.settings.get(DEFAULT_SETTINGS_ID))!;
      expect(postVehicle.accountingMode).toBe('detailed');
      expect(postVehicle.make).toBe('Hyundai');
      expect(postVehicle.year).toBe(2022);
      expect(postSettings.accountingMode).toBe('detailed');
      expect(postSettings.weeklyTarget).toBe(4500);
      expect(postSettings.commissionRate).toBe(12);
      expect(postSettings.customExpenseCategories).toHaveLength(1);
      expect(postSettings.customExpenseCategories?.[0].id).toBe('cat_mode_a_kept');

      // Fresh Mode B analytics start at zero
      const freshDay = new Date('2026-12-03T12:00:00.000Z');
      const freshSummary = calculatePeriodSummary({
        trips: await testDb.trips.toArray(),
        emptyMovements: await testDb.emptyMovements.toArray(),
        fuelRecords: await testDb.fuelRecords.toArray(),
        maintenanceRecords: await testDb.maintenanceRecords.toArray(),
        settings: postSettings,
        startDate: startOfCairoDay(freshDay),
        endDate: endOfCairoDay(freshDay),
      });
      expect(freshSummary.tripCount).toBe(0);
      expect(freshSummary.totalRevenue).toBe(0);
      expect(freshSummary.netProfit).toBe(0);
      expect(freshSummary.maintenanceSpending).toBe(0);
      expect(freshSummary.fuelSpending).toBe(0);
    });

    it('rolls back atomically if the Dexie transition transaction fails mid-flight (no partial wipe)', async () => {
      const curVehicle = (await testDb.vehicles.get(DEFAULT_VEHICLE_ID))!;
      const curSettings = (await testDb.settings.get(DEFAULT_SETTINGS_ID))!;

      await testDb.trips.add(makeTrip({ id: 't_rollback', accountingModeSnapshot: 'per_km' }));
      await testDb.emptyMovements.add({
        id: 'em_rollback',
        tripId: 't_rollback',
        date: '2026-12-03T11:00:00.000Z',
        distance: 10,
        startLocation: 'أ',
        destination: 'ب',
        createdAt: '2026-12-03T11:00:00.000Z',
      });
      await testDb.fuelRecords.add({
        id: 'f_rollback',
        vehicleId: DEFAULT_VEHICLE_ID,
        date: '2026-12-03T09:00:00.000Z',
        odometer: 99000,
        fuelType: '92',
        liters: 30,
        pricePerLiter: 17,
        totalCost: 510,
        fullTank: true,
        createdAt: '2026-12-03T09:00:00.000Z',
      });
      await testDb.maintenanceRecords.add(
        normalizeVehicleExpenseRecord({
          id: 'm_rollback',
          vehicleId: DEFAULT_VEHICLE_ID,
          date: '2026-12-03T12:00:00.000Z',
          odometer: 99100,
          category: 'car_wash',
          amount: 120,
          description: 'غسيل',
          accountingModeSnapshot: 'per_km',
          createdAt: '2026-12-03T12:00:00.000Z',
        })
      );

      // Fail on the last write step after clearing operational stores inside the rw transaction
      const spy = vi
        .spyOn(testDb.settings, 'put')
        .mockRejectedValueOnce(new Error('Simulated transaction failure'));

      await expect(
        transitionToDetailedAccountingModeWithReset(
          {
            nextVehicle: { ...curVehicle, accountingMode: 'detailed' },
            nextSettings: { ...curSettings, accountingMode: 'detailed' },
          },
          testDb
        )
      ).rejects.toThrow('Simulated transaction failure');

      spy.mockRestore();

      // Every operational table and Mode A setting must remain intact due to transaction rollback
      expect(await testDb.trips.count()).toBe(1);
      expect(await testDb.emptyMovements.count()).toBe(1);
      expect(await testDb.fuelRecords.count()).toBe(1);
      expect(await testDb.maintenanceRecords.count()).toBe(1);
      expect((await testDb.vehicles.get(DEFAULT_VEHICLE_ID))?.accountingMode).toBe('per_km');
      expect((await testDb.settings.get(DEFAULT_SETTINGS_ID))?.accountingMode).toBe('per_km');
    });
  });

  describe('7. P1 Inline Custom Expense Category Resolution & Persistence', () => {
    it('exposes newly created custom categories synchronously for selection and falls back safely if edited after deletion', async () => {
      const customCat: CustomExpenseCategory = {
        id: 'cat_inline_permit',
        groupId: 'operating',
        label: 'تصريح أونلاين',
        createdAt: '2026-12-03T15:00:00.000Z',
      };

      const optionsBefore = getExpenseGroupSubcategories('operating', []);
      const optionsAfter = getExpenseGroupSubcategories('operating', [customCat]);

      expect(optionsBefore.some((item) => item.id === customCat.id)).toBe(false);
      expect(optionsAfter.find((item) => item.id === customCat.id)).toEqual({
        id: 'cat_inline_permit',
        label: 'تصريح أونلاين',
        isCustom: true,
      });

      // Even if the custom category definition is later removed from settings,
      // an existing saved MaintenanceRecord retains its classification via customCategoryLabel.
      const savedRecord = normalizeVehicleExpenseRecord({
        id: 'm_inline_1',
        vehicleId: DEFAULT_VEHICLE_ID,
        date: '2026-12-03T15:05:00.000Z',
        odometer: 155000,
        category: customCat.id,
        expenseGroup: 'operating',
        subcategory: customCat.id,
        customCategoryLabel: customCat.label,
        amount: 777,
        description: 'وصف محفوظ',
        accountingModeSnapshot: 'detailed',
        createdAt: '2026-12-03T15:05:00.000Z',
      });

      const resolvedWithoutList = resolveExpenseClassification(savedRecord, []);
      expect(resolvedWithoutList.groupId).toBe('operating');
      expect(resolvedWithoutList.subcategoryId).toBe('cat_inline_permit');
      expect(resolvedWithoutList.subcategoryLabel).toBe('تصريح أونلاين');
      expect(resolvedWithoutList.isCustom).toBe(true);
    });
  });
});
