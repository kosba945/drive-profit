import Dexie, { type EntityTable } from 'dexie';
import { normalizeVehicleExpenseRecord } from '../utils/vehicleExpenses';
import type {
  AppSettings,
  EmptyMovement,
  FuelRecord,
  MaintenanceRecord,
  Trip,
  Vehicle,
} from '../types/models';

export const DEFAULT_VEHICLE_ID = 'vehicle-w204-c280';
export const DEFAULT_SETTINGS_ID = 'default';

export const DEFAULT_VEHICLE: Vehicle = {
  id: DEFAULT_VEHICLE_ID,
  name: 'Mercedes-Benz C280 W204',
  make: 'Mercedes-Benz',
  model: 'C280',
  generation: 'W204',
  year: 2008,
  fuelType: 'بنزين 95',
  defaultCommission: 10,
  operatingCostPerKm: 6,
  accountingMode: 'per_km',
  createdAt: new Date().toISOString(),
};

export const DEFAULT_SETTINGS: AppSettings = {
  id: DEFAULT_SETTINGS_ID,
  commissionRate: 10,
  operatingCostPerKm: 6,
  fuelPrice: 17,
  fuelConsumption: 11.5,
  accountingMode: 'per_km',
  weeklyTarget: 3500,
  currency: 'EGP',
  profitableThresholdPerKm: 2.5,
  lowProfitThresholdPerKm: 0.5,
  backupReminderDays: 7,
  customExpenseCategories: [],
};

export class DriveProfitDatabase extends Dexie {
  vehicles!: EntityTable<Vehicle, 'id'>;
  trips!: EntityTable<Trip, 'id'>;
  emptyMovements!: EntityTable<EmptyMovement, 'id'>;
  fuelRecords!: EntityTable<FuelRecord, 'id'>;
  maintenanceRecords!: EntityTable<MaintenanceRecord, 'id'>;
  settings!: EntityTable<AppSettings, 'id'>;

  constructor(name = 'DriveProfitDB') {
    super(name);
    this.version(1).stores({
      vehicles: 'id, make, model, createdAt',
      trips: 'id, vehicleId, date, platform, createdAt',
      emptyMovements: 'id, tripId, date, createdAt',
      fuelRecords: 'id, vehicleId, date, odometer, fullTank',
      maintenanceRecords: 'id, vehicleId, date, odometer, category, nextServiceDate',
      settings: 'id',
    });
    this.version(2)
      .stores({
        vehicles: 'id, make, model, createdAt',
        trips: 'id, vehicleId, date, platform, createdAt',
        emptyMovements: 'id, tripId, date, createdAt',
        fuelRecords: 'id, vehicleId, date, odometer, fullTank',
        maintenanceRecords:
          'id, vehicleId, date, odometer, category, expenseGroup, subcategory, nextServiceDate',
        settings: 'id',
      })
      .upgrade(async (tx) => {
        const settingsRow = await tx.table('settings').get(DEFAULT_SETTINGS_ID);
        const customCategories = Array.isArray(settingsRow?.customExpenseCategories)
          ? settingsRow.customExpenseCategories
          : [];
        await tx
          .table('maintenanceRecords')
          .toCollection()
          .modify((record: MaintenanceRecord) => {
            const normalized = normalizeVehicleExpenseRecord(record, customCategories);
            record.expenseGroup = normalized.expenseGroup;
            record.subcategory = normalized.subcategory;
          });
      });
  }
}

export const db = new DriveProfitDatabase();

let initPromise: Promise<void> | null = null;

export async function initializeDatabase(database: DriveProfitDatabase = db): Promise<void> {
  if (database === db && initPromise) {
    return initPromise;
  }

  const run = async () => {
    await database.transaction('rw', database.vehicles, database.settings, async () => {
      const existingVehicle = await database.vehicles.get(DEFAULT_VEHICLE_ID);
      if (!existingVehicle) {
        const count = await database.vehicles.count();
        if (count === 0) {
          await database.vehicles.add({
            ...DEFAULT_VEHICLE,
            createdAt: new Date().toISOString(),
          });
        }
      }

      const existingSettings = await database.settings.get(DEFAULT_SETTINGS_ID);
      if (!existingSettings) {
        await database.settings.add({ ...DEFAULT_SETTINGS });
      }
    });
  };

  if (database === db) {
    initPromise = run();
    return initPromise;
  }
  return run();
}

export function createId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function deleteTripWithMovements(
  tripId: string,
  database: DriveProfitDatabase = db
): Promise<void> {
  await database.transaction('rw', database.trips, database.emptyMovements, async () => {
    await database.emptyMovements.where('tripId').equals(tripId).delete();
    await database.trips.delete(tripId);
  });
}

export async function saveTripWithOptionalEmptyReturn(
  trip: Trip,
  emptyReturnDistance = 0,
  emptyNotes?: string,
  database: DriveProfitDatabase = db
): Promise<void> {
  await database.transaction('rw', database.trips, database.emptyMovements, async () => {
    await database.trips.put(trip);
      if (emptyReturnDistance > 0) {
      const movement: EmptyMovement = {
        id: createId('empty'),
        tripId: trip.id,
        date: trip.date,
        distance: emptyReturnDistance,
        startLocation: trip.destination,
        destination: trip.pickup,
        notes: emptyNotes || 'عودة فاضية من حاسبة المشوار',
        createdAt: new Date().toISOString(),
      };
      await database.emptyMovements.add(movement);
    }
  });
}

export interface ModeBTransitionPayload {
  nextVehicle: Vehicle;
  nextSettings: AppSettings;
}

/**
 * Atomically deletes all operational records (trips, empty movements, fuel logs, vehicle expenses)
 * and transitions vehicle & application settings from Mode A (per_km) to Mode B (detailed)
 * in a single Dexie rw transaction. Preserves license data (localStorage), vehicle profile,
 * essential settings, and custom expense categories. Rolls back cleanly on error.
 */
export async function transitionToDetailedAccountingModeWithReset(
  payload: ModeBTransitionPayload,
  database: DriveProfitDatabase = db
): Promise<void> {
  await database.transaction(
    'rw',
    [
      database.trips,
      database.emptyMovements,
      database.fuelRecords,
      database.maintenanceRecords,
      database.vehicles,
      database.settings,
    ],
    async () => {
      await Promise.all([
        database.trips.clear(),
        database.emptyMovements.clear(),
        database.fuelRecords.clear(),
        database.maintenanceRecords.clear(),
      ]);

      await database.vehicles.put({
        ...payload.nextVehicle,
        accountingMode: 'detailed',
      });

      await database.settings.put({
        ...payload.nextSettings,
        id: DEFAULT_SETTINGS_ID,
        accountingMode: 'detailed',
      });
    }
  );
}
