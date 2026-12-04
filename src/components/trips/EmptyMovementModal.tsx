import React, { useEffect, useState } from 'react';
import { createId, db } from '../../db/database';
import { useAppData } from '../../hooks/useAppData';
import { useToast } from '../../context/ToastContext';
import { resolveTripCostPerKm, round2 } from '../../utils/calculations';
import { formatEGP, toDateTimeLocalValue } from '../../utils/formatters';
import { Modal } from '../ui/Modal';
import { Input } from '../ui/Input';
import { Button } from '../ui/Button';
import type { EmptyMovement, Trip } from '../../types/models';

interface EmptyMovementModalProps {
  open: boolean;
  onClose: () => void;
  trip: Trip;
  editingMovement?: EmptyMovement | null;
}

export const EmptyMovementModal: React.FC<EmptyMovementModalProps> = ({
  open,
  onClose,
  trip,
  editingMovement,
}) => {
  const { settings, fuelAnalytics } = useAppData();
  const { showToast } = useToast();

  const [date, setDate] = useState(toDateTimeLocalValue(trip.date));
  const [distance, setDistance] = useState('');
  const [startLocation, setStartLocation] = useState('');
  const [destination, setDestination] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError('');
    if (editingMovement) {
      setDate(toDateTimeLocalValue(editingMovement.date));
      setDistance(String(editingMovement.distance));
      setStartLocation(editingMovement.startLocation ?? '');
      setDestination(editingMovement.destination ?? '');
      setNotes(editingMovement.notes ?? '');
    } else {
      setDate(toDateTimeLocalValue(trip.date));
      setDistance('');
      setStartLocation(trip.destination);
      setDestination(trip.pickup);
      setNotes('');
    }
  }, [open, editingMovement, trip]);

  const distNum = parseFloat(distance) || 0;
  const costPerKmUsed = resolveTripCostPerKm(trip, {
    actualFuelCostPerKm: fuelAnalytics.actualFuelCostPerKm,
    settings,
  });
  const estimatedCost = round2(distNum * costPerKmUsed);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!Number.isFinite(distNum) || distNum <= 0) {
      setError('يرجى إدخال مسافة فاضية صحيحة أكبر من صفر.');
      return;
    }

    setSubmitting(true);
    try {
      const isoDate = new Date(date).toISOString();
      if (editingMovement) {
        await db.emptyMovements.put({
          ...editingMovement,
          date: isoDate,
          distance: distNum,
          startLocation: startLocation.trim() || undefined,
          destination: destination.trim() || undefined,
          notes: notes.trim() || undefined,
        });
        showToast('تم تعديل الحركة الفاضية بنجاح.');
      } else {
        await db.emptyMovements.add({
          id: createId('empty'),
          tripId: trip.id,
          date: isoDate,
          distance: distNum,
          startLocation: startLocation.trim() || undefined,
          destination: destination.trim() || undefined,
          notes: notes.trim() || undefined,
          createdAt: new Date().toISOString(),
        });
        showToast('تم إضافة الحركة الفاضية وخصم تكلفتها من ربح الرحلة.');
      }
      onClose();
    } catch (err) {
      console.error(err);
      showToast('حدث خطأ أثناء حفظ الحركة الفاضية.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editingMovement ? 'تعديل حركة فاضية' : 'إضافة حركة فاضية'}
      subtitle="الحركة الفاضية لا تحقق إيراداً ولا عمولة، وتُخصم تكلفتها من صافي ربح الرحلة المرتبطة"
      maxWidth="md"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <Input
            label="التاريخ والوقت"
            type="datetime-local"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          <Input
            label="المسافة الفاضية"
            type="number"
            inputMode="decimal"
            step="any"
            min="0"
            suffix="كم"
            placeholder="مثال: 35"
            value={distance}
            onChange={(e) => {
              setDistance(e.target.value);
              setError('');
            }}
            error={error}
          />
          <Input
            label="نقطة البداية (اختياري)"
            type="text"
            placeholder="مثال: الشيخ زايد"
            value={startLocation}
            onChange={(e) => setStartLocation(e.target.value)}
          />
          <Input
            label="الوجهة (اختياري)"
            type="text"
            placeholder="مثال: مدينة نصر"
            value={destination}
            onChange={(e) => setDestination(e.target.value)}
          />
        </div>

        <Input
          label="ملاحظات (اختياري)"
          type="text"
          placeholder="مثال: رجوع فاضي بدون طلبات"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />

        {distNum > 0 && (
          <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-between text-xs">
            <span className="font-semibold text-amber-800 dark:text-amber-200">
              تكلفة الحركة الفاضية ({distNum} كم × {trip.operatingCostSnapshot} ج.م/كم)
            </span>
            <span className="num-tabular text-sm font-extrabold text-rose-600 dark:text-rose-400">
              -{formatEGP(estimatedCost)}
            </span>
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            إلغاء
          </Button>
          <Button type="submit" variant="primary" disabled={submitting}>
            {submitting ? 'جاري الحفظ...' : editingMovement ? 'حفظ التعديل' : 'إضافة الحركة الفاضية'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};
