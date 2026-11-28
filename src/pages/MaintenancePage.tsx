import React, { useMemo, useState } from 'react';
import {
  Wrench,
  Plus,
  Edit3,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Info,
} from 'lucide-react';
import { useAppData } from '../hooks/useAppData';
import { db } from '../db/database';
import { useToast } from '../context/ToastContext';
import { round2 } from '../utils/calculations';
import {
  formatDateEgypt,
  formatEGP,
  formatNumber,
  MAINTENANCE_CATEGORY_LABELS,
} from '../utils/formatters';
import { PageHeader } from '../components/layout/PageHeader';
import { StatCard } from '../components/ui/StatCard';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { EmptyState } from '../components/ui/EmptyState';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { MaintenanceFormModal } from '../components/maintenance/MaintenanceFormModal';
import type { MaintenanceCategory, MaintenanceRecord } from '../types/models';

export const MaintenancePage: React.FC = () => {
  const { maintenanceRecords, maintenanceReminders, trips, emptyMovements, settings } = useAppData();
  const { showToast } = useToast();

  const [modalOpen, setModalOpen] = useState(false);
  const [editingRecord, setEditingRecord] = useState<MaintenanceRecord | null>(null);
  const [deletingRecord, setDeletingRecord] = useState<MaintenanceRecord | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<'all' | MaintenanceCategory>('all');

  const totalMaintenanceCost = useMemo(
    () => round2(maintenanceRecords.reduce((s, r) => s + (Number(r.amount) || 0), 0)),
    [maintenanceRecords]
  );

  const totalTrackedKm = useMemo(() => {
    const paid = trips.reduce((s, t) => s + (Number(t.paidDistance) || 0), 0);
    const empty = emptyMovements.reduce((s, m) => s + (Number(m.distance) || 0), 0);
    return round2(paid + empty);
  }, [trips, emptyMovements]);

  const maintCostPerKm = totalTrackedKm > 0 ? round2(totalMaintenanceCost / totalTrackedKm) : 0;

  const overdueReminders = maintenanceReminders.filter((r) => r.status === 'overdue');
  const upcomingReminders = maintenanceReminders.filter((r) => r.status === 'upcoming');

  const filteredRecords = useMemo(() => {
    if (categoryFilter === 'all') return maintenanceRecords;
    return maintenanceRecords.filter((r) => r.category === categoryFilter);
  }, [maintenanceRecords, categoryFilter]);

  const handleMarkCompleted = async (rec: MaintenanceRecord) => {
    await db.maintenanceRecords.update(rec.id, {
      completed: true,
      completedAt: new Date().toISOString(),
    });
    showToast('تم تحديد تذكير الصيانة كمكتمل.');
  };

  const handleDelete = async () => {
    if (!deletingRecord) return;
    await db.maintenanceRecords.delete(deletingRecord.id);
    showToast('تم حذف سجل الصيانة.');
    setDeletingRecord(null);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="إدارة الصيانة والتنبيهات"
        subtitle="سجّل جميع مصاريف الصيانة الدورية والإصلاحات مع تنبيهات العداد والتاريخ"
        actions={
          <Button
            variant="emerald"
            size="sm"
            onClick={() => {
              setEditingRecord(null);
              setModalOpen(true);
            }}
          >
            <Plus className="w-4 h-4" />
            إضافة صيانة
          </Button>
        }
      />

      <div className="p-3.5 rounded-xl bg-navy-50 dark:bg-navy-900 border border-navy-200 dark:border-navy-700/80 flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300">
        <Info className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
        <span>
          {settings.accountingMode === 'per_km'
            ? 'في وضع التكلفة لكل كيلومتر: يتم تتبع مصاريف الصيانة هنا للتحليل ولا تُخصم مرة ثانية من صافي أرباح الرحلات.'
            : 'في وضع التكلفة الفعلية التفصيلية: تُحتسب مصاريف الصيانة المسجلة ضمن المصاريف التشغيلية للتقارير دون تكرار.'}
        </span>
      </div>

      {/* KPI Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <StatCard
          compact
          title="إجمالي مصاريف الصيانة"
          value={formatEGP(totalMaintenanceCost)}
          subtitle={`${maintenanceRecords.length} سجل صيانة`}
          tone="loss"
          icon={<Wrench className="w-4 h-4" />}
        />
        <StatCard
          compact
          title="تكلفة الصيانة / كم"
          value={totalTrackedKm > 0 ? formatEGP(maintCostPerKm) : '—'}
          subtitle={totalTrackedKm > 0 ? `على ${formatNumber(totalTrackedKm, 0)} كم مسجلة` : 'سجّل رحلات للحساب'}
          icon={<Wrench className="w-4 h-4" />}
        />
        <StatCard
          compact
          title="صيانات متأخرة"
          value={String(overdueReminders.length)}
          tone={overdueReminders.length > 0 ? 'loss' : 'profit'}
          icon={<AlertTriangle className="w-4 h-4" />}
        />
        <StatCard
          compact
          title="صيانات قادمة قريباً"
          value={String(upcomingReminders.length)}
          tone={upcomingReminders.length > 0 ? 'warn' : 'default'}
          icon={<Clock className="w-4 h-4" />}
        />
      </div>

      {/* Upcoming & Overdue Reminders */}
      {maintenanceReminders.length > 0 && (
        <Card>
          <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">
            التنبيهات والمواعيد القادمة ({maintenanceReminders.length})
          </h2>
          <div className="space-y-2.5">
            {maintenanceReminders.map((rem) => (
              <div
                key={rem.record.id}
                className={`p-3.5 rounded-xl border flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${
                  rem.status === 'overdue'
                    ? 'bg-rose-500/10 border-rose-500/30'
                    : rem.status === 'upcoming'
                      ? 'bg-amber-500/10 border-amber-500/30'
                      : 'bg-slate-50 dark:bg-navy-950/60 border-slate-200 dark:border-navy-800'
                }`}
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge
                      tone={
                        rem.status === 'overdue'
                          ? 'loss'
                          : rem.status === 'upcoming'
                            ? 'warn'
                            : 'neutral'
                      }
                    >
                      {rem.status === 'overdue'
                        ? 'متأخرة'
                        : rem.status === 'upcoming'
                          ? 'قريبة'
                          : 'مجدولة'}
                    </Badge>
                    <span className="text-sm font-bold text-slate-900 dark:text-white">
                      {MAINTENANCE_CATEGORY_LABELS[rem.record.category]} — {rem.record.description}
                    </span>
                  </div>
                  <div className="text-xs text-slate-600 dark:text-slate-300 flex flex-wrap gap-3">
                    {rem.record.nextServiceDate && (
                      <span>
                        الموعد: {formatDateEgypt(rem.record.nextServiceDate)}
                        {rem.daysRemaining !== null &&
                          ` (${rem.daysRemaining < 0 ? `متأخر ${Math.abs(rem.daysRemaining)} يوم` : `متبقي ${rem.daysRemaining} يوم`})`}
                      </span>
                    )}
                    {rem.record.nextServiceOdometer && (
                      <span>
                        العداد: {formatNumber(rem.record.nextServiceOdometer, 0)} كم
                        {rem.kmRemaining !== null &&
                          ` (${rem.kmRemaining <= 0 ? `تجاوز بـ ${Math.abs(rem.kmRemaining)} كم` : `متبقي ${formatNumber(rem.kmRemaining, 0)} كم`})`}
                      </span>
                    )}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => handleMarkCompleted(rem.record)}
                >
                  <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                  تم التنفيذ
                </Button>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* History with Category Filter */}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            سجل الصيانة ({filteredRecords.length})
          </h2>
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as 'all' | MaintenanceCategory)}
            className="rounded-xl bg-slate-50 dark:bg-navy-950 border border-slate-300 dark:border-navy-700 px-3 py-1.5 text-xs font-semibold"
          >
            <option value="all">جميع الفئات</option>
            {(Object.keys(MAINTENANCE_CATEGORY_LABELS) as MaintenanceCategory[]).map((cat) => (
              <option key={cat} value={cat}>
                {MAINTENANCE_CATEGORY_LABELS[cat]}
              </option>
            ))}
          </select>
        </div>

        {filteredRecords.length === 0 ? (
          <EmptyState
            icon={<Wrench className="w-6 h-6" />}
            title="لا توجد سجلات صيانة"
            description="سجّل أول صيانة لسيارتك لمتابعة التكاليف وتذكيرك بالصيانات القادمة."
            action={
              <Button variant="emerald" size="sm" onClick={() => setModalOpen(true)}>
                <Plus className="w-4 h-4" />
                إضافة صيانة
              </Button>
            }
          />
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-navy-800">
            {filteredRecords.map((rec) => (
              <div
                key={rec.id}
                className="py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge tone="navy">{MAINTENANCE_CATEGORY_LABELS[rec.category]}</Badge>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {formatDateEgypt(rec.date)} • العداد: {formatNumber(rec.odometer, 0)} كم
                    </span>
                    {rec.completed && <Badge tone="profit">مكتمل التذكير</Badge>}
                  </div>
                  <div className="text-sm font-bold text-slate-900 dark:text-white">
                    {rec.description}
                  </div>
                  {rec.serviceProvider && (
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      المركز: {rec.serviceProvider}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-3">
                  <div className="num-tabular text-base font-extrabold text-rose-600 dark:text-rose-400">
                    {formatEGP(rec.amount)}
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingRecord(rec);
                        setModalOpen(true);
                      }}
                      className="p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-navy-800 text-slate-600 dark:text-slate-300"
                      aria-label="تعديل"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeletingRecord(rec)}
                      className="p-2 rounded-lg hover:bg-rose-500/15 text-rose-600 dark:text-rose-400"
                      aria-label="حذف"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <MaintenanceFormModal
        open={modalOpen}
        onClose={() => {
          setModalOpen(false);
          setEditingRecord(null);
        }}
        editingRecord={editingRecord}
      />

      <ConfirmDialog
        open={Boolean(deletingRecord)}
        onClose={() => setDeletingRecord(null)}
        onConfirm={handleDelete}
        title="حذف سجل الصيانة"
        message="هل أنت متأكد من حذف سجل الصيانة هذا؟"
        confirmLabel="حذف"
      />
    </div>
  );
};
