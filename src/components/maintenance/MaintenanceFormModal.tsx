import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, Plus, Repeat, Trash2 } from 'lucide-react';
import { createId, db, DEFAULT_SETTINGS_ID } from '../../db/database';
import { useAppData } from '../../hooks/useAppData';
import { useToast } from '../../context/ToastContext';
import { toDateInputValue } from '../../utils/formatters';
import {
  EXPENSE_GROUPS,
  computeRecurringExpenseTargets,
  getExpenseGroupSubcategories,
  resolveExpenseClassification,
} from '../../utils/vehicleExpenses';
import { ExpenseGroupIcon, EXPENSE_GROUP_STYLES } from './ExpenseGroupIcon';
import { Modal } from '../ui/Modal';
import { Input, Select } from '../ui/Input';
import { Button } from '../ui/Button';
import type {
  CustomExpenseCategory,
  ExpenseAttachment,
  ExpenseGroupId,
  ExpenseRecurrence,
  MaintenanceRecord,
} from '../../types/models';

interface MaintenanceFormModalProps {
  open: boolean;
  onClose: () => void;
  editingRecord?: MaintenanceRecord | null;
}

const MAX_ATTACHMENT_BYTES = 1_500_000;

async function readReceiptAttachment(file: File): Promise<ExpenseAttachment> {
  if (!file.type.startsWith('image/') && file.type !== 'application/pdf') {
    throw new Error('يرجى اختيار صورة (JPG/PNG/WebP) أو ملف PDF.');
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('تعذر قراءة الملف المرفق.'));
    reader.readAsDataURL(file);
  });

  if (!file.type.startsWith('image/')) {
    if (file.size > MAX_ATTACHMENT_BYTES) {
      throw new Error('حجم الملف كبير جداً (الحد الأقصى 1.5 ميجابايت).');
    }
    return { name: file.name, mimeType: file.type, dataUrl: rawDataUrl };
  }

  // Compress images on canvas when running in browser so IndexedDB stays fast
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return { name: file.name, mimeType: file.type, dataUrl: rawDataUrl };
  }

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('تعذر تحميل الصورة.'));
      el.src = rawDataUrl;
    });
    const maxDim = 1200;
    const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const compressed = canvas.toDataURL('image/jpeg', 0.72);
      return { name: file.name, mimeType: 'image/jpeg', dataUrl: compressed };
    }
  } catch {
    // Fall back to raw data URL if size is within limit
  }

  if (file.size > MAX_ATTACHMENT_BYTES) {
    throw new Error('حجم الصورة كبير جداً (الحد الأقصى 1.5 ميجابايت).');
  }
  return { name: file.name, mimeType: file.type, dataUrl: rawDataUrl };
}

export const MaintenanceFormModal: React.FC<MaintenanceFormModalProps> = ({
  open,
  onClose,
  editingRecord,
}) => {
  const { vehicle, settings, customExpenseCategories, latestOdometer } = useAppData();
  const { showToast } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [groupId, setGroupId] = useState<ExpenseGroupId>('periodic_maintenance');
  const [subcategory, setSubcategory] = useState<string>('engine_oil');
  const [date, setDate] = useState(toDateInputValue());
  const [odometer, setOdometer] = useState('');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [serviceProvider, setServiceProvider] = useState('');
  const [attachment, setAttachment] = useState<ExpenseAttachment | undefined>(undefined);
  const [recurringEnabled, setRecurringEnabled] = useState(false);
  const [intervalMonths, setIntervalMonths] = useState('');
  const [intervalKm, setIntervalKm] = useState('');
  const [nextServiceDate, setNextServiceDate] = useState('');
  const [nextServiceOdometer, setNextServiceOdometer] = useState('');

  // Quick inline custom category addition
  const [addingCustom, setAddingCustom] = useState(false);
  const [customLabelInput, setCustomLabelInput] = useState('');
  const [savingCustom, setSavingCustom] = useState(false);
  const [localCustomCategories, setLocalCustomCategories] = useState<CustomExpenseCategory[]>([]);

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  const mergedCustomCategories = useMemo(() => {
    const byId = new Map<string, CustomExpenseCategory>();
    for (const cat of customExpenseCategories) {
      byId.set(cat.id, cat);
    }
    for (const cat of localCustomCategories) {
      if (!byId.has(cat.id)) {
        byId.set(cat.id, cat);
      }
    }
    return Array.from(byId.values());
  }, [customExpenseCategories, localCustomCategories]);

  // Refs keep latest background query data readable on modal open without re-running
  // the reset effect while the user is filling out the form (e.g. adding custom categories).
  const latestOdometerRef = useRef(latestOdometer);
  latestOdometerRef.current = latestOdometer;
  const mergedCustomCategoriesRef = useRef(mergedCustomCategories);
  mergedCustomCategoriesRef.current = mergedCustomCategories;

  const subcategoriesForGroup = useMemo(() => {
    const base = getExpenseGroupSubcategories(groupId, mergedCustomCategories);
    if (editingRecord) {
      const cls = resolveExpenseClassification(editingRecord, mergedCustomCategories);
      if (
        cls.isCustom &&
        cls.groupId === groupId &&
        !base.some((item) => item.id === cls.subcategoryId)
      ) {
        return [
          ...base,
          {
            id: cls.subcategoryId,
            label: `${cls.subcategoryLabel} (مخصص)`,
            isCustom: true,
          },
        ];
      }
    }
    return base;
  }, [groupId, mergedCustomCategories, editingRecord]);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setAddingCustom(false);
    setCustomLabelInput('');
    setLocalCustomCategories([]);

    if (editingRecord) {
      const cls = resolveExpenseClassification(editingRecord, mergedCustomCategoriesRef.current);
      setGroupId(cls.groupId);
      setSubcategory(cls.subcategoryId);
      setDate(toDateInputValue(editingRecord.date));
      setOdometer(String(editingRecord.odometer ?? 0));
      setAmount(String(editingRecord.amount));
      setDescription(editingRecord.description ?? '');
      setServiceProvider(editingRecord.serviceProvider ?? '');
      setAttachment(editingRecord.attachment);
      setRecurringEnabled(Boolean(editingRecord.recurrence?.enabled));
      setIntervalMonths(
        editingRecord.recurrence?.intervalMonths ? String(editingRecord.recurrence.intervalMonths) : ''
      );
      setIntervalKm(
        editingRecord.recurrence?.intervalKm ? String(editingRecord.recurrence.intervalKm) : ''
      );
      setNextServiceDate(
        editingRecord.nextServiceDate ? toDateInputValue(editingRecord.nextServiceDate) : ''
      );
      setNextServiceOdometer(
        editingRecord.nextServiceOdometer ? String(editingRecord.nextServiceOdometer) : ''
      );
    } else {
      setGroupId('periodic_maintenance');
      setSubcategory('engine_oil');
      setDate(toDateInputValue());
      const currentOdo = latestOdometerRef.current;
      setOdometer(currentOdo !== null ? String(currentOdo) : '0');
      setAmount('');
      setDescription('');
      setServiceProvider('');
      setAttachment(undefined);
      setRecurringEnabled(false);
      setIntervalMonths('');
      setIntervalKm('');
      setNextServiceDate('');
      setNextServiceOdometer('');
    }
  }, [open, editingRecord]);

  const handleGroupChange = (nextGroup: ExpenseGroupId) => {
    setGroupId(nextGroup);
    const items = getExpenseGroupSubcategories(nextGroup, mergedCustomCategories);
    setSubcategory(items[0]?.id ?? 'other_operating');
  };

  const handleCreateCustomCategory = async () => {
    const cleanLabel = customLabelInput.trim();
    if (!cleanLabel) {
      showToast('اكتب اسم الفئة المخصصة أولاً.', 'error');
      return;
    }
    setSavingCustom(true);
    try {
      const newCat: CustomExpenseCategory = {
        id: createId('cat'),
        groupId,
        label: cleanLabel,
        createdAt: new Date().toISOString(),
      };
      const updatedList = [...mergedCustomCategories, newCat];
      await db.settings.put({
        ...settings,
        id: DEFAULT_SETTINGS_ID,
        customExpenseCategories: updatedList,
      });
      setLocalCustomCategories((prev) => [...prev, newCat]);
      setSubcategory(newCat.id);
      setCustomLabelInput('');
      setAddingCustom(false);
      showToast(`تمت إضافة "${cleanLabel}" إلى الفئات.`);
    } catch (err) {
      console.error(err);
      showToast('تعذر حفظ الفئة المخصصة.', 'error');
    } finally {
      setSavingCustom(false);
    }
  };

  const handleAttachmentChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = await readReceiptAttachment(file);
      setAttachment(parsed);
      showToast('تم إرفاق صورة الفاتورة بنجاح.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذر إرفاق الملف.';
      showToast(msg, 'error');
    } finally {
      e.target.value = '';
    }
  };

  const applyRecurringAutoFill = (monthsRaw: string, kmRaw: string) => {
    const months = parseFloat(monthsRaw);
    const km = parseFloat(kmRaw);
    const baseIso = date ? new Date(`${date}T12:00:00`).toISOString() : new Date().toISOString();
    const odoVal = Math.max(0, parseFloat(odometer) || 0);
    const computed = computeRecurringExpenseTargets({
      dateIso: baseIso,
      odometer: odoVal,
      recurrence: {
        enabled: true,
        intervalMonths: Number.isFinite(months) && months > 0 ? months : undefined,
        intervalKm: Number.isFinite(km) && km > 0 ? km : undefined,
      },
    });
    if (computed.nextServiceDate) setNextServiceDate(toDateInputValue(computed.nextServiceDate));
    if (computed.nextServiceOdometer) setNextServiceOdometer(String(computed.nextServiceOdometer));
  };

  const validate = (): boolean => {
    const next: Record<string, string> = {};
    if (!date) next.date = 'يرجى تحديد تاريخ المصروف.';
    const odoNum = odometer.trim() === '' ? 0 : parseFloat(odometer);
    if (!Number.isFinite(odoNum) || odoNum < 0) next.odometer = 'أدخل قراءة عداد صالحة (0 أو أكثر).';
    const amtNum = parseFloat(amount);
    if (!Number.isFinite(amtNum) || amtNum <= 0) next.amount = 'أدخل مبلغاً صحيحاً أكبر من صفر.';
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !validate()) return;
    setSubmitting(true);

    try {
      const customMatch = mergedCustomCategories.find((c) => c.id === subcategory);
      const selectedSub = subcategoriesForGroup.find((s) => s.id === subcategory);
      const fallbackDesc = selectedSub?.label ?? 'مصروف سيارة';
      const parsedOdometer = odometer.trim() === '' ? 0 : Math.max(0, parseFloat(odometer) || 0);
      const isoDate = new Date(`${date}T12:00:00`).toISOString();

      const parsedMonths = parseFloat(intervalMonths);
      const parsedKm = parseFloat(intervalKm);
      const recurrence: ExpenseRecurrence | undefined = recurringEnabled
        ? {
            enabled: true,
            intervalMonths:
              Number.isFinite(parsedMonths) && parsedMonths > 0 ? parsedMonths : undefined,
            intervalKm: Number.isFinite(parsedKm) && parsedKm > 0 ? parsedKm : undefined,
          }
        : undefined;

      const autoTargets =
        recurrence && !nextServiceDate && !nextServiceOdometer
          ? computeRecurringExpenseTargets({
              dateIso: isoDate,
              odometer: parsedOdometer,
              recurrence,
            })
          : {};

      const nowIso = new Date().toISOString();
      const record: MaintenanceRecord = {
        id: editingRecord?.id ?? createId('maint'),
        vehicleId: vehicle.id,
        category: subcategory,
        expenseGroup: groupId,
        subcategory,
        customCategoryLabel:
          customMatch?.label ??
          (editingRecord?.subcategory === subcategory
            ? editingRecord.customCategoryLabel
            : undefined),
        date: isoDate,
        odometer: parsedOdometer,
        amount: parseFloat(amount),
        description: description.trim() || fallbackDesc,
        serviceProvider: serviceProvider.trim() || undefined,
        attachment,
        recurrence,
        nextServiceDate: nextServiceDate
          ? new Date(`${nextServiceDate}T12:00:00`).toISOString()
          : autoTargets.nextServiceDate,
        nextServiceOdometer: nextServiceOdometer
          ? parseFloat(nextServiceOdometer)
          : autoTargets.nextServiceOdometer,
        accountingModeSnapshot: editingRecord?.accountingModeSnapshot ?? settings.accountingMode,
        completed: editingRecord?.completed ?? false,
        completedAt: editingRecord?.completedAt,
        createdAt: editingRecord?.createdAt ?? nowIso,
        updatedAt: nowIso,
      };

      await db.maintenanceRecords.put(record);
      showToast(editingRecord ? 'تم تحديث بيانات المصروف بنجاح.' : 'تم تسجيل مصروف السيارة بنجاح.');
      onClose();
    } catch (err) {
      console.error(err);
      showToast('حدث خطأ أثناء حفظ المصروف. حاول مرة أخرى.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editingRecord ? 'تعديل مصروف السيارة' : 'إضافة مصروف عربية'}
      subtitle="صنّف المصروف وأضف مبلغه والعداد (الوقود يُسجّل من صفحة البنزين فقط منعاً للتكرار)"
      maxWidth="lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* 6 Organized Expense Groups */}
        <div>
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-2">
            التصنيف الرئيسي
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {EXPENSE_GROUPS.map((g) => {
              const selected = groupId === g.id;
              const style = EXPENSE_GROUP_STYLES[g.id];
              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => handleGroupChange(g.id)}
                  className={`flex items-center gap-2 p-2.5 rounded-xl border text-right text-xs font-bold transition-all ${
                    selected
                      ? `${style.bgClass} ${style.borderClass} text-slate-900 dark:text-white ring-1 ring-emerald-500/40`
                      : 'bg-slate-50 dark:bg-navy-950/70 border-slate-200 dark:border-navy-700 text-slate-600 dark:text-slate-300 hover:border-slate-300'
                  }`}
                >
                  <ExpenseGroupIcon groupId={g.id} className="w-4 h-4 shrink-0" />
                  <span className="truncate">{g.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Subcategory + Inline Custom Category */}
        <div className="space-y-2">
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <Select
                label="البند / الفئة الفرعية"
                value={subcategory}
                onChange={(e) => setSubcategory(e.target.value)}
              >
                {subcategoriesForGroup.map((sub) => (
                  <option key={sub.id} value={sub.id}>
                    {sub.label}
                    {sub.isCustom ? ' (مخصص)' : ''}
                  </option>
                ))}
              </Select>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setAddingCustom((v) => !v)}
              className="shrink-0 h-[42px]"
            >
              <Plus className="w-4 h-4" />
              فئة مخصصة
            </Button>
          </div>

          {addingCustom && (
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-navy-950/70 border border-slate-200 dark:border-navy-700 flex flex-col sm:flex-row gap-2">
              <Input
                placeholder="مثال: تغيير كالون باب / تصريح موقف"
                value={customLabelInput}
                onChange={(e) => setCustomLabelInput(e.target.value)}
              />
              <Button
                type="button"
                variant="emerald"
                size="sm"
                onClick={handleCreateCustomCategory}
                disabled={savingCustom}
                className="shrink-0"
              >
                {savingCustom ? 'جاري الحفظ...' : 'إضافة الفئة'}
              </Button>
            </div>
          )}
        </div>

        {/* Core Numeric Inputs */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
          <Input
            label="المبلغ المدفوع"
            type="number"
            inputMode="decimal"
            step="any"
            min="0"
            suffix="ج.م"
            placeholder="مثال: 650"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            error={errors.amount}
          />
          <Input
            label="التاريخ"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            error={errors.date}
          />
          <Input
            label="قراءة العداد"
            type="number"
            inputMode="numeric"
            step="1"
            min="0"
            suffix="كم"
            placeholder={latestOdometer ? String(latestOdometer) : '0'}
            value={odometer}
            onChange={(e) => setOdometer(e.target.value)}
            error={errors.odometer}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <Input
            label="الوصف (اختياري)"
            type="text"
            placeholder="مثال: تغيير زيت 5W-40 مع الفلتر"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
          <Input
            label="الجهة / مركز الخدمة (اختياري)"
            type="text"
            placeholder="مثال: مركز صيانة / مرور / مغسلة"
            value={serviceProvider}
            onChange={(e) => setServiceProvider(e.target.value)}
          />
        </div>

        {/* Receipt / Photo Attachment (Optional) */}
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-navy-950/60 border border-slate-200 dark:border-navy-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-slate-600 dark:text-slate-300">
            <Camera className="w-4 h-4 text-emerald-500 shrink-0" />
            <span>
              {attachment
                ? `مرفق: ${attachment.name}`
                : 'إيصال أو صورة الفاتورة (اختياري)'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {attachment && (
              <>
                {attachment.mimeType.startsWith('image/') && (
                  <img
                    src={attachment.dataUrl}
                    alt="معاينة الإيصال"
                    className="w-9 h-9 rounded-lg object-cover border border-slate-300 dark:border-navy-700"
                  />
                )}
                <button
                  type="button"
                  onClick={() => setAttachment(undefined)}
                  className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/10"
                  aria-label="حذف المرفق"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </>
            )}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
            >
              <Camera className="w-3.5 h-3.5" />
              {attachment ? 'تغيير الصورة' : 'إرفاق صورة'}
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,application/pdf"
              onChange={handleAttachmentChange}
              className="hidden"
            />
          </div>
        </div>

        {/* Recurrence & Next-Service Reminders (Optional) */}
        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-navy-950/70 border border-slate-200 dark:border-navy-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
              التكرار والتنبيه بالموعد القادم (اختياري)
            </span>
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={recurringEnabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setRecurringEnabled(checked);
                  if (checked) {
                    applyRecurringAutoFill(intervalMonths, intervalKm);
                  }
                }}
                className="rounded border-slate-300 text-emerald-500 focus:ring-emerald-500"
              />
              <Repeat className="w-3.5 h-3.5 text-emerald-500" />
              مصروف متكرر
            </label>
          </div>

          {recurringEnabled && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="يتكرر كل (شهور)"
                type="number"
                inputMode="numeric"
                min="1"
                step="1"
                placeholder="مثال: 6"
                value={intervalMonths}
                onChange={(e) => {
                  setIntervalMonths(e.target.value);
                  applyRecurringAutoFill(e.target.value, intervalKm);
                }}
              />
              <Input
                label="أو كل مسافة (كم)"
                type="number"
                inputMode="numeric"
                min="100"
                step="100"
                suffix="كم"
                placeholder="مثال: 10000"
                value={intervalKm}
                onChange={(e) => {
                  setIntervalKm(e.target.value);
                  applyRecurringAutoFill(intervalMonths, e.target.value);
                }}
              />
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="تاريخ التذكير / الخدمة القادمة"
              type="date"
              value={nextServiceDate}
              onChange={(e) => setNextServiceDate(e.target.value)}
            />
            <Input
              label="العداد القادم"
              type="number"
              inputMode="numeric"
              step="1"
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
            {submitting ? 'جاري الحفظ...' : editingRecord ? 'حفظ التعديلات' : 'حفظ المصروف'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};

export const VehicleExpenseFormModal = MaintenanceFormModal;
