export type AccountingMode = 'per_km' | 'detailed';

export type MaintenanceCategory =
  | 'engine_oil'
  | 'oil_filter'
  | 'air_filter'
  | 'fuel_filter'
  | 'tires'
  | 'brakes'
  | 'suspension'
  | 'transmission'
  | 'engine_repairs'
  | 'other';

export type RidePlatform = 'inDrive' | 'Uber' | 'Careem' | 'DiDi' | 'Private' | 'Other';

export type TripRecommendation = 'profitable' | 'low_profit' | 'break_even' | 'loss';

export interface Vehicle {
  id: string;
  name: string;
  make: string;
  model: string;
  generation: string;
  year: number;
  fuelType: string;
  defaultCommission: number;
  operatingCostPerKm: number;
  accountingMode: AccountingMode;
  createdAt: string;
}

export interface Trip {
  id: string;
  vehicleId: string;
  date: string; // ISO string
  platform: RidePlatform;
  pickup: string;
  destination: string;
  fare: number;
  paidDistance: number;
  commissionRateSnapshot: number;
  operatingCostSnapshot: number;
  accountingModeSnapshot: AccountingMode;
  fuelPriceSnapshot: number;
  fuelConsumptionSnapshot: number;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface EmptyMovement {
  id: string;
  tripId: string;
  date: string; // ISO string
  distance: number;
  startLocation?: string;
  destination?: string;
  notes?: string;
  createdAt: string;
}

export interface FuelRecord {
  id: string;
  vehicleId: string;
  date: string; // ISO string
  odometer: number;
  fuelType: string;
  liters: number;
  pricePerLiter: number;
  totalCost: number;
  fullTank: boolean;
  notes?: string;
  createdAt: string;
}

export interface MaintenanceRecord {
  id: string;
  vehicleId: string;
  date: string; // ISO string
  odometer: number;
  category: MaintenanceCategory;
  amount: number;
  description: string;
  serviceProvider?: string;
  nextServiceDate?: string;
  nextServiceOdometer?: number;
  completed?: boolean;
  completedAt?: string;
  createdAt: string;
}

export interface AppSettings {
  id: string; // singleton 'default'
  commissionRate: number;
  operatingCostPerKm: number;
  fuelPrice: number;
  fuelConsumption: number; // L / 100 KM
  accountingMode: AccountingMode;
  weeklyTarget: number;
  currency: string;
  profitableThresholdPerKm: number;
  lowProfitThresholdPerKm: number;
  lastBackupAt?: string;
  backupReminderDays: number;
}

export interface CalculatorInput {
  fare: number;
  paidDistance: number;
  emptyReturnDistance: number;
  additionalEmptyDistance: number;
  commissionRate: number;
  operatingCostPerKm: number;
}

export interface CalculatorResult {
  grossFare: number;
  commission: number;
  netRevenueAfterCommission: number;
  paidDistance: number;
  emptyDistance: number;
  totalDistance: number;
  estimatedOperatingCost: number;
  expectedNetProfit: number;
  profitPerKm: number;
  profitMargin: number;
  recommendation: TripRecommendation;
}

export interface TripFinancialBreakdown {
  trip: Trip;
  emptyMovements: EmptyMovement[];
  grossFare: number;
  commission: number;
  netRevenue: number;
  paidDistance: number;
  emptyDistance: number;
  totalDistance: number;
  paidOperatingCost: number;
  emptyOperatingCost: number;
  totalOperatingCost: number;
  initialProfit: number;
  finalProfit: number;
  profitPerKm: number;
  profitMargin: number;
  costPerKmUsed: number;
  accountingMode: AccountingMode;
}

export interface FuelConsumptionPoint {
  id: string;
  date: string;
  odometer: number;
  distanceTraveled: number;
  litersUsed: number;
  consumptionPer100Km: number;
  costPerKm: number;
  pricePerLiter: number;
}

export interface FuelAnalytics {
  averageConsumptionPer100Km: number | null;
  actualFuelCostPerKm: number | null;
  totalLiters: number;
  totalSpending: number;
  monthlySpending: number;
  latestOdometer: number | null;
  latestPricePerLiter: number | null;
  fullToFullPoints: FuelConsumptionPoint[];
}

export interface MaintenanceReminder {
  record: MaintenanceRecord;
  status: 'overdue' | 'upcoming' | 'ok';
  daysRemaining: number | null;
  kmRemaining: number | null;
}

export interface PeriodSummary {
  totalRevenue: number;
  totalCommission: number;
  totalOperatingExpenses: number;
  netProfit: number;
  paidDistance: number;
  emptyDistance: number;
  totalDistance: number;
  tripCount: number;
  emptyMovementCount: number;
  averageTripFare: number;
  averageProfitPerTrip: number;
  averageProfitPerKm: number;
  fuelSpending: number;
  maintenanceSpending: number;
  accountingMode: AccountingMode;
}

export interface BackupPayload {
  app: 'DriveProfit';
  version: number;
  exportedAt: string;
  data: {
    vehicles: Vehicle[];
    trips: Trip[];
    emptyMovements: EmptyMovement[];
    fuelRecords: FuelRecord[];
    maintenanceRecords: MaintenanceRecord[];
    settings: AppSettings[];
  };
}
