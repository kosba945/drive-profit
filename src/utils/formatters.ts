import type { RidePlatform, TripRecommendation } from '../types/models';
import { CAIRO_TIME_ZONE, formatCairoDateKey } from './cairoDate';
import { EXPENSE_SUBCATEGORY_LABELS } from './vehicleExpenses';

export { CAIRO_TIME_ZONE, formatCairoDateKey };

export function formatEGP(amount: number, showSign = false): string {
  const num = Number.isFinite(amount) ? amount : 0;
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(Math.abs(num));
  const prefix = num < 0 ? '-' : showSign && num > 0 ? '+' : '';
  return `${prefix}${formatted} ج.م`;
}

export function formatNumber(value: number, maxDecimals = 1): string {
  const num = Number.isFinite(value) ? value : 0;
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxDecimals,
  }).format(num);
}

export function formatKm(km: number): string {
  return `${formatNumber(km, 1)} كم`;
}

export function formatDateEgypt(isoDate: string): string {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return isoDate;
  return new Intl.DateTimeFormat('ar-EG', {
    timeZone: CAIRO_TIME_ZONE,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(d);
}

export function formatDateTimeEgypt(isoDate: string): string {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return isoDate;
  return new Intl.DateTimeFormat('ar-EG', {
    timeZone: CAIRO_TIME_ZONE,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(d);
}

export function formatCairoDateTime(isoDate: string): string {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return isoDate;
  return new Intl.DateTimeFormat('ar-EG', {
    timeZone: 'Africa/Cairo',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  }).format(d);
}

export function formatRemainingTimeArabic(expiresAtIso: string, nowMs = Date.now()): string {
  const targetMs = Date.parse(expiresAtIso);
  if (!Number.isFinite(targetMs)) return '—';
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) return 'منتهي الصلاحية';

  const totalMinutes = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;

  if (days >= 1) {
    return hours > 0 ? `${days} يوم و ${hours} ساعة` : `${days} يوم`;
  }
  if (hours >= 1) {
    return minutes > 0 ? `${hours} ساعة و ${minutes} دقيقة` : `${hours} ساعة`;
  }
  return `${Math.max(1, minutes)} دقيقة`;
}

export function formatShortDayEgypt(isoDate: string): string {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return isoDate;
  return new Intl.DateTimeFormat('ar-EG', {
    timeZone: CAIRO_TIME_ZONE,
    weekday: 'short',
    day: 'numeric',
    month: 'numeric',
  }).format(d);
}

export function formatMonthYearEgypt(isoDate: string): string {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return isoDate;
  return new Intl.DateTimeFormat('ar-EG', {
    timeZone: CAIRO_TIME_ZONE,
    month: 'long',
    year: 'numeric',
  }).format(d);
}

export function formatShortMonthEgypt(isoDate: string): string {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return isoDate;
  return new Intl.DateTimeFormat('ar-EG', {
    timeZone: CAIRO_TIME_ZONE,
    month: 'short',
  }).format(d);
}

export function toDateTimeLocalValue(isoDate?: string): string {
  const d = isoDate ? new Date(isoDate) : new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function toDateInputValue(isoDate?: string): string {
  const d = isoDate ? new Date(isoDate) : new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const MAINTENANCE_CATEGORY_LABELS: Record<string, string> = EXPENSE_SUBCATEGORY_LABELS;

export const PLATFORM_LABELS: Record<RidePlatform, string> = {
  inDrive: 'inDrive',
  Uber: 'Uber',
  Careem: 'Careem',
  DiDi: 'DiDi',
  Private: 'مشوار خاص',
  Other: 'أخرى',
};

export const RECOMMENDATION_META: Record<
  TripRecommendation,
  { label: string; description: string; colorClass: string; bgClass: string; borderClass: string }
> = {
  profitable: {
    label: 'مشوار مربح — يُنصح بقبوله',
    description: 'العائد الصافي لكل كيلومتر ممتاز ويغطي التكلفة بهامش ربح جيد.',
    colorClass: 'text-emerald-600 dark:text-emerald-400',
    bgClass: 'bg-emerald-50 dark:bg-emerald-500/10',
    borderClass: 'border-emerald-300 dark:border-emerald-500/40',
  },
  low_profit: {
    label: 'ربح ضعيف — فكّر قبل القبول',
    description: 'المشوار يحقق ربحاً محدوداً، حاول التفاوض على سعر أعلى إن أمكن.',
    colorClass: 'text-amber-600 dark:text-amber-400',
    bgClass: 'bg-amber-50 dark:bg-amber-500/10',
    borderClass: 'border-amber-300 dark:border-amber-500/40',
  },
  break_even: {
    label: 'نقطة تعادل — بدون ربح فعلي',
    description: 'الأجرة تغطي التكلفة والعمولة فقط دون عائد صافٍ لوقتك.',
    colorClass: 'text-amber-700 dark:text-amber-300',
    bgClass: 'bg-amber-50 dark:bg-amber-500/10',
    borderClass: 'border-amber-300 dark:border-amber-500/40',
  },
  loss: {
    label: 'مشوار خاسر — لا تقبله',
    description: 'التكلفة التشغيلية والعمولة أعلى من الأجرة المعروضة.',
    colorClass: 'text-rose-600 dark:text-rose-400',
    bgClass: 'bg-rose-50 dark:bg-rose-500/10',
    borderClass: 'border-rose-300 dark:border-rose-500/40',
  },
};
