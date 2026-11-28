import React, { useEffect, useState } from 'react';
import { createId, db } from '../../db/database';
import { useAppData } from '../../hooks/useAppData';
import { useToast } from '../../context/ToastContext';
import { round2 } from '../../utils/calculations';
import { formatEGP, toDateTimeLocalValue } from '../../utils/formatters';
import { Modal } from '../ui/Modal';
import { Input, Select } from '../ui/Input';
import { Button } from '../ui/Button';
import type { FuelRecord } from '../../types/models';

interface FuelFormModalProps {
  open: boolean;
  onClose: () => void;
  editingRecord?: FuelRecord | null;
}

const FUEL_TYPES = ['بنزين 95', 'بنزين 92', 'بنزين 80', 'سولار', 'غاز طبيعي'];

export const FuelFormModal: React.FC<FuelFormModalProps> = ({ open, onClose, editingRecord }) => {
  const { vehicle, settings, latestOdometer } = useAppData();
  const { showToast } = useToast();

  const [date, setDate] = useState(toDateTimeLocalValue());
  const [odometer, setOdometer] = useState('');
  const [fuelType, setFuelType] = useState(vehicle.fuelType || 'بنزين 95');
  const [liters, setLiters] = useState('');
  const [pricePerLiter, setPricePerLiter] = useState(String(settings.fuelPrice));
  const [fullTank, setFullTank] = useState(true);
  const [notes, setNotes] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    if (editingRecord) {
      setDate(toDateTimeLocalValue(editingRecord.date));
      setOdometer(String(editingRecord.odometer));
      setFuelType(editingRecord.fuelType);
      setLiters(String(editingRecord.liters));
      setPricePerLiter(String(editingRecord.pricePerLiter));
      setFullTank(editingRecord.fullTank);
      setNotes(editingRecord.notes ?? '');
    } else {
      setDate(toDateTimeLocalValue());
      setOdometer(latestOdometer ? String(latestOdometer) : '');
      setFuelType(vehicle.fuelType || 'بنزين 95');
      setLiters('');
      setPricePerLiter(String(settings.fuelPrice));
      setFullTank(true);
      setNotes('');
    }
  }, [open, editingRecord, latestOdometer, vehicle.fuelType, settings.fuelPrice]);

  const litersNum = parseFloat(liters) || 0;
  const priceNum = parseFloat(pricePerLiter) || 0;
  const totalCost = round2(litersNum * priceNum);

  const validate = (): boolean => {
    const next: Record<string, string> = {};
    if (!date) next.date = 'يرجى تحديد التاريخ والوقت.';
    const odoNum = parseFloat(odometer);
    if (!Number.isFinite(odoNum) || odoNum <= 0) next.odometer = 'أدخل قراءة عداد صحيحة.';
    if (!Number.isFinite(litersNum) || litersNum <= 0) next.liters = 'أدخل كمية اللترات.';
    if (!Number.isFinite(priceNum) || priceNum <= 0) next.pricePerLiter = 'أدخل سعر اللتر.';
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !validate()) return;
    setSubmitting(true);

    try {
      const isoDate = new Date(date).toISOString();
      const record: FuelRecord = {
        id: editingRecord?.id ?? createId('fuel'),
        vehicleId: vehicle.id,
        date: isoDate,
        odometer: parseFloat(odometer),
        fuelType,
        liters: litersNum,
        pricePerLiter: priceNum,
        totalCost,
        fullTank,
        notes: notes.trim() || undefined,
        createdAt: editingRecord?.createdAt ?? new Date().toISOString(),
      };
      await db.fuelRecords.put(record);
      showToast(editingRecord ? 'تم تحديث سجل البنزين بنجاح.' : 'تم تسجيل عملية التفويل بنجاح.');
      onClose();
    } catch (err) {
      console.error(err);
      showToast('حدث خطأ أثناء حفظ سجل البنزين.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editingRecord ? 'تعديل سجل بنزين' : 'تسجيل تفويل بنزين'}
      subtitle="لحساب الاستهلاك بدقة، اختر (تفويل كامل) عند ملء التانك بالكامل"
      maxWidth="md"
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
          <Input
            label="قراءة العداد (كم)"
            type="number"
            inputMode="decimal"
            step="any"
            min="0"
            suffix="كم"
            placeholder="مثال: 185400"
            value={odometer}
            onChange={(e) => setOdometer(e.target.value)}
            error={errors.odometer}
          />
          <Select
            label="نوع الوقود"
            value={fuelType}
            onChange={(e) => setFuelType(e.target.value)}
          >
            {FUEL_TYPES.map((ft) => (
              <option key={ft} value={ft}>
                {ft}
              </option>
            ))}
          </Select>
          <Input
            label="عدد اللترات"
            type="number"
            inputMode="decimal"
            step="any"
            min="0"
            suffix="لتر"
            placeholder="مثال: 45"
            value={liters}
            onChange={(e) => setLiters(e.target.value)}
            error={errors.liters}
          />
          <Input
            label="سعر اللتر"
            type="number"
            inputMode="decimal"
            step="any"
            min="0"
            suffix="ج.م"
            placeholder="17"
            value={pricePerLiter}
            onChange={(e) => setPricePerLiter(e.target.value)}
            error={errors.pricePerLiter}
          />
          <div className="flex flex-col justify-end">
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-between">
              <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                الإجمالي التلقائي
              </span>
              <span className="num-tabular text-base font-extrabold text-emerald-700 dark:text-emerald-300">
                {formatEGP(totalCost)}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3 p-3.5 rounded-xl bg-slate-50 dark:bg-navy-950/70 border border-slate-200 dark:border-navy-800">
          <input
            id="full-tank-toggle"
            type="checkbox"
            checked={fullTank}
            onChange={(e) => setFullTank(e.target.checked)}
            className="w-5 h-5 rounded accent-emerald-600"
          />
          <label htmlFor="full-tank-toggle" className="text-sm font-semibold text-slate-800 dark:text-slate-100 cursor-pointer">
            تفويل كامل للتانك (Full Tank)
            <span className="block text-xs font-normal text-slate-500 dark:text-slate-400">
              عند إيقاف هذا الخيار يتم تسجيله كتفويل جزئي ولن يُعطي قراءة استهلاك مضللة.
            </span>
          </label>
        </div>

        <Input
          label="ملاحظات (اختياري)"
          type="text"
          placeholder="مثال: محطة شل - التجمع"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            إلغاء
          </Button>
          <Button type="submit" variant="emerald" disabled={submitting}>
            {submitting ? 'جاري الحفظ...' : editingRecord ? 'حفظ التعديلات' : 'حفظ التفويل'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};
