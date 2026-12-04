import React, { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowRight,
  Plus,
  Edit3,
  Trash2,
  MapPin,
  Car,
  AlertCircle,
  Clock,
  FileText,
} from 'lucide-react';
import { useAppData } from '../hooks/useAppData';
import { db, deleteTripWithMovements } from '../db/database';
import { useToast } from '../context/ToastContext';
import { calculateTripBreakdown, round2 } from '../utils/calculations';
import {
  formatDateTimeEgypt,
  formatEGP,
  formatKm,
  formatNumber,
  PLATFORM_LABELS,
} from '../utils/formatters';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { TripFormModal } from '../components/trips/TripFormModal';
import { EmptyMovementModal } from '../components/trips/EmptyMovementModal';
import type { EmptyMovement } from '../types/models';

export const TripDetailPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { trips, movementsByTripId, settings, fuelAnalytics } = useAppData();
  const { showToast } = useToast();

  const [editModalOpen, setEditModalOpen] = useState(false);
  const [emptyModalOpen, setEmptyModalOpen] = useState(false);
  const [editingMovement, setEditingMovement] = useState<EmptyMovement | null>(null);
  const [deleteTripConfirm, setDeleteTripConfirm] = useState(false);
  const [deletingMovement, setDeletingMovement] = useState<EmptyMovement | null>(null);
  const [busy, setBusy] = useState(false);

  const trip = useMemo(() => trips.find((t) => t.id === id), [trips, id]);
  const linkedMovements = useMemo(
    () => (trip ? movementsByTripId.get(trip.id) ?? [] : []),
    [trip, movementsByTripId]
  );

  const breakdown = useMemo(() => {
    if (!trip) return null;
    return calculateTripBreakdown(trip, linkedMovements, {
      actualFuelCostPerKm: fuelAnalytics.actualFuelCostPerKm,
      settings,
    });
  }, [trip, linkedMovements, settings, fuelAnalytics.actualFuelCostPerKm]);

  if (!trip || !breakdown) {
    return (
      <Card className="text-center py-12 space-y-3">
        <AlertCircle className="w-10 h-10 mx-auto text-slate-400" />
        <h2 className="text-lg font-bold text-slate-900 dark:text-white">الرحلة غير موجودة</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          ربما تم حذف هذه الرحلة أو أن الرابط غير صحيح.
        </p>
        <Link to="/trips">
          <Button variant="secondary">العودة إلى سجل الرحلات</Button>
        </Link>
      </Card>
    );
  }

  const handleDeleteTrip = async () => {
    setBusy(true);
    try {
      await deleteTripWithMovements(trip.id);
      showToast('تم حذف الرحلة وجميع الحركات الفاضية المرتبطة بها.');
      navigate('/trips');
    } catch (err) {
      console.error(err);
      showToast('تعذر حذف الرحلة.', 'error');
    } finally {
      setBusy(false);
      setDeleteTripConfirm(false);
    }
  };

  const handleDeleteMovement = async () => {
    if (!deletingMovement) return;
    setBusy(true);
    try {
      await db.emptyMovements.delete(deletingMovement.id);
      showToast('تم حذف الحركة الفاضية وإعادة حساب ربح الرحلة.');
    } catch (err) {
      console.error(err);
      showToast('تعذر حذف الحركة الفاضية.', 'error');
    } finally {
      setBusy(false);
      setDeletingMovement(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/trips"
          className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-600 dark:text-slate-300 hover:text-emerald-500 transition-colors"
        >
          <ArrowRight className="w-4 h-4" />
          العودة للرحلات
        </Link>

        <div className="flex items-center gap-2 flex-wrap">
          <Button
            variant="emerald"
            size="sm"
            onClick={() => {
              setEditingMovement(null);
              setEmptyModalOpen(true);
            }}
          >
            <Plus className="w-4 h-4" />
            إضافة حركة فاضية
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setEditModalOpen(true)}>
            <Edit3 className="w-4 h-4" />
            تعديل
          </Button>
          <Button variant="danger" size="sm" onClick={() => setDeleteTripConfirm(true)}>
            <Trash2 className="w-4 h-4" />
            حذف
          </Button>
        </div>
      </div>

      {/* Main Summary Card */}
      <Card
        className={`border-2 ${
          breakdown.finalProfit > 0
            ? 'border-emerald-500/35'
            : breakdown.finalProfit < 0
              ? 'border-rose-500/35'
              : 'border-amber-500/35'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap">
              <Badge tone="navy">{PLATFORM_LABELS[trip.platform]}</Badge>
              <span className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
                <Clock className="w-3.5 h-3.5" />
                {formatDateTimeEgypt(trip.date)}
              </span>
            </div>
            <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white flex items-center gap-2 flex-wrap">
              <MapPin className="w-5 h-5 text-emerald-500 shrink-0" />
              <span>{trip.pickup}</span>
              <span className="text-slate-400">←</span>
              <span>{trip.destination}</span>
            </h1>
            {trip.notes && (
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 flex items-center gap-1.5 pt-1">
                <FileText className="w-4 h-4 text-slate-400 shrink-0" />
                {trip.notes}
              </p>
            )}
          </div>

          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-navy-950/80 border border-slate-200 dark:border-navy-800 sm:min-w-[220px] text-right sm:text-left">
            <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              صافي الربح النهائي (بعد الحركات الفاضية)
            </div>
            <div
              className={`num-tabular text-3xl font-extrabold mt-1 ${
                breakdown.finalProfit > 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : breakdown.finalProfit < 0
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-amber-600 dark:text-amber-400'
              }`}
            >
              {formatEGP(breakdown.finalProfit, true)}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 num-tabular">
              {formatEGP(breakdown.profitPerKm, true)} / كم • هامش {formatNumber(breakdown.profitMargin, 1)}%
            </div>
          </div>
        </div>

        {/* Financial Breakdown Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-5 pt-5 border-t border-slate-100 dark:border-navy-800 text-xs">
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-navy-950/60">
            <div className="text-slate-500 dark:text-slate-400">الأجرة الإجمالية</div>
            <div className="num-tabular text-sm font-extrabold text-slate-900 dark:text-white mt-0.5">
              {formatEGP(breakdown.grossFare)}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-navy-950/60">
            <div className="text-slate-500 dark:text-slate-400">
              العمولة ({trip.commissionRateSnapshot}%)
            </div>
            <div className="num-tabular text-sm font-extrabold text-amber-600 dark:text-amber-400 mt-0.5">
              -{formatEGP(breakdown.commission)}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-navy-950/60">
            <div className="text-slate-500 dark:text-slate-400">
              تكلفة المسافة المدفوعة ({formatKm(breakdown.paidDistance)})
            </div>
            <div className="num-tabular text-sm font-extrabold text-rose-600 dark:text-rose-400 mt-0.5">
              -{formatEGP(breakdown.paidOperatingCost)}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-navy-950/60">
            <div className="text-slate-500 dark:text-slate-400">الربح المبدئي (قبل الفاضي)</div>
            <div
              className={`num-tabular text-sm font-extrabold mt-0.5 ${
                breakdown.initialProfit >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {formatEGP(breakdown.initialProfit, true)}
            </div>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 px-1">
          <span>
            لقطة الإعدادات المحفوظة للرحلة: عمولة {trip.commissionRateSnapshot}% • تكلفة{' '}
            {breakdown.costPerKmUsed} ج.م/كم (
            {breakdown.accountingMode === 'per_km' ? 'حسب الكيلومتر' : 'بنزين فعلي'})
          </span>
          <span className="num-tabular font-semibold">
            إجمالي المسافة: {formatKm(breakdown.totalDistance)} ({formatKm(breakdown.paidDistance)}{' '}
            مدفوع + {formatKm(breakdown.emptyDistance)} فاضي)
          </span>
        </div>
      </Card>

      {/* Linked Empty Movements Section */}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Car className="w-5 h-5 text-amber-500" />
              الحركات الفاضية المرتبطة ({breakdown.emptyMovements.length})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              إجمالي تكلفة الحركات الفاضية:{' '}
              <strong className="text-rose-600 dark:text-rose-400 num-tabular">
                -{formatEGP(breakdown.emptyOperatingCost)}
              </strong>{' '}
              ({formatKm(breakdown.emptyDistance)}) — لا تُحتسب كرحلات مدفوعة ولا تُكرر العمولة.
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setEditingMovement(null);
              setEmptyModalOpen(true);
            }}
          >
            <Plus className="w-4 h-4" />
            إضافة حركة فاضية
          </Button>
        </div>

        {breakdown.emptyMovements.length === 0 ? (
          <div className="p-6 text-center rounded-xl border border-dashed border-slate-300 dark:border-navy-700 text-xs text-slate-500 dark:text-slate-400">
            لا توجد حركات فاضية مرتبطة بهذه الرحلة. إذا عدت فاضياً بعد توصيل الراكب، اضغط على
            &laquo;إضافة حركة فاضية&raquo; لحساب الربح الحقيقي.
          </div>
        ) : (
          <div className="space-y-2.5">
            {breakdown.emptyMovements.map((mov) => {
              const movCost = round2(mov.distance * breakdown.costPerKmUsed);
              return (
                <div
                  key={mov.id}
                  className="p-3.5 rounded-xl bg-amber-500/5 border border-amber-500/25 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Badge tone="warn">حركة فاضية • {formatKm(mov.distance)}</Badge>
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        {formatDateTimeEgypt(mov.date)}
                      </span>
                    </div>
                    {(mov.startLocation || mov.destination) && (
                      <div className="text-sm font-bold text-slate-800 dark:text-slate-100">
                        {mov.startLocation || '—'} ← {mov.destination || '—'}
                      </div>
                    )}
                    {mov.notes && (
                      <div className="text-xs text-slate-500 dark:text-slate-400">{mov.notes}</div>
                    )}
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-3">
                    <div className="text-left">
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">التكلفة المخصومة</div>
                      <div className="num-tabular text-sm font-extrabold text-rose-600 dark:text-rose-400">
                        -{formatEGP(movCost)}
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingMovement(mov);
                          setEmptyModalOpen(true);
                        }}
                        className="p-2 rounded-lg hover:bg-slate-200/70 dark:hover:bg-navy-800 text-slate-600 dark:text-slate-300"
                        aria-label="تعديل الحركة الفاضية"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletingMovement(mov)}
                        className="p-2 rounded-lg hover:bg-rose-500/15 text-rose-600 dark:text-rose-400"
                        aria-label="حذف الحركة الفاضية"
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

      <TripFormModal open={editModalOpen} onClose={() => setEditModalOpen(false)} editingTrip={trip} />

      <EmptyMovementModal
        open={emptyModalOpen}
        onClose={() => {
          setEmptyModalOpen(false);
          setEditingMovement(null);
        }}
        trip={trip}
        editingMovement={editingMovement}
      />

      <ConfirmDialog
        open={deleteTripConfirm}
        onClose={() => setDeleteTripConfirm(false)}
        onConfirm={handleDeleteTrip}
        loading={busy}
        title="حذف الرحلة"
        message={`هل أنت متأكد من حذف رحلة (${trip.pickup} ← ${trip.destination})؟ سيتم أيضاً حذف جميع الحركات الفاضية المرتبطة بها (${breakdown.emptyMovements.length}).`}
        confirmLabel="نعم، احذف الرحلة"
      />

      <ConfirmDialog
        open={Boolean(deletingMovement)}
        onClose={() => setDeletingMovement(null)}
        onConfirm={handleDeleteMovement}
        loading={busy}
        title="حذف الحركة الفاضية"
        message="هل أنت متأكد من حذف هذه الحركة الفاضية؟ سيتم إعادة حساب صافي ربح الرحلة تلقائياً."
        confirmLabel="حذف"
      />
    </div>
  );
};
