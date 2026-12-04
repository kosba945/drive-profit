import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  DEFAULT_SETTINGS,
  DEFAULT_SETTINGS_ID,
  DEFAULT_VEHICLE,
  DEFAULT_VEHICLE_ID,
  db,
  initializeDatabase,
} from '../db/database';
import {
  calculateFuelAnalytics,
  calculateMaintenanceReminders,
  calculateVehicleExpenseAnalytics,
} from '../utils/calculations';
import type {
  AppSettings,
  EmptyMovement,
  FuelRecord,
  MaintenanceRecord,
  Trip,
  Vehicle,
} from '../types/models';

export function useAppData() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let mounted = true;
    initializeDatabase()
      .then(() => {
        if (mounted) setReady(true);
      })
      .catch((err) => {
        console.error('Database initialization error:', err);
        if (mounted) setReady(true);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const vehicles = useLiveQuery(() => db.vehicles.toArray(), [], [] as Vehicle[]);
  const settingsRecord = useLiveQuery(
    () => db.settings.get(DEFAULT_SETTINGS_ID).then((rec) => rec ?? DEFAULT_SETTINGS),
    [],
    undefined
  );
  const trips = useLiveQuery(
    () => db.trips.orderBy('date').reverse().toArray(),
    [],
    [] as Trip[]
  );
  const emptyMovements = useLiveQuery(
    () => db.emptyMovements.orderBy('date').reverse().toArray(),
    [],
    [] as EmptyMovement[]
  );
  const fuelRecordsQuery = useLiveQuery(
    () => db.fuelRecords.orderBy('date').reverse().toArray(),
    [],
    undefined
  );
  const maintenanceRecords = useLiveQuery(
    () => db.maintenanceRecords.orderBy('date').reverse().toArray(),
    [],
    [] as MaintenanceRecord[]
  );

  const hydrated =
    ready && settingsRecord !== undefined && fuelRecordsQuery !== undefined;

  const vehicle: Vehicle = useMemo(() => {
    return vehicles.find((v) => v.id === DEFAULT_VEHICLE_ID) ?? vehicles[0] ?? DEFAULT_VEHICLE;
  }, [vehicles]);

  const settings: AppSettings = useMemo(() => {
    return settingsRecord ?? DEFAULT_SETTINGS;
  }, [settingsRecord]);

  const fuelRecords: FuelRecord[] = useMemo(() => {
    return fuelRecordsQuery ?? [];
  }, [fuelRecordsQuery]);

  const fuelAnalytics = useMemo(() => calculateFuelAnalytics(fuelRecords), [fuelRecords]);

  const latestOdometer = useMemo(() => {
    const fuelOdo = fuelAnalytics.latestOdometer ?? 0;
    const maintOdo = maintenanceRecords.reduce((max, r) => Math.max(max, r.odometer || 0), 0);
    const maxOdo = Math.max(fuelOdo, maintOdo);
    return maxOdo > 0 ? maxOdo : null;
  }, [fuelAnalytics.latestOdometer, maintenanceRecords]);

  const maintenanceReminders = useMemo(
    () => calculateMaintenanceReminders(maintenanceRecords, latestOdometer),
    [maintenanceRecords, latestOdometer]
  );

  const customExpenseCategories = useMemo(
    () => settings.customExpenseCategories ?? [],
    [settings.customExpenseCategories]
  );

  const expenseAnalytics = useMemo(
    () =>
      calculateVehicleExpenseAnalytics({
        expenses: maintenanceRecords,
        fuelRecords,
        trips,
        emptyMovements,
        customCategories: customExpenseCategories,
      }),
    [maintenanceRecords, fuelRecords, trips, emptyMovements, customExpenseCategories]
  );

  const movementsByTripId = useMemo(() => {
    const map = new Map<string, EmptyMovement[]>();
    for (const mov of emptyMovements) {
      const list = map.get(mov.tripId) ?? [];
      list.push(mov);
      map.set(mov.tripId, list);
    }
    return map;
  }, [emptyMovements]);

  return {
    ready,
    hydrated,
    vehicle,
    settings,
    trips,
    emptyMovements,
    movementsByTripId,
    fuelRecords,
    maintenanceRecords,
    fuelAnalytics,
    expenseAnalytics,
    customExpenseCategories,
    latestOdometer,
    maintenanceReminders,
  };
}
