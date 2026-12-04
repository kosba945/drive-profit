import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  Edit3,
  Fuel,
  Gauge,
  Image as ImageIcon,
  Info,
  Plus,
  Repeat,
  Search,
  Trash2,
  Wallet,
  Wrench,
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Legend,
} from 'recharts';
import { useAppData } from '../hooks/useAppData';
import { DEFAULT_SETTINGS_ID, createId, db } from '../db/database';
import { useToast } from '../context/ToastContext';
import { formatDateEgypt, formatEGP, formatNumber } from '../utils/formatters';
import {
  EXPENSE_GROUPS,
  getExpenseGroupSubcategories,
  resolveExpenseClassification,
} from '../utils/vehicleExpenses';
import { PageHeader } from '../components/layout/PageHeader';
import { StatCard } from '../components/ui/StatCard';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { Input, Select } from '../components/ui/Input';
import { Modal } from '../components/ui/Modal';
import { EmptyState } from '../components/ui/EmptyState';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { ExpenseGroupIcon, EXPENSE_GROUP_STYLES } from '../components/maintenance/ExpenseGroupIcon';
import { MaintenanceFormModal } from '../components/maintenance/MaintenanceFormModal';
import type {
  CustomExpenseCategory,
  ExpenseAttachment,
  ExpenseGroupId,
  MaintenanceRecord,
} from '../types/models';

export const MaintenancePage: React.FC = () => {
  const {
    maintenanceRecords,
    maintenanceReminders,
    expenseAnalytics,
    customExpenseCategories,
    settings,
  } = useAppData();
  const { showToast } = useToast();

  const [modalOpen, setModalOpen] = useState(false);
  const [editingRecord, setEditingRecord] = useState<MaintenanceRecord | null>(null);
  const [deletingRecord, setDeletingRecord] = useState<MaintenanceRecord | null>(null);
  const [previewAttachment, setPreviewAttachment] = useState<ExpenseAttachment | null>(null);

  const [groupFilter, setGroupFilter] = useState<'all' | ExpenseGroupId>('all');
  const [subcategoryFilter, setSubcategoryFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Custom Category Manager state
  const [showCustomManager, setShowCustomManager] = useState(false);
  const [newCustomGroup, setNewCustomGroup] = useState<ExpenseGroupId>('operating');
  const [newCustomLabel, setNewCustomLabel] = useState('');
  const [savingCustom, setSavingCustom] = useState(false);

  const overdueReminders = maintenanceReminders.filter((r) => r.status === 'overdue');
  const upcomingReminders = maintenanceReminders.filter((r) => r.status === 'upcoming');

  const availableSubcategories = useMemo(() => {
    if (groupFilter === 'all') return [];
    return getExpenseGroupSubcategories(groupFilter, customExpenseCategories);
  }, [groupFilter, customExpenseCategories]);

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return maintenanceRecords.filter((rec) => {
      const cls = resolveExpenseClassification(rec, customExpenseCategories);
      if (groupFilter !== 'all' && cls.groupId !== groupFilter) return false;
      if (subcategoryFilter !== 'all' && cls.subcategoryId !== subcategoryFilter) return false;
      if (q) {
        const hay = `${cls.groupLabel} ${cls.subcategoryLabel} ${rec.description} ${rec.serviceProvider ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [maintenanceRecords, groupFilter, subcategoryFilter, searchQuery, customExpenseCategories]);

  const handleMarkCompleted = async (rec: MaintenanceRecord) => {
    await db.maintenanceRecords.update(rec.id, {
      completed: true,
      completedAt: new Date().toISOString(),
    });
    showToast('تم تحديد التنبيه كمكتمل.');
  };

  const handleDelete = async () => {
    if (!deletingRecord) return;
    await db.maintenanceRecords.delete(deletingRecord.id);
    showToast('تم حذف سجل المصروف.');
    setDeletingRecord(null);
  };

  const handleAddCustomCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const label = newCustomLabel.trim();
    if (!label) {
      showToast('أدخل اسم الفئة المخصصة.', 'error');
      return;
    }
    setSavingCustom(true);
    try {
      const item: CustomExpenseCategory = {
        id: createId('cat'),
        groupId: newCustomGroup,
        label,
        createdAt: new Date().toISOString(),
      };
      await db.settings.put({
        ...settings,
        id: DEFAULT_SETTINGS_ID,
        customExpenseCategories: [...customExpenseCategories, item],
      });
      setNewCustomLabel('');
      showToast(`تمت إضافة "${label}" إلى ${EXPENSE_GROUPS.find((g) => g.id === newCustomGroup)?.label}.`);
    } catch (err) {
      console.error(err);
      showToast('تعذر حفظ الفئة المخصصة.', 'error');
    } finally {
      setSavingCustom(false);
    }
  };

  const handleDeleteCustomCategory = async (catId: string) => {
    try {
      await db.settings.put({
        ...settings,
        id: DEFAULT_SETTINGS_ID,
        customExpenseCategories: customExpenseCategories.filter((c) => c.id !== catId),
      });
      showToast('تم حذف الفئة المخصصة.');
    } catch (err) {
      console.error(err);
      showToast('تعذر حذف الفئة المخصصة.', 'error');
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="مصاريف العربية والتنبيهات"
        subtitle="إدارة كاملة لمصاريف الصيانة الدورية والإصلاحات والكاوتش والنظافة والتراخيص والتشغيل"
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setShowCustomManager((v) => !v)}
            >
              فئات مخصصة ({customExpenseCategories.length})
            </Button>
            <Button
              variant="emerald"
              size="sm"
              onClick={() => {
                setEditingRecord(null);
                setModalOpen(true);
              }}
            >
              <Plus className="w-4 h-4" />
              إضافة مصروف
            </Button>
          </div>
        }
      />

      {/* Accounting Mode Notice + Fuel Separation Notice */}
      <div className="p-3.5 rounded-xl bg-navy-50 dark:bg-navy-900 border border-navy-200 dark:border-navy-700/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 text-xs text-slate-700 dark:text-slate-300">
        <div className="flex items-start gap-2.5">
          <Info className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
          <span>
            {settings.accountingMode === 'per_km'
              ? 'الوضع أ (تكلفة الكيلومتر): تُسجّل جميع مصاريف العربية والبنزين للمتابعة والتحليل فقط ولا تُخصم مرة ثانية من أرباح الرحلات.'
              : 'الوضع ب (التكلفة الفعلية التفصيلية): يُحسب البنزين من صفحة البنزين فقط دون تكرار، وتُخصم باقي مصاريف العربية المسجلة هنا في صافي الأرباح.'}
          </span>
        </div>
        <Link
          to="/fuel"
          className="inline-flex items-center gap-1.5 font-bold text-emerald-600 dark:text-emerald-400 hover:underline whitespace-nowrap shrink-0"
        >
          <Fuel className="w-3.5 h-3.5" />
          سجلات البنزين ({formatEGP(expenseAnalytics.monthlyFuelExpenses)} هذا الشهر)
        </Link>
      </div>

      {/* Custom Expense Categories Manager */}
      {showCustomManager && (
        <Card className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              الفئات المخصصة لمصاريف العربية
            </h2>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              تُحفظ محلياً وتُضمن في النسخ الاحتياطية
            </span>
          </div>
          <form onSubmit={handleAddCustomCategory} className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
            <Select
              label="التصنيف الرئيسي"
              value={newCustomGroup}
              onChange={(e) => setNewCustomGroup(e.target.value as ExpenseGroupId)}
            >
              {EXPENSE_GROUPS.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.label}
                </option>
              ))}
            </Select>
            <Input
              label="اسم البند المخصص"
              placeholder="مثال: تصريح مطار / صيانة دورية خاصة"
              value={newCustomLabel}
              onChange={(e) => setNewCustomLabel(e.target.value)}
            />
            <Button type="submit" variant="emerald" size="sm" disabled={savingCustom} className="h-[42px]">
              <Plus className="w-4 h-4" />
              {savingCustom ? 'جاري الإضافة...' : 'إضافة فئة'}
            </Button>
          </form>
          {customExpenseCategories.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-1">
              {customExpenseCategories.map((c) => (
                <span
                  key={c.id}
                  className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-slate-100 dark:bg-navy-800 text-xs font-semibold text-slate-800 dark:text-slate-200"
                >
                  <ExpenseGroupIcon groupId={c.groupId} className="w-3.5 h-3.5" />
                  <span>{c.label}</span>
                  <button
                    type="button"
                    onClick={() => handleDeleteCustomCategory(c.id)}
                    className="text-rose-500 hover:text-rose-400"
                    aria-label={`حذف ${c.label}`}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* KPI Summary Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <StatCard
          compact
          title="مصاريف العربية (الشهر)"
          value={formatEGP(expenseAnalytics.monthlyExpenses)}
          subtitle={`بنزين الشهر: ${formatEGP(expenseAnalytics.monthlyFuelExpenses)}`}
          tone="loss"
          icon={<Calendar className="w-4 h-4" />}
        />
        <StatCard
          compact
          title="مصاريف العربية (السنة)"
          value={formatEGP(expenseAnalytics.yearlyExpenses)}
          subtitle={`الإجمالي الكلي: ${formatEGP(expenseAnalytics.totalExpenses)}`}
          tone="warn"
          icon={<Wallet className="w-4 h-4" />}
        />
        <StatCard
          compact
          title="تكلفة المصاريف / كم"
          value={
            expenseAnalytics.totalTrackedKm > 0
              ? `${formatEGP(expenseAnalytics.expenseCostPerKm)}`
              : '—'
          }
          subtitle={
            expenseAnalytics.totalTrackedKm > 0
              ? `على ${formatNumber(expenseAnalytics.totalTrackedKm, 0)} كم مسجلة`
              : 'سجّل رحلات للحساب'
          }
          icon={<Gauge className="w-4 h-4" />}
        />
        <StatCard
          compact
          title="التنبيهات (متأخر / قادم)"
          value={`${overdueReminders.length} / ${upcomingReminders.length}`}
          subtitle={
            overdueReminders.length > 0
              ? `${overdueReminders.length} موعد متأخر يحتاج متابعة`
              : upcomingReminders.length > 0
                ? `${upcomingReminders.length} موعد قريب`
                : 'كل المواعيد منتظمة'
          }
          tone={
            overdueReminders.length > 0
              ? 'loss'
              : upcomingReminders.length > 0
                ? 'warn'
                : 'profit'
          }
          icon={<AlertTriangle className="w-4 h-4" />}
        />
      </div>

      {/* Category Breakdown + Monthly Expense Trends */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <Card className="lg:col-span-6 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              المصاريف حسب التصنيف
            </h2>
            {groupFilter !== 'all' && (
              <button
                type="button"
                onClick={() => {
                  setGroupFilter('all');
                  setSubcategoryFilter('all');
                }}
                className="text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:underline"
              >
                عرض الكل
              </button>
            )}
          </div>

          <div className="space-y-2.5">
            {expenseAnalytics.byGroup.map((grp) => {
              const style = EXPENSE_GROUP_STYLES[grp.groupId];
              const isSelected = groupFilter === grp.groupId;
              return (
                <button
                  key={grp.groupId}
                  type="button"
                  onClick={() => {
                    const next = isSelected ? 'all' : grp.groupId;
                    setGroupFilter(next);
                    setSubcategoryFilter('all');
                  }}
                  className={`w-full text-right p-3 rounded-xl border transition-all ${
                    isSelected
                      ? `${style.bgClass} ${style.borderClass} ring-1 ring-emerald-500/40`
                      : 'bg-slate-50 dark:bg-navy-950/60 border-slate-200/80 dark:border-navy-800 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
                      <ExpenseGroupIcon groupId={grp.groupId} className="w-4 h-4 shrink-0" />
                      <span>{grp.label}</span>
                      <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400">
                        ({grp.count})
                      </span>
                    </span>
                    <span className="num-tabular font-extrabold text-slate-900 dark:text-white">
                      {formatEGP(grp.amount)}{' '}
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        ({formatNumber(grp.percentage, 0)}%)
                      </span>
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 rounded-full bg-slate-200 dark:bg-navy-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${style.barClass}`}
                      style={{ width: `${Math.min(100, grp.percentage)}%` }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        </Card>

        <Card className="lg:col-span-6">
          <div className="mb-3">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              تطور المصاريف الشهرية (آخر 6 أشهر)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              مصاريف العربية مقارنةً بإنفاق البنزين المسجل (معروضين بشكل منفصل بدون تكرار)
            </p>
          </div>
          <div className="h-72 w-full" dir="ltr">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={expenseAnalytics.monthlyTrends}
                margin={{ top: 8, right: 8, left: -12, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.2} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} />
                <Tooltip
                  formatter={(value: number, name: string) => [
                    formatEGP(value),
                    name === 'vehicleExpenses' ? 'مصاريف العربية' : 'البنزين',
                  ]}
                  contentStyle={{
                    backgroundColor: '#0b152c',
                    borderColor: '#1d3260',
                    borderRadius: '12px',
                    color: '#f8fafc',
                  }}
                />
                <Legend
                  formatter={(value) =>
                    value === 'vehicleExpenses' ? 'مصاريف العربية' : 'البنزين (Fuel)'
                  }
                />
                <Bar dataKey="vehicleExpenses" fill="#f43f5e" radius={[4, 4, 0, 0]} />
                <Bar dataKey="fuelExpenses" fill="#f59e0b" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      </div>

      {/* Upcoming & Overdue Reminders */}
      {maintenanceReminders.length > 0 && (
        <Card>
          <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3 flex items-center gap-2">
            <Clock className="w-5 h-5 text-amber-500" />
            التنبيهات والمواعيد القادمة والمتأخرة ({maintenanceReminders.length})
          </h2>
          <div className="space-y-2.5">
            {maintenanceReminders.map((rem) => {
              const cls = resolveExpenseClassification(rem.record, customExpenseCategories);
              return (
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
                          ? 'متأخر'
                          : rem.status === 'upcoming'
                            ? 'قريب'
                            : 'مجدول'}
                      </Badge>
                      <ExpenseGroupIcon groupId={cls.groupId} className="w-4 h-4 shrink-0" />
                      <span className="text-sm font-bold text-slate-900 dark:text-white">
                        {cls.subcategoryLabel}
                        {rem.record.description && rem.record.description !== cls.subcategoryLabel
                          ? ` — ${rem.record.description}`
                          : ''}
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
              );
            })}
          </div>
        </Card>
      )}

      {/* History with Group, Subcategory, Search Filter */}
      <Card>
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 mb-4">
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            سجل مصاريف العربية ({filteredRecords.length})
          </h2>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                placeholder="ابحث بالوصف أو البند..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full rounded-xl bg-slate-50 dark:bg-navy-950 border border-slate-300 dark:border-navy-700 pr-8 pl-3 py-1.5 text-xs"
              />
            </div>

            <select
              value={groupFilter}
              onChange={(e) => {
                setGroupFilter(e.target.value as 'all' | ExpenseGroupId);
                setSubcategoryFilter('all');
              }}
              aria-label="تصفية حسب التصنيف"
              className="rounded-xl bg-slate-50 dark:bg-navy-950 border border-slate-300 dark:border-navy-700 px-3 py-1.5 text-xs font-semibold"
            >
              <option value="all">جميع التصنيفات</option>
              {EXPENSE_GROUPS.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.label}
                </option>
              ))}
            </select>

            {groupFilter !== 'all' && (
              <select
                value={subcategoryFilter}
                onChange={(e) => setSubcategoryFilter(e.target.value)}
                aria-label="تصفية حسب البند"
                className="rounded-xl bg-slate-50 dark:bg-navy-950 border border-slate-300 dark:border-navy-700 px-3 py-1.5 text-xs font-semibold"
              >
                <option value="all">كل البنود</option>
                {availableSubcategories.map((sub) => (
                  <option key={sub.id} value={sub.id}>
                    {sub.label}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {filteredRecords.length === 0 ? (
          <EmptyState
            icon={<Wrench className="w-6 h-6" />}
            title="لا توجد مصاريف مسجلة"
            description="سجّل مصاريف الصيانة أو الكاوتش أو النظافة أو التراخيص أو التشغيل لمتابعة تكلفة السيارة بدقة."
            action={
              <Button variant="emerald" size="sm" onClick={() => setModalOpen(true)}>
                <Plus className="w-4 h-4" />
                إضافة مصروف
              </Button>
            }
          />
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-navy-800">
            {filteredRecords.map((rec) => {
              const cls = resolveExpenseClassification(rec, customExpenseCategories);
              return (
                <div
                  key={rec.id}
                  className="py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <div
                      className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 mt-0.5 ${
                        EXPENSE_GROUP_STYLES[cls.groupId].bgClass
                      } ${EXPENSE_GROUP_STYLES[cls.groupId].borderClass}`}
                    >
                      <ExpenseGroupIcon groupId={cls.groupId} className="w-4 h-4" />
                    </div>
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Badge tone="navy">{cls.subcategoryLabel}</Badge>
                        <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                          {cls.groupLabel}
                        </span>
                        <span className="text-xs text-slate-500 dark:text-slate-400">
                          • {formatDateEgypt(rec.date)}
                          {rec.odometer > 0 ? ` • ${formatNumber(rec.odometer, 0)} كم` : ''}
                        </span>
                        {rec.recurrence?.enabled && (
                          <Badge tone="warn">
                            <Repeat className="w-3 h-3" />
                            متكرر
                          </Badge>
                        )}
                        {rec.completed && <Badge tone="profit">مكتمل</Badge>}
                      </div>
                      <div className="text-sm font-bold text-slate-900 dark:text-white break-words">
                        {rec.description || cls.subcategoryLabel}
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
                        {rec.serviceProvider && <span>الجهة: {rec.serviceProvider}</span>}
                        {rec.attachment && (
                          <button
                            type="button"
                            onClick={() => setPreviewAttachment(rec.attachment!)}
                            className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-semibold hover:underline"
                          >
                            <ImageIcon className="w-3.5 h-3.5" />
                            عرض الإيصال
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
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
              );
            })}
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

      <Modal
        open={Boolean(previewAttachment)}
        onClose={() => setPreviewAttachment(null)}
        title={previewAttachment?.name || 'صورة الإيصال'}
        maxWidth="md"
      >
        {previewAttachment &&
          (previewAttachment.mimeType.startsWith('image/') ? (
            <img
              src={previewAttachment.dataUrl}
              alt={previewAttachment.name}
              className="w-full max-h-[70vh] object-contain rounded-xl border border-slate-200 dark:border-navy-800"
            />
          ) : (
            <div className="text-center py-6 space-y-3 text-xs text-slate-600 dark:text-slate-300">
              <p>{previewAttachment.name}</p>
              <a
                href={previewAttachment.dataUrl}
                download={previewAttachment.name}
                className="inline-flex items-center justify-center px-4 py-2 rounded-xl bg-emerald-600 text-white font-bold"
              >
                تحميل المرفق
              </a>
            </div>
          ))}
      </Modal>

      <ConfirmDialog
        open={Boolean(deletingRecord)}
        onClose={() => setDeletingRecord(null)}
        onConfirm={handleDelete}
        title="حذف سجل المصروف"
        message="هل أنت متأكد من حذف سجل المصروف هذا؟"
        confirmLabel="حذف"
      />
    </div>
  );
};

export const VehicleExpensesPage = MaintenancePage;
