import type {
  CustomExpenseCategory,
  ExpenseBuiltInSubcategory,
  ExpenseGroupId,
  ExpenseRecurrence,
  MaintenanceRecord,
} from '../types/models';

export interface ExpenseGroupMeta {
  id: ExpenseGroupId;
  code: 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
  label: string;
  shortLabel: string;
  description: string;
}

export interface ExpenseSubcategoryMeta {
  id: ExpenseBuiltInSubcategory;
  groupId: ExpenseGroupId;
  label: string;
}

export const EXPENSE_GROUPS: readonly ExpenseGroupMeta[] = [
  {
    id: 'periodic_maintenance',
    code: 'A',
    label: 'الصيانة الدورية',
    shortLabel: 'صيانة دورية',
    description: 'الزيوت والفلاتر والسوائل والبوجيهات والتيل والسيور',
  },
  {
    id: 'repairs',
    code: 'B',
    label: 'الإصلاحات والأعطال',
    shortLabel: 'إصلاحات',
    description: 'المحرك والفتيس والعفشة والكهرباء والتكييف والسمكرة',
  },
  {
    id: 'tires_wheels',
    code: 'C',
    label: 'الإطارات والكاوتش',
    shortLabel: 'إطارات',
    description: 'شراء وإصلاح الكاوتش والترصيص والزوايا والجنوط',
  },
  {
    id: 'cleaning_care',
    code: 'D',
    label: 'النظافة والعناية',
    shortLabel: 'نظافة وعناية',
    description: 'الغسيل الخارجي والداخلي والتلميع وتنظيف المحرك والفرش',
  },
  {
    id: 'legal_admin',
    code: 'E',
    label: 'التراخيص والأوراق القانونية',
    shortLabel: 'تراخيص وقانونية',
    description: 'تجديد الرخصة والتأمين والفحص الفني والمخالفات والرسوم',
  },
  {
    id: 'operating',
    code: 'F',
    label: 'مصاريف التشغيل',
    shortLabel: 'مصاريف تشغيل',
    description: 'الركنة والجراج والكارتة ورسوم الطرق والاشتراكات',
  },
] as const;

export const EXPENSE_SUBCATEGORIES: readonly ExpenseSubcategoryMeta[] = [
  // A. Periodic Maintenance
  { id: 'engine_oil', groupId: 'periodic_maintenance', label: 'زيت المحرك' },
  { id: 'oil_filter', groupId: 'periodic_maintenance', label: 'فلتر الزيت' },
  { id: 'air_filter', groupId: 'periodic_maintenance', label: 'فلتر الهواء' },
  { id: 'cabin_filter', groupId: 'periodic_maintenance', label: 'فلتر التكييف (المقصورة)' },
  { id: 'fuel_filter', groupId: 'periodic_maintenance', label: 'فلتر البنزين' },
  { id: 'transmission_oil', groupId: 'periodic_maintenance', label: 'زيت الفتيس' },
  { id: 'brake_fluid', groupId: 'periodic_maintenance', label: 'زيت الفرامل' },
  { id: 'coolant', groupId: 'periodic_maintenance', label: 'مياه التبريد (الردياتير)' },
  { id: 'spark_plugs', groupId: 'periodic_maintenance', label: 'بوجيهات' },
  { id: 'brake_pads', groupId: 'periodic_maintenance', label: 'تيل وطنابير الفرامل' },
  { id: 'belts_hoses', groupId: 'periodic_maintenance', label: 'سيور وخراطيم' },

  // B. Repairs
  { id: 'engine_repairs', groupId: 'repairs', label: 'إصلاحات المحرك' },
  { id: 'transmission', groupId: 'repairs', label: 'إصلاحات الفتيس' },
  { id: 'suspension', groupId: 'repairs', label: 'عفشة ومساعدين' },
  { id: 'brakes', groupId: 'repairs', label: 'إصلاحات الفرامل' },
  { id: 'electrical', groupId: 'repairs', label: 'كهرباء السيارة' },
  { id: 'battery', groupId: 'repairs', label: 'بطارية' },
  { id: 'air_conditioning', groupId: 'repairs', label: 'تكييف السيارة' },
  { id: 'cooling_system', groupId: 'repairs', label: 'دورة التبريد والردياتير' },
  { id: 'clutch', groupId: 'repairs', label: 'طقم دبرياج' },
  { id: 'bodywork_paint', groupId: 'repairs', label: 'سمكرة ودهان' },

  // C. Tires and Wheels
  { id: 'tire_purchase', groupId: 'tires_wheels', label: 'شراء إطارات (كاوتش)' },
  { id: 'tire_repair', groupId: 'tires_wheels', label: 'إصلاح ولحام كاوتش' },
  { id: 'wheel_balancing', groupId: 'tires_wheels', label: 'ترصيص عجل' },
  { id: 'wheel_alignment', groupId: 'tires_wheels', label: 'ضبط زوايا' },
  { id: 'rim_repair', groupId: 'tires_wheels', label: 'إصلاح جنوط' },
  { id: 'spare_tire', groupId: 'tires_wheels', label: 'إطار احتياطي (استبن)' },

  // D. Cleaning and Care
  { id: 'car_wash', groupId: 'cleaning_care', label: 'غسيل خارجي للسيارة' },
  { id: 'interior_cleaning', groupId: 'cleaning_care', label: 'تنظيف داخلي' },
  { id: 'polishing', groupId: 'cleaning_care', label: 'بوليش وتلميع' },
  { id: 'engine_cleaning', groupId: 'cleaning_care', label: 'غسيل وتنظيف المحرك' },
  { id: 'upholstery_cleaning', groupId: 'cleaning_care', label: 'تنظيف الفرش والصالون' },

  // E. Legal and Administrative
  { id: 'license_renewal', groupId: 'legal_admin', label: 'تجديد الرخصة' },
  { id: 'insurance', groupId: 'legal_admin', label: 'تأمين السيارة' },
  { id: 'technical_inspection', groupId: 'legal_admin', label: 'فحص فني' },
  { id: 'traffic_fines', groupId: 'legal_admin', label: 'مخالفات مرورية' },
  { id: 'government_fees', groupId: 'legal_admin', label: 'رسوم وضرائب حكومية' },

  // F. Operating Expenses
  { id: 'parking', groupId: 'operating', label: 'ركنة ومواقف' },
  { id: 'garage', groupId: 'operating', label: 'جراج' },
  { id: 'tolls', groupId: 'operating', label: 'كارتة وبوابات' },
  { id: 'road_fees', groupId: 'operating', label: 'رسوم طرق' },
  { id: 'subscriptions', groupId: 'operating', label: 'اشتراكات' },
  { id: 'other_operating', groupId: 'operating', label: 'مصاريف تشغيل أخرى' },
] as const;

export const EXPENSE_GROUP_LABELS: Record<ExpenseGroupId, string> = Object.fromEntries(
  EXPENSE_GROUPS.map((g) => [g.id, g.label])
) as Record<ExpenseGroupId, string>;

export const EXPENSE_SUBCATEGORY_LABELS: Record<string, string> = {
  ...Object.fromEntries(EXPENSE_SUBCATEGORIES.map((s) => [s.id, s.label])),
  // Legacy aliases preserved for backward compatibility
  tires: 'إطارات (كاوتش)',
  other: 'صيانة / مصاريف أخرى',
};

const SUBCATEGORY_GROUP_MAP = new Map<string, ExpenseGroupId>([
  ...EXPENSE_SUBCATEGORIES.map((s): [string, ExpenseGroupId] => [s.id, s.groupId]),
  ['tires', 'tires_wheels'],
  ['other', 'operating'],
]);

const VALID_GROUP_IDS = new Set<ExpenseGroupId>(EXPENSE_GROUPS.map((g) => g.id));

export function isValidExpenseGroupId(value: unknown): value is ExpenseGroupId {
  return typeof value === 'string' && VALID_GROUP_IDS.has(value as ExpenseGroupId);
}

/**
 * Resolves the canonical group, subcategory, and Arabic labels for any expense record
 * (built-in, custom, or legacy MaintenanceRecord).
 */
export function resolveExpenseClassification(
  record: Pick<
    MaintenanceRecord,
    'category' | 'expenseGroup' | 'subcategory' | 'customCategoryLabel'
  >,
  customCategories: CustomExpenseCategory[] = []
): {
  groupId: ExpenseGroupId;
  groupLabel: string;
  subcategoryId: string;
  subcategoryLabel: string;
  isCustom: boolean;
} {
  const candidateSub = String(record.subcategory || record.category || 'other_operating');
  const customMatch = customCategories.find((c) => c.id === candidateSub || c.id === record.category);

  let groupId: ExpenseGroupId;
  if (isValidExpenseGroupId(record.expenseGroup)) {
    groupId = record.expenseGroup;
  } else if (customMatch) {
    groupId = customMatch.groupId;
  } else {
    groupId = SUBCATEGORY_GROUP_MAP.get(candidateSub) ?? 'operating';
  }

  if (customMatch || record.customCategoryLabel) {
    const label = customMatch?.label || record.customCategoryLabel || 'فئة مخصصة';
    return {
      groupId,
      groupLabel: EXPENSE_GROUP_LABELS[groupId],
      subcategoryId: customMatch?.id ?? candidateSub,
      subcategoryLabel: label,
      isCustom: true,
    };
  }

  const builtInLabel = EXPENSE_SUBCATEGORY_LABELS[candidateSub];
  if (builtInLabel) {
    return {
      groupId,
      groupLabel: EXPENSE_GROUP_LABELS[groupId],
      subcategoryId: candidateSub,
      subcategoryLabel: builtInLabel,
      isCustom: false,
    };
  }

  return {
    groupId,
    groupLabel: EXPENSE_GROUP_LABELS[groupId],
    subcategoryId: 'other_operating',
    subcategoryLabel: EXPENSE_SUBCATEGORY_LABELS.other_operating,
    isCustom: false,
  };
}

/**
 * Safely migrates/normalizes a legacy or new MaintenanceRecord without dropping data.
 */
export function normalizeVehicleExpenseRecord(
  record: MaintenanceRecord,
  customCategories: CustomExpenseCategory[] = []
): MaintenanceRecord {
  const classification = resolveExpenseClassification(record, customCategories);
  const amount = Number.isFinite(Number(record.amount)) ? Math.max(0, Number(record.amount)) : 0;
  const odometer = Number.isFinite(Number(record.odometer))
    ? Math.max(0, Number(record.odometer))
    : 0;

  return {
    ...record,
    category: record.category || classification.subcategoryId,
    expenseGroup: classification.groupId,
    subcategory: record.subcategory || classification.subcategoryId,
    customCategoryLabel:
      record.customCategoryLabel ??
      (classification.isCustom ? classification.subcategoryLabel : undefined),
    amount,
    odometer,
    description: typeof record.description === 'string' ? record.description : '',
  };
}

export function getExpenseGroupSubcategories(
  groupId: ExpenseGroupId,
  customCategories: CustomExpenseCategory[] = []
): Array<{ id: string; label: string; isCustom: boolean }> {
  const builtIn = EXPENSE_SUBCATEGORIES.filter((s) => s.groupId === groupId).map((s) => ({
    id: s.id,
    label: s.label,
    isCustom: false,
  }));
  const custom = customCategories
    .filter((c) => c.groupId === groupId)
    .map((c) => ({
      id: c.id,
      label: c.label,
      isCustom: true,
    }));
  return [...builtIn, ...custom];
}

/**
 * Computes recurring next service date and/or odometer from an expense's recurrence config.
 */
export function computeRecurringExpenseTargets(params: {
  dateIso: string;
  odometer: number;
  recurrence?: ExpenseRecurrence;
}): { nextServiceDate?: string; nextServiceOdometer?: number } {
  const { dateIso, odometer, recurrence } = params;
  if (!recurrence?.enabled) return {};

  let nextServiceDate: string | undefined;
  let nextServiceOdometer: number | undefined;

  if (recurrence.intervalMonths && recurrence.intervalMonths > 0) {
    const base = new Date(dateIso);
    if (!Number.isNaN(base.getTime())) {
      base.setMonth(base.getMonth() + Math.round(recurrence.intervalMonths));
      nextServiceDate = base.toISOString();
    }
  }

  if (recurrence.intervalKm && recurrence.intervalKm > 0 && Number.isFinite(odometer) && odometer >= 0) {
    nextServiceOdometer = Math.round(odometer + recurrence.intervalKm);
  }

  return { nextServiceDate, nextServiceOdometer };
}

/**
 * Returns Arabic display label for any expense/maintenance record.
 */
export function getExpenseCategoryLabel(
  record: Pick<
    MaintenanceRecord,
    'category' | 'expenseGroup' | 'subcategory' | 'customCategoryLabel'
  >,
  customCategories: CustomExpenseCategory[] = []
): string {
  return resolveExpenseClassification(record, customCategories).subcategoryLabel;
}
