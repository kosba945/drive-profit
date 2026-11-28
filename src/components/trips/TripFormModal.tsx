import React, { useEffect, useMemo, useState } from 'react';
import { createId, db, saveTripWithOptionalEmptyReturn } from '../../db/database';
import { useAppData } from '../../hooks/useAppData';
import { useToast } from '../../context/ToastContext';
import { calculateTripOffer } from '../../utils/calculations';
import { formatEGP, formatKm, PLATFORM_LABELS, toDateTimeLocalValue } from '../../utils/formatters';
import { Modal } from '../ui/Modal';
import { Input, Select } from '../ui/Input';
import { Button } from '../ui/Button';
import type { RidePlatform, Trip } from '../../types/models';

interface TripFormModalProps {
  open: boolean;
  onClose: () => void;
  editingTrip?: Trip | null;
  initialValues?: {
    fare?: number;
    paidDistance?: number;
    emptyReturnDistance?: number;
    commissionRate?: number;
    operatingCostPerKm?: number;
  };
  onSaved?: (tripId: string) => void;
}

const PLATFORMS: RidePlatform[] = ['inDrive', 'Uber', 'Careem', 'DiDi', 'Private', 'Other'];

export const TripFormModal: React.FC<TripFormModalProps> = ({
  open,
  onClose,
  editingTrip,
  initialValues,
  onSaved,
}) => {
  const { vehicle, settings, fuelAnalytics } = useAppData();
  const { showToast } = useToast();

  const [date, setDate] = useState(toDateTimeLocalValue());
  const [platform, setPlatform] = useState<RidePlatform>('inDrive');
  const [pickup, setPickup] = useState('');
  const [destination, setDestination] = useState('');
  const [fare, setFare] = useState('');
  const [paidDistance, setPaidDistance] = useState('');
  const [emptyReturnDistance, setEmptyReturnDistance] = useState('0');
  const [notes, setNotes] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    if (editingTrip) {
      setDate(toDateTimeLocalValue(editingTrip.date));
      setPlatform(editingTrip.platform);
      setPickup(editingTrip.pickup);
      setDestination(editingTrip.destination);
      setFare(String(editingTrip.fare));
      setPaidDistance(String(editingTrip.paidDistance));
      setEmptyReturnDistance('0');
      setNotes(editingTrip.notes ?? '');
    } else {
      setDate(toDateTimeLocalValue());
      setPlatform('inDrive');
      setPickup('');
      setDestination('');
      setFare(initialValues?.fare ? String(initialValues.fare) : '');
      setPaidDistance(initialValues?.paidDistance ? String(initialValues.paidDistance) : '');
      setEmptyReturnDistance(
        initialValues?.emptyReturnDistance ? String(initialValues.emptyReturnDistance) : '0'
      );
      setNotes('');
    }
  }, [open, editingTrip, initialValues]);

  const effectiveCommission = editingTrip
    ? editingTrip.commissionRateSnapshot
    : initialValues?.commissionRate ?? settings.commissionRate;

  const effectiveOperatingCost = editingTrip
    ? editingTrip.operatingCostSnapshot
    : initialValues?.operatingCostPerKm ?? settings.operatingCostPerKm;

  const preview = useMemo(
    () =>
      calculateTripOffer({
        fare: parseFloat(fare) || 0,
        paidDistance: parseFloat(paidDistance) || 0,
        emptyReturnDistance: editingTrip ? 0 : parseFloat(emptyReturnDistance) || 0,
        additionalEmptyDistance: 0,
        commissionRate: effectiveCommission,
        operatingCostPerKm: effectiveOperatingCost,
      }),
    [fare, paidDistance, emptyReturnDistance, editingTrip, effectiveCommission, effectiveOperatingCost]
  );

  const validate = (): boolean => {
    const next: Record<string, string> = {};
    if (!date) next.date = 'يرجى تحديد تاريخ ووقت الرحلة.';
    if (!pickup.trim()) next.pickup = 'يرجى إدخال نقطة الانطلاق.';
    if (!destination.trim()) next.destination = 'يرجى إدخال الوجهة.';
    const fareNum = parseFloat(fare);
    if (!Number.isFinite(fareNum) || fareNum <= 0) next.fare = 'أدخل قيمة أجرة صحيحة أكبر من صفر.';
    const distNum = parseFloat(paidDistance);
    if (!Number.isFinite(distNum) || distNum <= 0) {
      next.paidDistance = 'أدخل مسافة مدفوعة صحيحة أكبر من صفر.';
    }
    const emptyNum = parseFloat(emptyReturnDistance);
    if (!editingTrip && (!Number.isFinite(emptyNum) || emptyNum < 0)) {
      next.emptyReturnDistance = 'أدخل مسافة عودة صالحة (0 أو أكثر).';
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !validate()) return;
    setSubmitting(true);

    try {
      const now = new Date().toISOString();
      const isoDate = new Date(date).toISOString();
      const fareNum = parseFloat(fare);
      const distNum = parseFloat(paidDistance);
      const emptyNum = editingTrip ? 0 : Math.max(0, parseFloat(emptyReturnDistance) || 0);

      if (editingTrip) {
        const updated: Trip = {
          ...editingTrip,
          date: isoDate,
          platform,
          pickup: pickup.trim(),
          destination: destination.trim(),
          fare: fareNum,
          paidDistance: distNum,
          notes: notes.trim() || undefined,
          updatedAt: now,
        };
        await db.trips.put(updated);
        showToast('تم تحديث بيانات الرحلة بنجاح.');
        onSaved?.(updated.id);
      } else {
        const newTrip: Trip = {
          id: createId('trip'),
          vehicleId: vehicle.id,
          date: isoDate,
          platform,
          pickup: pickup.trim(),
          destination: destination.trim(),
          fare: fareNum,
          paidDistance: distNum,
          commissionRateSnapshot: effectiveCommission,
          operatingCostSnapshot: effectiveOperatingCost,
          accountingModeSnapshot: settings.accountingMode,
          fuelPriceSnapshot: fuelAnalytics.latestPricePerLiter ?? settings.fuelPrice,
          fuelConsumptionSnapshot:
            fuelAnalytics.averageConsumptionPer100Km ?? settings.fuelConsumption,
          notes: notes.trim() || undefined,
          createdAt: now,
          updatedAt: now,
        };
        await saveTripWithOptionalEmptyReturn(newTrip, emptyNum);
        showToast(
          emptyNum > 0
            ? 'تم حفظ الرحلة مع ربط حركة العودة الفاضية بنجاح.'
            : 'تم حفظ الرحلة المدفوعة بنجاح.'
        );
        onSaved?.(newTrip.id);
      }
      onClose();
    } catch (err) {
      console.error(err);
      showToast('حدث خطأ أثناء حفظ الرحلة. حاول مرة أخرى.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editingTrip ? 'تعديل الرحلة' : 'إضافة رحلة مدفوعة'}
      subtitle={`عمولة ${effectiveCommission}% • تكلفة ${effectiveOperatingCost} ج.م/كم (تُحفظ كلقطة ثابتة للرحلة)`}
      maxWidth="lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <Input
            label="التاريخ والوقت"
            type="datetime-local"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            error={errors.date}
          />
          <Select
            label="المنصة"
            value={platform}
            onChange={(e) => setPlatform(e.target.value as RidePlatform)}
          >
            {PLATFORMS.map((p) => (
              <option key={p} value={p}>
                {PLATFORM_LABELS[p]}
              </option>
            ))}
          </Select>
          <Input
            label="نقطة الانطلاق"
            type="text"
            placeholder="مثال: مدينة نصر"
            value={pickup}
            onChange={(e) => setPickup(e.target.value)}
            error={errors.pickup}
          />
          <Input
            label="الوجهة"
            type="text"
            placeholder="مثال: الشيخ زايد"
            value={destination}
            onChange={(e) => setDestination(e.target.value)}
            error={errors.destination}
          />
          <Input
            label="إجمالي الأجرة"
            type="number"
            inputMode="decimal"
            step="any"
            min="0"
            suffix="ج.م"
            placeholder="350"
            value={fare}
            onChange={(e) => setFare(e.target.value)}
            error={errors.fare}
          />
          <Input
            label="المسافة المدفوعة"
            type="number"
            inputMode="decimal"
            step="any"
            min="0"
            suffix="كم"
            placeholder="35"
            value={paidDistance}
            onChange={(e) => setPaidDistance(e.target.value)}
            error={errors.paidDistance}
          />
        </div>

        {!editingTrip && (
          <Input
            label="عودة فاضية مرتبطة (اختياري)"
            type="number"
            inputMode="decimal"
            step="any"
            min="0"
            suffix="كم"
            hint="يمكنك تركها 0 وإضافة حركات فاضية لاحقاً من صفحة تفاصيل الرحلة."
            value={emptyReturnDistance}
            onChange={(e) => setEmptyReturnDistance(e.target.value)}
            error={errors.emptyReturnDistance}
          />
        )}

        <div>
          <label className="block text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1.5">
            ملاحظات (اختياري)
          </label>
          <textarea
            rows={2}
            placeholder="مثال: طريق سريع، زحمة، انتظار..."
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full rounded-xl bg-slate-50 dark:bg-navy-950/80 border border-slate-300 dark:border-navy-700 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/20"
          />
        </div>

        {/* Live Financial Preview */}
        {preview.grossFare > 0 && preview.paidDistance > 0 && (
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-navy-950/80 border border-slate-200 dark:border-navy-800 space-y-2">
            <div className="text-xs font-bold text-slate-500 dark:text-slate-400">
              معاينة مالية فورية
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div>
                <div className="text-slate-500 dark:text-slate-400">العمولة</div>
                <div className="num-tabular font-bold text-amber-600 dark:text-amber-400">
                  -{formatEGP(preview.commission)}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">تكلفة التشغيل</div>
                <div className="num-tabular font-bold text-rose-600 dark:text-rose-400">
                  -{formatEGP(preview.estimatedOperatingCost)}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">إجمالي المسافة</div>
                <div className="num-tabular font-bold text-slate-900 dark:text-white">
                  {formatKm(preview.totalDistance)}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">صافي الربح</div>
                <div
                  className={`num-tabular font-extrabold ${
                    preview.expectedNetProfit >= 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {formatEGP(preview.expectedNetProfit, true)}
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            إلغاء
          </Button>
          <Button type="submit" variant="emerald" disabled={submitting}>
            {submitting ? 'جاري الحفظ...' : editingTrip ? 'حفظ التعديلات' : 'حفظ الرحلة'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};
