import React, { useMemo, useState } from 'react';
import { Fuel, Plus, Edit3, Trash2, Gauge, Droplets, Wallet, Info } from 'lucide-react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { useAppData } from '../hooks/useAppData';
import { db } from '../db/database';
import { useToast } from '../context/ToastContext';
import {
  formatDateEgypt,
  formatDateTimeEgypt,
  formatEGP,
  formatNumber,
} from '../utils/formatters';
import { PageHeader } from '../components/layout/PageHeader';
import { StatCard } from '../components/ui/StatCard';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { EmptyState } from '../components/ui/EmptyState';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { FuelFormModal } from '../components/fuel/FuelFormModal';
import type { FuelRecord } from '../types/models';

export const FuelPage: React.FC = () => {
  const { fuelRecords, fuelAnalytics, settings } = useAppData();
  const { showToast } = useToast();

  const [modalOpen, setModalOpen] = useState(false);
  const [editingRecord, setEditingRecord] = useState<FuelRecord | null>(null);
  const [deletingRecord, setDeletingRecord] = useState<FuelRecord | null>(null);

  const priceHistoryData = useMemo(() => {
    return [...fuelRecords]
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
      .map((r) => ({
        date: formatDateEgypt(r.date),
        price: r.pricePerLiter,
      }));
  }, [fuelRecords]);

  const handleDelete = async () => {
    if (!deletingRecord) return;
    await db.fuelRecords.delete(deletingRecord.id);
    showToast('تم حذف سجل البنزين.');
    setDeletingRecord(null);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="متابعة البنزين والاستهلاك"
        subtitle="حساب دقيق لاستهلاك الوقود بطريقة التفويل الكامل (Full-to-Full)"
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
            تسجيل تفويل جديد
          </Button>
        }
      />

      {/* Accounting Mode Notice */}
      <div className="p-3.5 rounded-xl bg-navy-50 dark:bg-navy-900 border border-navy-200 dark:border-navy-700/80 flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300">
        <Info className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
        <span>
          {settings.accountingMode === 'per_km'
            ? 'أنت تستخدم حالياً (وضع التكلفة لكل كيلومتر): يتم تسجيل البنزين للمراقبة وتحليل الاستهلاك الحقيقي ولا يتم خصمه مرة ثانية من أرباح الرحلات.'
            : 'أنت تستخدم حالياً (وضع التكلفة الفعلية التفصيلية): يتم استخدام متوسط الاستهلاك الفعلي وسعر البنزين لحساب تكلفة الوقود بدقة دون تكرار.'}
        </span>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <StatCard
          compact
          title="متوسط الاستهلاك الفعلي"
          value={
            fuelAnalytics.averageConsumptionPer100Km !== null
              ? `${formatNumber(fuelAnalytics.averageConsumptionPer100Km, 1)} لتر/100كم`
              : 'غير متاح بعد'
          }
          subtitle={
            fuelAnalytics.averageConsumptionPer100Km !== null
              ? `بناءً على ${fuelAnalytics.fullToFullPoints.length} قياس تفويل كامل`
              : 'سجّل تفويلتين كاملتين متتاليتين'
          }
          icon={<Gauge className="w-4 h-4" />}
        />
        <StatCard
          compact
          title="تكلفة البنزين الفعلية / كم"
          value={
            fuelAnalytics.actualFuelCostPerKm !== null
              ? formatEGP(fuelAnalytics.actualFuelCostPerKm)
              : 'غير متاح بعد'
          }
          subtitle={
            fuelAnalytics.latestPricePerLiter
              ? `آخر سعر لتر: ${formatEGP(fuelAnalytics.latestPricePerLiter)}`
              : `السعر الافتراضي: ${formatEGP(settings.fuelPrice)}`
          }
          tone="warn"
          icon={<Fuel className="w-4 h-4" />}
        />
        <StatCard
          compact
          title="إنفاق البنزين هذا الشهر"
          value={formatEGP(fuelAnalytics.monthlySpending)}
          subtitle={`الإجمالي الكلي: ${formatEGP(fuelAnalytics.totalSpending)}`}
          tone="loss"
          icon={<Wallet className="w-4 h-4" />}
        />
        <StatCard
          compact
          title="إجمالي اللترات المشتراة"
          value={`${formatNumber(fuelAnalytics.totalLiters, 1)} لتر`}
          subtitle={
            fuelAnalytics.latestOdometer
              ? `آخر قراءة عداد: ${formatNumber(fuelAnalytics.latestOdometer, 0)} كم`
              : 'لا توجد قراءة عداد'
          }
          icon={<Droplets className="w-4 h-4" />}
        />
      </div>

      {/* Charts */}
      {(fuelAnalytics.fullToFullPoints.length > 0 || priceHistoryData.length > 1) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {fuelAnalytics.fullToFullPoints.length > 0 && (
            <Card>
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">
                اتجاه استهلاك البنزين (لتر / 100 كم)
              </h2>
              <div className="h-56 w-full" dir="ltr">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart
                    data={fuelAnalytics.fullToFullPoints.map((p) => ({
                      date: formatDateEgypt(p.date),
                      consumption: p.consumptionPer100Km,
                    }))}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.2} />
                    <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} />
                    <Tooltip
                      formatter={(v: number) => [`${v} لتر/100كم`, 'الاستهلاك']}
                      contentStyle={{
                        backgroundColor: '#0b152c',
                        borderColor: '#1d3260',
                        borderRadius: '12px',
                        color: '#f8fafc',
                      }}
                    />
                    <Line
                      type="monotone"
                      dataKey="consumption"
                      stroke="#10b981"
                      strokeWidth={2.5}
                      dot={{ r: 4, fill: '#10b981' }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </Card>
          )}

          {priceHistoryData.length > 1 && (
            <Card>
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">
                تاريخ سعر لتر البنزين (ج.م)
              </h2>
              <div className="h-56 w-full" dir="ltr">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={priceHistoryData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.2} />
                    <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} />
                    <Tooltip
                      formatter={(v: number) => [formatEGP(v), 'سعر اللتر']}
                      contentStyle={{
                        backgroundColor: '#0b152c',
                        borderColor: '#1d3260',
                        borderRadius: '12px',
                        color: '#f8fafc',
                      }}
                    />
                    <Line
                      type="monotone"
                      dataKey="price"
                      stroke="#f59e0b"
                      strokeWidth={2.5}
                      dot={{ r: 4, fill: '#f59e0b' }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </Card>
          )}
        </div>
      )}

      {/* Records List */}
      <Card>
        <h2 className="text-base font-bold text-slate-900 dark:text-white mb-3">
          سجل عمليات التفويل ({fuelRecords.length})
        </h2>
        {fuelRecords.length === 0 ? (
          <EmptyState
            icon={<Fuel className="w-6 h-6" />}
            title="لا توجد عمليات تفويل مسجلة"
            description="سجّل كل عملية تفويل مع قراءة العداد لحساب الاستهلاك الفعلي لسيارتك."
            action={
              <Button variant="emerald" size="sm" onClick={() => setModalOpen(true)}>
                <Plus className="w-4 h-4" />
                تسجيل أول تفويل
              </Button>
            }
          />
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-navy-800">
            {fuelRecords.map((rec) => (
              <div
                key={rec.id}
                className="py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge tone={rec.fullTank ? 'profit' : 'warn'}>
                      {rec.fullTank ? 'تفويل كامل' : 'تفويل جزئي'}
                    </Badge>
                    <Badge tone="neutral">{rec.fuelType}</Badge>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {formatDateTimeEgypt(rec.date)}
                    </span>
                  </div>
                  <div className="text-sm font-bold text-slate-900 dark:text-white num-tabular">
                    {formatNumber(rec.liters, 2)} لتر × {formatEGP(rec.pricePerLiter)} • العداد:{' '}
                    {formatNumber(rec.odometer, 0)} كم
                  </div>
                  {rec.notes && (
                    <div className="text-xs text-slate-500 dark:text-slate-400">{rec.notes}</div>
                  )}
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-3">
                  <div className="num-tabular text-base font-extrabold text-slate-900 dark:text-white">
                    {formatEGP(rec.totalCost)}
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

      <FuelFormModal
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
        title="حذف سجل البنزين"
        message="هل أنت متأكد من حذف عملية التفويل هذه؟ سيتم إعادة حساب متوسط الاستهلاك تلقائياً."
        confirmLabel="حذف"
      />
    </div>
  );
};
