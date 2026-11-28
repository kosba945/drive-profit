import React, { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Shield,
  KeyRound,
  Plus,
  Search,
  RefreshCw,
  LogOut,
  Copy,
  Check,
  Edit3,
  Ban,
  RotateCcw,
  Smartphone,
  AlertTriangle,
  ArrowRight,
  Loader2,
  Sun,
  Moon,
  Lock,
} from 'lucide-react';
import {
  AdminAuthError,
  AdminLicenseService,
  type AdminAuthSession,
  type AdminLicenseRecord,
} from '../license/adminService';
import { useTheme } from '../context/ThemeContext';
import { useToast } from '../context/ToastContext';
import { formatDateTimeEgypt } from '../utils/formatters';
import { Card } from '../components/ui/Card';
import { StatCard } from '../components/ui/StatCard';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Badge } from '../components/ui/Badge';
import { Modal } from '../components/ui/Modal';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { EmptyState } from '../components/ui/EmptyState';

type StatusFilter = 'all' | 'used' | 'unused' | 'revoked';

type PendingAction =
  | { type: 'revoke'; license: AdminLicenseRecord }
  | { type: 'restore'; license: AdminLicenseRecord }
  | { type: 'reset_device'; license: AdminLicenseRecord };

function getActiveDevice(license: AdminLicenseRecord) {
  return license.license_activations?.find((a) => a.is_active) ?? null;
}

export const AdminPage: React.FC = () => {
  const service = useMemo(() => new AdminLicenseService(), []);
  const { theme, toggleTheme } = useTheme();
  const { showToast } = useToast();

  // Owner auth session (kept in memory only — cleared on logout or 401/403)
  const [session, setSession] = useState<AdminAuthSession | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  // Dashboard state
  const [licenses, setLicenses] = useState<AdminLicenseRecord[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  // Generate modal state
  const [generateOpen, setGenerateOpen] = useState(false);
  const [genName, setGenName] = useState('');
  const [genContact, setGenContact] = useState('');
  const [genNotes, setGenNotes] = useState('');
  const [generating, setGenerating] = useState(false);

  // One-time plaintext key display modal (discarded immediately on close)
  const [generatedKeyOnce, setGeneratedKeyOnce] = useState<{
    key: string;
    customerName: string | null;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  // Edit customer info modal
  const [editingLicense, setEditingLicense] = useState<AdminLicenseRecord | null>(null);
  const [editName, setEditName] = useState('');
  const [editContact, setEditContact] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Destructive action confirm dialog
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  const handleAuthFailure = useCallback(
    (err: unknown) => {
      if (err instanceof AdminAuthError && (err.code === 'UNAUTHORIZED' || err.code === 'FORBIDDEN')) {
        setSession(null);
        setLicenses([]);
        setLoginError(err.message);
        return;
      }
      showToast(err instanceof Error ? err.message : 'حدث خطأ غير متوقع.', 'error');
    },
    [showToast]
  );

  const fetchLicenses = useCallback(
    async (token: string) => {
      setLoadingList(true);
      try {
        const list = await service.listLicenses(token);
        setLicenses(list);
      } catch (err) {
        handleAuthFailure(err);
      } finally {
        setLoadingList(false);
      }
    },
    [service, handleAuthFailure]
  );

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (signingIn) return;
    setLoginError(null);

    if (!email.trim() || !password) {
      setLoginError('يرجى إدخال البريد الإلكتروني وكلمة المرور.');
      return;
    }

    setSigningIn(true);
    try {
      const authSession = await service.signInOwner(email, password);
      setSession(authSession);
      setPassword('');
      await fetchLicenses(authSession.accessToken);
      showToast('تم تسجيل الدخول كمالك بنجاح.');
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'فشل تسجيل الدخول.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    if (session) {
      await service.signOut(session.accessToken);
    }
    setSession(null);
    setLicenses([]);
    setGeneratedKeyOnce(null);
    showToast('تم تسجيل الخروج من لوحة الإدارة.', 'info');
  };

  const handleGenerateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || generating) return;
    setGenerating(true);
    try {
      const { licenseKey, license } = await service.generateLicense(session.accessToken, {
        customerName: genName,
        customerContact: genContact,
        notes: genNotes,
      });
      setGenerateOpen(false);
      setGenName('');
      setGenContact('');
      setGenNotes('');
      setGeneratedKeyOnce({ key: licenseKey, customerName: license.customer_name });
      setCopiedKey(false);
      await fetchLicenses(session.accessToken);
    } catch (err) {
      handleAuthFailure(err);
    } finally {
      setGenerating(false);
    }
  };

  const openEditModal = (lic: AdminLicenseRecord) => {
    setEditingLicense(lic);
    setEditName(lic.customer_name ?? '');
    setEditContact(lic.customer_contact ?? '');
    setEditNotes(lic.notes ?? '');
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !editingLicense || savingEdit) return;
    setSavingEdit(true);
    try {
      await service.updateLicense(session.accessToken, editingLicense.id, {
        customerName: editName,
        customerContact: editContact,
        notes: editNotes,
      });
      showToast('تم تحديث بيانات العميل بنجاح.');
      setEditingLicense(null);
      await fetchLicenses(session.accessToken);
    } catch (err) {
      handleAuthFailure(err);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmAction = async () => {
    if (!session || !pendingAction || actionBusy) return;
    setActionBusy(true);
    try {
      if (pendingAction.type === 'revoke') {
        await service.revokeLicense(session.accessToken, pendingAction.license.id);
        showToast('تم إلغاء الترخيص وإيقاف الجهاز المرتبط به.');
      } else if (pendingAction.type === 'restore') {
        await service.restoreLicense(session.accessToken, pendingAction.license.id);
        showToast('تم استعادة الترخيص ليصبح نشطاً مرة أخرى.');
      } else if (pendingAction.type === 'reset_device') {
        await service.resetDeviceActivation(session.accessToken, pendingAction.license.id);
        showToast('تم إعادة ضبط الجهاز بنجاح — يمكن للعميل التفعيل على جهاز جديد الآن.');
      }
      setPendingAction(null);
      await fetchLicenses(session.accessToken);
    } catch (err) {
      handleAuthFailure(err);
    } finally {
      setActionBusy(false);
    }
  };

  const stats = useMemo(() => {
    let used = 0;
    let unused = 0;
    let revoked = 0;
    for (const lic of licenses) {
      if (lic.status === 'revoked') {
        revoked++;
      } else if (getActiveDevice(lic)) {
        used++;
      } else {
        unused++;
      }
    }
    return { total: licenses.length, used, unused, revoked };
  }, [licenses]);

  const filteredLicenses = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return licenses.filter((lic) => {
      const activeDev = getActiveDevice(lic);

      if (statusFilter === 'revoked' && lic.status !== 'revoked') return false;
      if (statusFilter === 'used' && (lic.status === 'revoked' || !activeDev)) return false;
      if (statusFilter === 'unused' && (lic.status === 'revoked' || Boolean(activeDev))) return false;

      if (q) {
        const hay = [
          lic.key_prefix,
          lic.customer_name ?? '',
          lic.customer_contact ?? '',
          lic.notes ?? '',
          activeDev?.device_id ?? '',
          activeDev?.device_label ?? '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [licenses, searchQuery, statusFilter]);

  // ── Unauthenticated Owner Login Screen ────────────────────────────────────
  if (!session) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-navy-950 text-slate-900 dark:text-slate-100 flex flex-col items-center justify-center p-4 relative">
        <button
          type="button"
          onClick={toggleTheme}
          className="absolute top-4 left-4 p-2.5 rounded-xl bg-white dark:bg-navy-900 border border-slate-200 dark:border-navy-700 text-slate-600 dark:text-slate-200"
          aria-label="تبديل المظهر"
        >
          {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
        </button>

        <div className="w-full max-w-md space-y-5">
          <div className="text-center space-y-2">
            <div className="w-16 h-16 mx-auto rounded-2xl bg-navy-800 dark:bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shadow-lg">
              <Shield className="w-8 h-8 text-emerald-400" />
            </div>
            <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">
              إدارة تراخيص Drive Profit
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              لوحة خاصة بالمالك فقط — محمية بمصادقة Supabase Auth والتحقق من الصلاحية على الخادم
            </p>
          </div>

          <Card padding="lg" className="space-y-4">
            {!service.isConfigured() && (
              <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-start gap-2.5 text-xs text-amber-800 dark:text-amber-200">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  إعدادات Supabase غير مكتملة (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`).
                </span>
              </div>
            )}

            {loginError && (
              <div
                role="alert"
                className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-start gap-2.5 text-xs font-semibold text-rose-700 dark:text-rose-300"
              >
                <Lock className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{loginError}</span>
              </div>
            )}

            <form onSubmit={handleSignIn} className="space-y-3.5">
              <Input
                label="البريد الإلكتروني للمالك"
                type="email"
                dir="ltr"
                autoComplete="username"
                placeholder="owner@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <Input
                label="كلمة المرور"
                type="password"
                dir="ltr"
                autoComplete="current-password"
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <Button
                type="submit"
                variant="emerald"
                size="lg"
                fullWidth
                disabled={signingIn || !service.isConfigured()}
              >
                {signingIn ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin" />
                    جاري التحقق من الصلاحية...
                  </>
                ) : (
                  <>
                    <Shield className="w-5 h-5" />
                    تسجيل دخول المالك
                  </>
                )}
              </Button>
            </form>

            <div className="pt-3 border-t border-slate-100 dark:border-navy-800 text-center">
              <Link
                to="/"
                className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-500 hover:text-emerald-500 transition-colors"
              >
                <ArrowRight className="w-3.5 h-3.5" />
                العودة إلى التطبيق
              </Link>
            </div>
          </Card>
        </div>
      </div>
    );
  }

  // ── Authenticated Owner Dashboard ─────────────────────────────────────────
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-navy-950 text-slate-900 dark:text-slate-100">
      <header className="sticky top-0 z-20 bg-white/95 dark:bg-navy-900/95 backdrop-blur-md border-b border-slate-200 dark:border-navy-800">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
              <Shield className="w-5 h-5 text-emerald-500" />
            </div>
            <div>
              <h1 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white">
                لوحة إدارة التراخيص — Drive Profit
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400" dir="ltr">
                {session.email}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => fetchLicenses(session.accessToken)}
              disabled={loadingList}
            >
              <RefreshCw className={`w-4 h-4 ${loadingList ? 'animate-spin' : ''}`} />
              تحديث
            </Button>
            <Button variant="emerald" size="sm" onClick={() => setGenerateOpen(true)}>
              <Plus className="w-4 h-4" />
              توليد ترخيص جديد
            </Button>
            <button
              type="button"
              onClick={toggleTheme}
              className="p-2 rounded-xl bg-slate-100 dark:bg-navy-800 text-slate-600 dark:text-slate-200"
              aria-label="تبديل المظهر"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
            </button>
            <Button variant="ghost" size="sm" onClick={handleSignOut}>
              <LogOut className="w-4 h-4 text-rose-500" />
              خروج
            </Button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-6 space-y-5">
        {/* KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          <StatCard compact title="إجمالي التراخيص" value={String(stats.total)} icon={<KeyRound className="w-4 h-4" />} />
          <StatCard compact title="مفعّلة على أجهزة" value={String(stats.used)} tone="profit" icon={<Smartphone className="w-4 h-4" />} />
          <StatCard compact title="جاهزة للتفعيل" value={String(stats.unused)} tone="warn" icon={<KeyRound className="w-4 h-4" />} />
          <StatCard compact title="ملغاة" value={String(stats.revoked)} tone="loss" icon={<Ban className="w-4 h-4" />} />
        </div>

        {/* Search & Filters */}
        <Card padding="sm" className="space-y-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              placeholder="ابحث باسم العميل، الهاتف/البريد، بادئة المفتاح، الملاحظات، أو معرّف الجهاز..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full rounded-xl bg-slate-50 dark:bg-navy-950/80 border border-slate-200 dark:border-navy-700 pr-10 pl-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: `الكل (${stats.total})` },
                { id: 'used', label: `مفعّل على جهاز (${stats.used})` },
                { id: 'unused', label: `غير مستخدم (${stats.unused})` },
                { id: 'revoked', label: `ملغي (${stats.revoked})` },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setStatusFilter(f.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                  statusFilter === f.id
                    ? 'bg-navy-800 text-white dark:bg-emerald-600'
                    : 'bg-slate-100 dark:bg-navy-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </Card>

        {/* Licenses List */}
        {loadingList && licenses.length === 0 ? (
          <Card className="py-12 text-center text-sm text-slate-500 flex items-center justify-center gap-2">
            <Loader2 className="w-5 h-5 animate-spin text-emerald-500" />
            جاري تحميل التراخيص...
          </Card>
        ) : filteredLicenses.length === 0 ? (
          <EmptyState
            icon={<KeyRound className="w-6 h-6" />}
            title={licenses.length === 0 ? 'لا توجد تراخيص مولّدة بعد' : 'لا توجد تراخيص مطابقة للبحث'}
            description={
              licenses.length === 0
                ? 'اضغط على "توليد ترخيص جديد" لإنشاء أول مفتاح دائم لعميلك.'
                : 'جرّب تغيير نص البحث أو فلتر الحالة.'
            }
            action={
              licenses.length === 0 ? (
                <Button variant="emerald" size="sm" onClick={() => setGenerateOpen(true)}>
                  <Plus className="w-4 h-4" />
                  توليد أول ترخيص
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="space-y-3">
            {filteredLicenses.map((lic) => {
              const activeDev = getActiveDevice(lic);
              const isRevoked = lic.status === 'revoked';

              return (
                <Card key={lic.id} className="space-y-3">
                  <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3">
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className="font-mono text-sm font-extrabold px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-navy-950 text-slate-900 dark:text-emerald-300"
                          dir="ltr"
                        >
                          {lic.key_prefix}-****-****
                        </span>
                        {isRevoked ? (
                          <Badge tone="loss">ملغي</Badge>
                        ) : activeDev ? (
                          <Badge tone="profit">مفعّل على جهاز</Badge>
                        ) : (
                          <Badge tone="warn">جاهز للتفعيل</Badge>
                        )}
                        <span className="text-xs text-slate-500 dark:text-slate-400">
                          أُنشئ: {formatDateTimeEgypt(lic.created_at)}
                        </span>
                      </div>

                      <div className="text-sm font-bold text-slate-900 dark:text-white flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span>{lic.customer_name || 'عميل بدون اسم'}</span>
                        {lic.customer_contact && (
                          <span className="text-xs font-medium text-slate-500 dark:text-slate-400" dir="ltr">
                            {lic.customer_contact}
                          </span>
                        )}
                      </div>

                      {lic.notes && (
                        <p className="text-xs text-slate-600 dark:text-slate-300">{lic.notes}</p>
                      )}

                      {activeDev && (
                        <div className="p-2.5 rounded-xl bg-emerald-500/5 border border-emerald-500/20 text-xs flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-600 dark:text-slate-300">
                          <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-300">
                            <Smartphone className="w-3.5 h-3.5" />
                            {activeDev.device_label || 'جهاز مفعّل'}
                          </span>
                          <span className="font-mono text-[11px]" dir="ltr">
                            {activeDev.device_id}
                          </span>
                          <span>تفعيل: {formatDateTimeEgypt(activeDev.activated_at)}</span>
                          <span>آخر تحقق: {formatDateTimeEgypt(activeDev.last_verified_at)}</span>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <Button variant="secondary" size="sm" onClick={() => openEditModal(lic)}>
                        <Edit3 className="w-3.5 h-3.5" />
                        تعديل
                      </Button>
                      {activeDev && !isRevoked && (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setPendingAction({ type: 'reset_device', license: lic })}
                        >
                          <RotateCcw className="w-3.5 h-3.5 text-amber-500" />
                          إعادة ضبط الجهاز
                        </Button>
                      )}
                      {isRevoked ? (
                        <Button
                          variant="emerald"
                          size="sm"
                          onClick={() => setPendingAction({ type: 'restore', license: lic })}
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          استعادة
                        </Button>
                      ) : (
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => setPendingAction({ type: 'revoke', license: lic })}
                        >
                          <Ban className="w-3.5 h-3.5" />
                          إلغاء الترخيص
                        </Button>
                      )}
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </main>

      {/* Generate New License Modal */}
      <Modal
        open={generateOpen}
        onClose={() => setGenerateOpen(false)}
        title="توليد ترخيص دائم جديد"
        subtitle="يتم حفظ التجزئة المشفرة (SHA-256) فقط في قاعدة البيانات ويُعرض المفتاح مرة واحدة"
        maxWidth="md"
      >
        <form onSubmit={handleGenerateSubmit} className="space-y-4">
          <Input
            label="اسم العميل"
            placeholder="مثال: أحمد محمد"
            value={genName}
            onChange={(e) => setGenName(e.target.value)}
          />
          <Input
            label="رقم الهاتف أو البريد الإلكتروني (اختياري)"
            placeholder="مثال: 010xxxxxxxx أو user@email.com"
            value={genContact}
            onChange={(e) => setGenContact(e.target.value)}
          />
          <div>
            <label className="block text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1.5">
              ملاحظات (اختياري)
            </label>
            <textarea
              rows={2}
              placeholder="مثال: دفع فودافون كاش - نسخة مدى الحياة"
              value={genNotes}
              onChange={(e) => setGenNotes(e.target.value)}
              className="w-full rounded-xl bg-slate-50 dark:bg-navy-950/80 border border-slate-300 dark:border-navy-700 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
            />
          </div>
          <div className="flex items-center justify-end gap-2.5 pt-2">
            <Button type="button" variant="secondary" onClick={() => setGenerateOpen(false)}>
              إلغاء
            </Button>
            <Button type="submit" variant="emerald" disabled={generating}>
              {generating ? 'جاري التوليد...' : 'توليد المفتاح الآن'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* One-Time Key Reveal Modal */}
      <Modal
        open={Boolean(generatedKeyOnce)}
        onClose={() => setGeneratedKeyOnce(null)}
        title="تم توليد مفتاح الترخيص بنجاح"
        subtitle={generatedKeyOnce?.customerName ? `للعميل: ${generatedKeyOnce.customerName}` : undefined}
        maxWidth="sm"
      >
        {generatedKeyOnce && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/35 flex items-start gap-2.5 text-xs text-amber-800 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                <strong>تنبيه مهم:</strong> يُعرض هذا المفتاح <strong>مرة واحدة فقط</strong> ولا يُخزن
                كنص واضح في الخادم. انسخه الآن وأرسله للعميل قبل إغلاق هذه النافذة.
              </span>
            </div>

            <div className="p-4 rounded-2xl bg-navy-950 border border-emerald-500/40 text-center space-y-2">
              <div className="font-mono text-xl font-extrabold tracking-widest text-emerald-400 select-all" dir="ltr">
                {generatedKeyOnce.key}
              </div>
              <Button
                type="button"
                variant="emerald"
                size="sm"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(generatedKeyOnce.key);
                    setCopiedKey(true);
                    showToast('تم نسخ مفتاح التفعيل.');
                  } catch {
                    showToast('انسخ المفتاح يدوياً من الصندوق.', 'info');
                  }
                }}
              >
                {copiedKey ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                {copiedKey ? 'تم النسخ' : 'نسخ المفتاح'}
              </Button>
            </div>

            <div className="flex justify-end">
              <Button variant="secondary" onClick={() => setGeneratedKeyOnce(null)}>
                حفظت المفتاح — إغلاق
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Edit Customer Info Modal */}
      <Modal
        open={Boolean(editingLicense)}
        onClose={() => setEditingLicense(null)}
        title="تعديل بيانات العميل"
        subtitle={editingLicense ? `المفتاح: ${editingLicense.key_prefix}-****-****` : undefined}
        maxWidth="md"
      >
        <form onSubmit={handleEditSubmit} className="space-y-4">
          <Input
            label="اسم العميل"
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
          />
          <Input
            label="رقم الهاتف أو البريد الإلكتروني"
            value={editContact}
            onChange={(e) => setEditContact(e.target.value)}
          />
          <div>
            <label className="block text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1.5">
              ملاحظات
            </label>
            <textarea
              rows={3}
              value={editNotes}
              onChange={(e) => setEditNotes(e.target.value)}
              className="w-full rounded-xl bg-slate-50 dark:bg-navy-950/80 border border-slate-300 dark:border-navy-700 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
            />
          </div>
          <div className="flex items-center justify-end gap-2.5 pt-2">
            <Button type="button" variant="secondary" onClick={() => setEditingLicense(null)}>
              إلغاء
            </Button>
            <Button type="submit" variant="emerald" disabled={savingEdit}>
              {savingEdit ? 'جاري الحفظ...' : 'حفظ التعديلات'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Confirmation Dialog for Destructive / Sensitive Actions */}
      <ConfirmDialog
        open={Boolean(pendingAction)}
        onClose={() => setPendingAction(null)}
        onConfirm={handleConfirmAction}
        loading={actionBusy}
        danger={pendingAction?.type === 'revoke'}
        title={
          pendingAction?.type === 'revoke'
            ? 'تأكيد إلغاء الترخيص'
            : pendingAction?.type === 'restore'
              ? 'تأكيد استعادة الترخيص'
              : 'تأكيد إعادة ضبط الجهاز'
        }
        message={
          pendingAction?.type === 'revoke'
            ? `هل أنت متأكد من إلغاء ترخيص (${pendingAction.license.customer_name || pendingAction.license.key_prefix})؟ سيتوقف التطبيق على جهاز العميل عند أول تحقق عبر الإنترنت ولن يمكن إعادة تفعيله.`
            : pendingAction?.type === 'restore'
              ? `هل تريد استعادة ترخيص (${pendingAction.license.customer_name || pendingAction.license.key_prefix}) ليصبح نشطاً وقابلاً للتفعيل مرة أخرى؟`
              : pendingAction
                ? `هل تريد فك ارتباط الجهاز الحالي لترخيص (${pendingAction.license.customer_name || pendingAction.license.key_prefix})؟ سيسمح ذلك للعميل بنقل الترخيص وتفعيله على جهاز جديد.`
                : ''
        }
        confirmLabel={
          pendingAction?.type === 'revoke'
            ? 'نعم، إلغاء الترخيص'
            : pendingAction?.type === 'restore'
              ? 'نعم، استعادة'
              : 'نعم، إعادة ضبط الجهاز'
        }
      />
    </div>
  );
};
