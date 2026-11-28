import React, { useEffect, useState } from 'react';
import { createId, db } from '../../db/database';
import { useAppData } from '../../hooks/useAppData';
import { useToast } from '../../context/ToastContext';
import { MAINTENANCE_CATEGORY_LABELS, toDateInputValue } from '../../utils/formatters';
import { Modal } from '../ui/Modal';
import { Input, Select } from '../ui/Input';
import { Button } from '../ui/Button';
import type { MaintenanceCategory, MaintenanceRecord } from '../../types/models';

interface MaintenanceFormModalProps {
  open: boolean;
  onClose: () => void;
  editingRecord?: MaintenanceRecord | null;
}

const CATEGORIES = Object.keys(MAINTENANCE_CATEGORY_LABELS) as MaintenanceCategory[];

export const MaintenanceFormModal: React.FC<MaintenanceFormModalProps> = ({
  open,
  onClose,
  editingRecord,
}) => {
  const { vehicle, latestOdometer } = useAppData();
  const { showToast } = useToast();

  const [category, setCategory] = useState<MaintenanceCategory>('engine_oil');
  const [date, setDate] = useState(toDateInputValue());
  const [odometer, setOdometer] = useState('');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [serviceProvider, setServiceProvider] = useState('');
  const [nextServiceDate, setNextServiceDate] = useState('');
  const [nextServiceOdometer, setNextServiceOdometer] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    if (editingRecord) {
      setCategory(editingRecord.category);
      setDate(toDateInputValue(editingRecord.date));
      setOdometer(String(editingRecord.odometer));
      setAmount(String(editingRecord.amount));
      setDescription(editingRecord.description);
      setServiceProvider(editingRecord.serviceProvider ?? '');
      setNextServiceDate(
        editingRecord.nextServiceDate ? toDateInputValue(editingRecord.nextServiceDate) : ''
      );
      setNextServiceOdometer(
        editingRecord.nextServiceOdometer ? String(editingRecord.nextServiceOdometer) : ''
      );
    } else {
      setCategory('engine_oil');
      setDate(toDateInputValue());
      setOdometer(latestOdometer ? String(latestOdometer) : '');
      setAmount('');
      setDescription('');
      setServiceProvider('');
      setNextServiceDate('');
      setNextServiceOdometer('');
    }
  }, [open, editingRecord, latestOdometer]);

  const validate = (): boolean => {
    const next: Record<string, string> = {};
    if (!date) next.date = 'يرجى تحديد تاريخ الصيانة.';
    const odoNum = parseFloat(odometer);
    if (!Number.isFinite(odoNum) || odoNum < 0) next.odometer = 'أدخل قراءة عداد صالحة.';
    const amtNum = parseFloat(amount);
    if (!Number.isFinite(amtNum) || amtNum <= 0) next.amount = 'أدخل المبلغ المدفوع.';
    if (!description.trim()) next.description = 'أدخل وصفاً مختصراً للصيانة.';
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !validate()) return;
    setSubmitting(true);

    try {
      const record: MaintenanceRecord = {
        id: editingRecord?.id ?? createId('maint'),
        vehicleId: vehicle.id,
        category,
        date: new Date(`${date}T12:00:00`).toISOString(),
        odometer: parseFloat(odometer) || 0,
        amount: parseFloat(amount),
        description: description.trim(),
        serviceProvider: serviceProvider.trim() || undefined,
        nextServiceDate: nextServiceDate
          ? new Date(`${nextServiceDate}T12:00:00`).toISOString()
          : undefined,
        nextServiceOdometer: nextServiceOdometer ? parseFloat(nextServiceOdometer) : undefined,
        completed: editingRecord?.completed ?? false,
        completedAt: editingRecord?.completedAt,
        createdAt: editingRecord?.createdAt ?? new Date().toISOString(),
      };
      await db.maintenanceRecords.put(record);
      showToast(editingRecord ? 'تم تحديث سجل الصيانة.' : 'تم إضافة سجل الصيانة بنجاح.');
      onClose();
    } catch (err) {
      console.error(err);
      showToast('حدث خطأ أثناء حفظ الصيانة.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editingRecord ? 'تعديل سجل صيانة' : 'إضافة سجل صيانة'}
      subtitle="أضف موعد أو عداد الصيانة القادمة لتفعيل التنبيهات التلقائية"
      maxWidth="lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <Select
            label="نوع الصيانة"
            value={category}
            onChange={(e) => setCategory(e.target.value as MaintenanceCategory)}
          >
            {CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {MAINTENANCE_CATEGORY_LABELS[cat]}
              </option>
            ))}
          </Select>
          <Input
            label="تاريخ الصيانة"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            error={errors.date}
          />
          <Input
            label="قراءة العداد"
            type="number"
            inputMode="decimal"
            step="any"
            min="0"
            suffix="كم"
            placeholder="185400"
            value={odometer}
            onChange={(e) => setOdometer(e.target.value)}
            error={errors.odometer}
          />
          <Input
            label="المبلغ المدفوع"
            type="number"
            inputMode="decimal"
            step="any"
            min="0"
            suffix="ج.م"
            placeholder="1800"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            error={errors.amount}
          />
        </div>

        <Input
          label="الوصف"
          type="text"
          placeholder="مثال: تغيير زيت 5W-40 موبيل 1 مع الفلتر"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          error={errors.description}
        />

        <Input
          label="مركز الصيانة / الفني (اختياري)"
          type="text"
          placeholder="مثال: مركز صيانة مرسيدس - العبور"
          value={serviceProvider}
          onChange={(e) => setServiceProvider(e.target.value)}
        />

        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-navy-950/70 border border-slate-200 dark:border-navy-800 space-y-3">
          <div className="text-xs font-bold text-slate-600 dark:text-slate-300">
            تذكير الصيانة القادمة (اختياري)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="تاريخ الصيانة القادمة"
              type="date"
              value={nextServiceDate}
              onChange={(e) => setNextServiceDate(e.target.value)}
            />
            <Input
              label="العداد القادم"
              type="number"
              inputMode="decimal"
              step="any"
              min="0"
              suffix="كم"
              placeholder="مثال: 195000"
              value={nextServiceOdometer}
              onChange={(e) => setNextServiceOdometer(e.target.value)}
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            إلغاء
          </Button>
          <Button type="submit" variant="emerald" disabled={submitting}>
            {submitting ? 'جاري الحفظ...' : editingRecord ? 'حفظ التعديلات' : 'حفظ الصيانة'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};
