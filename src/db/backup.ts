import {
  DEFAULT_SETTINGS,
  DEFAULT_SETTINGS_ID,
  DEFAULT_VEHICLE,
  type DriveProfitDatabase,
  db,
} from './database';
import { normalizeVehicleExpenseRecord } from '../utils/vehicleExpenses';
import type { BackupPayload } from '../types/models';

export const BACKUP_SCHEMA_VERSION = 1;

export async function exportDatabaseToJson(database: DriveProfitDatabase = db): Promise<BackupPayload> {
  const [vehicles, trips, emptyMovements, fuelRecords, maintenanceRecords, settings] =
    await Promise.all([
      database.vehicles.toArray(),
      database.trips.toArray(),
      database.emptyMovements.toArray(),
      database.fuelRecords.toArray(),
      database.maintenanceRecords.toArray(),
      database.settings.toArray(),
    ]);

  const now = new Date().toISOString();

  await database.settings.update(DEFAULT_SETTINGS_ID, { lastBackupAt: now });

  return {
    app: 'DriveProfit',
    version: BACKUP_SCHEMA_VERSION,
    exportedAt: now,
    data: {
      vehicles,
      trips,
      emptyMovements,
      fuelRecords,
      maintenanceRecords,
      settings,
    },
  };
}

export interface BackupValidationResult {
  valid: boolean;
  error?: string;
  payload?: BackupPayload;
  summary?: {
    trips: number;
    emptyMovements: number;
    fuelRecords: number;
    maintenanceRecords: number;
    exportedAt: string;
  };
}

export function validateBackupJson(rawText: string): BackupValidationResult {
  try {
    const parsed = JSON.parse(rawText) as Partial<BackupPayload>;
    if (!parsed || typeof parsed !== 'object') {
      return { valid: false, error: 'ملف النسخة الاحتياطية غير صالح.' };
    }
    if (parsed.app !== 'DriveProfit') {
      return { valid: false, error: 'هذا الملف لا يخص تطبيق Drive Profit.' };
    }
    if (typeof parsed.version !== 'number' || parsed.version > BACKUP_SCHEMA_VERSION) {
      return { valid: false, error: 'إصدار ملف النسخة الاحتياطية غير مدعوم.' };
    }
    const data = parsed.data;
    if (
      !data ||
      !Array.isArray(data.vehicles) ||
      !Array.isArray(data.trips) ||
      !Array.isArray(data.emptyMovements) ||
      !Array.isArray(data.fuelRecords) ||
      !Array.isArray(data.maintenanceRecords) ||
      !Array.isArray(data.settings)
    ) {
      return { valid: false, error: 'بنية البيانات داخل الملف تالفة أو ناقصة.' };
    }

    for (const trip of data.trips) {
      if (
        !trip ||
        typeof trip.id !== 'string' ||
        typeof trip.fare !== 'number' ||
        typeof trip.paidDistance !== 'number'
      ) {
        return { valid: false, error: 'توجد بيانات رحلات غير صالحة داخل الملف.' };
      }
    }

    for (const mov of data.emptyMovements) {
      if (!mov || typeof mov.id !== 'string' || typeof mov.tripId !== 'string' || typeof mov.distance !== 'number') {
        return { valid: false, error: 'توجد بيانات حركات فاضية غير صالحة داخل الملف.' };
      }
    }

    for (const fuel of data.fuelRecords) {
      if (!fuel || typeof fuel.id !== 'string' || typeof fuel.liters !== 'number' || typeof fuel.odometer !== 'number') {
        return { valid: false, error: 'توجد بيانات بنزين غير صالحة داخل الملف.' };
      }
    }

    for (const maint of data.maintenanceRecords) {
      if (!maint || typeof maint.id !== 'string' || typeof maint.amount !== 'number') {
        return { valid: false, error: 'توجد بيانات صيانة غير صالحة داخل الملف.' };
      }
    }

    const payload = parsed as BackupPayload;
    return {
      valid: true,
      payload,
      summary: {
        trips: payload.data.trips.length,
        emptyMovements: payload.data.emptyMovements.length,
        fuelRecords: payload.data.fuelRecords.length,
        maintenanceRecords: payload.data.maintenanceRecords.length,
        exportedAt: payload.exportedAt || new Date().toISOString(),
      },
    };
  } catch {
    return { valid: false, error: 'تعذر قراءة الملف. تأكد أنه ملف JSON سليم.' };
  }
}

export async function restoreDatabaseFromBackup(
  payload: BackupPayload,
  database: DriveProfitDatabase = db
): Promise<void> {
  await database.transaction(
    'rw',
    [
      database.vehicles,
      database.trips,
      database.emptyMovements,
      database.fuelRecords,
      database.maintenanceRecords,
      database.settings,
    ],
    async () => {
      await Promise.all([
        database.vehicles.clear(),
        database.trips.clear(),
        database.emptyMovements.clear(),
        database.fuelRecords.clear(),
        database.maintenanceRecords.clear(),
        database.settings.clear(),
      ]);

      const vehicles = payload.data.vehicles.length > 0 ? payload.data.vehicles : [DEFAULT_VEHICLE];
      const settings =
        payload.data.settings.length > 0
          ? payload.data.settings.map((s) => ({
              ...DEFAULT_SETTINGS,
              ...s,
              customExpenseCategories: Array.isArray(s.customExpenseCategories)
                ? s.customExpenseCategories
                : [],
            }))
          : [DEFAULT_SETTINGS];
      const customCategories = settings.flatMap((s) => s.customExpenseCategories ?? []);
      const normalizedExpenses = payload.data.maintenanceRecords.map((rec) =>
        normalizeVehicleExpenseRecord(rec, customCategories)
      );

      await database.vehicles.bulkAdd(vehicles);
      await database.settings.bulkAdd(settings);
      if (payload.data.trips.length > 0) await database.trips.bulkAdd(payload.data.trips);
      if (payload.data.emptyMovements.length > 0) {
        await database.emptyMovements.bulkAdd(payload.data.emptyMovements);
      }
      if (payload.data.fuelRecords.length > 0) {
        await database.fuelRecords.bulkAdd(payload.data.fuelRecords);
      }
      if (normalizedExpenses.length > 0) {
        await database.maintenanceRecords.bulkAdd(normalizedExpenses);
      }
    }
  );
}

export function triggerJsonDownload(payload: BackupPayload): void {
  const datePart = new Date().toISOString().slice(0, 10);
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `drive-profit-backup-${datePart}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
