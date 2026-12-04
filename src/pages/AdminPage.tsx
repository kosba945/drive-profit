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
  Sparkles,
  Power,
  Download,
  Clock,
  Users,
  User,
  Phone,
} from 'lucide-react';
import {
  formatEgyptianPhoneDisplay,
  matchesEgyptianPhoneQuery,
} from '../license/phone';
import {
  AdminAuthError,
  AdminLicenseService,
  type AdminAuthSession,
  type AdminCampaignRecord,
  type AdminLicenseRecord,
  type AdminPromoMaintenanceState,
} from '../license/adminService';
import type { SigningHealthcheckResult } from '../license/types';
import { useTheme } from '../context/ThemeContext';
import { useToast } from '../context/ToastContext';
import {
  formatCairoDateTime,
  formatDateTimeEgypt,
  formatRemainingTimeArabic,
} from '../utils/formatters';
import { downloadCsv, sanitizeCsvFormulaCell } from '../utils/csvExport';
import { Card } from '../components/ui/Card';
import { StatCard } from '../components/ui/StatCard';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Badge } from '../components/ui/Badge';
import { Modal } from '../components/ui/Modal';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { EmptyState } from '../components/ui/EmptyState';

type StatusFilter = 'all' | 'used' | 'unused' | 'revoked';
type AdminTab = 'lifetime' | 'campaigns';
type PromoStatusFilter = 'all' | 'active' | 'revoked';

type PendingAction =
  | { type: 'revoke'; license: AdminLicenseRecord }
  | { type: 'restore'; license: AdminLicenseRecord }
  | { type: 'reset_device'; license: AdminLicenseRecord }
  | { type: 'toggle_campaign'; campaign: AdminCampaignRecord; nextEnabled: boolean }
  | { type: 'revoke_promo'; license: AdminLicenseRecord; campaignId: string };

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
  const [activeTab, setActiveTab] = useState<AdminTab>('lifetime');
  const [licenses, setLicenses] = useState<AdminLicenseRecord[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  // Promotional campaign state
  const [campaigns, setCampaigns] = useState<AdminCampaignRecord[]>([]);
  const [selectedCampaignId, setSelectedCampaignId] = useState<string | null>(null);
  const [promoActivations, setPromoActivations] = useState<AdminLicenseRecord[]>([]);
  const [loadingCampaigns, setLoadingCampaigns] = useState(false);
  const [promoSearchQuery, setPromoSearchQuery] = useState('');
  const [promoStatusFilter, setPromoStatusFilter] = useState<PromoStatusFilter>('all');
  const [promoMaintenance, setPromoMaintenance] = useState<AdminPromoMaintenanceState | null>(null);
  const [maintenanceBusy, setMaintenanceBusy] = useState(false);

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

  // Read-only owner signing healthcheck state (stores PASS/FAIL outcome only, never nonces/signatures)
  const [healthcheckBusy, setHealthcheckBusy] = useState(false);
  const [healthcheckResult, setHealthcheckResult] = useState<SigningHealthcheckResult | null>(null);

  const handleAuthFailure = useCallback(
    (err: unknown) => {
      if (err instanceof AdminAuthError && (err.code === 'UNAUTHORIZED' || err.code === 'FORBIDDEN')) {
        setSession(null);
        setLicenses([]);
        setHealthcheckResult(null);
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

  const fetchCampaigns = useCallback(
    async (token: string, preferredCampaignId?: string | null) => {
      setLoadingCampaigns(true);
      try {
        const list = await service.listCampaigns(token);
        setCampaigns(list);
        const targetId =
          preferredCampaignId && list.some((c) => c.id === preferredCampaignId)
            ? preferredCampaignId
            : list[0]?.id ?? null;
        setSelectedCampaignId(targetId);
        if (targetId) {
          const acts = await service.listCampaignActivations(token, targetId);
          setPromoActivations(acts);
        } else {
          setPromoActivations([]);
        }
        void service
          .getPromoMaintenance(token)
          .then((state) => setPromoMaintenance(state))
          .catch(() => {});
      } catch (err) {
        handleAuthFailure(err);
      } finally {
        setLoadingCampaigns(false);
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
      // Opportunistically preload campaigns without breaking mocks that don't expose campaigns
      void service
        .listCampaigns(authSession.accessToken)
        .then((list) => {
          setCampaigns(list);
          if (list[0]) setSelectedCampaignId(list[0].id);
        })
        .catch(() => {});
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
    setCampaigns([]);
    setPromoActivations([]);
    setSelectedCampaignId(null);
    setActiveTab('lifetime');
    setGeneratedKeyOnce(null);
    setHealthcheckResult(null);
    showToast('تم تسجيل الخروج من لوحة الإدارة.', 'info');
  };

  const handleSigningHealthcheck = async () => {
    if (!session || healthcheckBusy) return;
    setHealthcheckBusy(true);
    try {
      const result = await service.runSigningHealthcheck(session.accessToken);
      setHealthcheckResult(result);
    } catch (err) {
      if (err instanceof AdminAuthError && (err.code === 'UNAUTHORIZED' || err.code === 'FORBIDDEN')) {
        handleAuthFailure(err);
        return;
      }
      setHealthcheckResult({
        ok: false,
        status: 'FAIL',
        message: err instanceof Error ? err.message : 'تعذر إتمام فحص التوقيع.',
        checkedAt: new Date().toISOString(),
      });
    } finally {
      setHealthcheckBusy(false);
    }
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
        setPendingAction(null);
        await fetchLicenses(session.accessToken);
      } else if (pendingAction.type === 'restore') {
        await service.restoreLicense(session.accessToken, pendingAction.license.id);
        showToast('تم استعادة الترخيص ليصبح نشطاً مرة أخرى.');
        setPendingAction(null);
        await fetchLicenses(session.accessToken);
      } else if (pendingAction.type === 'reset_device') {
        await service.resetDeviceActivation(session.accessToken, pendingAction.license.id);
        showToast('تم إعادة ضبط الجهاز بنجاح — يمكن للعميل التفعيل على جهاز جديد الآن.');
        setPendingAction(null);
        await fetchLicenses(session.accessToken);
      } else if (pendingAction.type === 'toggle_campaign') {
        await service.toggleCampaign(
          session.accessToken,
          pendingAction.campaign.id,
          pendingAction.nextEnabled
        );
        showToast(
          pendingAction.nextEnabled
            ? 'تم تفعيل الحملة الترويجية لاستقبال التفعيلات.'
            : 'تم إيقاف الحملة الترويجية — لن تُقبل أي تفعيلات جديدة.'
        );
        const cid = pendingAction.campaign.id;
        setPendingAction(null);
        await fetchCampaigns(session.accessToken, cid);
      } else if (pendingAction.type === 'revoke_promo') {
        await service.revokeLicense(session.accessToken, pendingAction.license.id);
        showToast('تم إلغاء الترخيص الترويجي بنجاح (لا يُعاد احتساب المقعد ضمن الحد الأقصى).');
        const cid = pendingAction.campaignId;
        setPendingAction(null);
        await fetchCampaigns(session.accessToken, cid);
      }
    } catch (err) {
      handleAuthFailure(err);
    } finally {
      setActionBusy(false);
    }
  };

  const selectedCampaign = useMemo(
    () => campaigns.find((c) => c.id === selectedCampaignId) ?? campaigns[0] ?? null,
    [campaigns, selectedCampaignId]
  );

  const filteredPromoActivations = useMemo(() => {
    const q = promoSearchQuery.trim().toLowerCase();
    return promoActivations.filter((lic) => {
      if (promoStatusFilter === 'active' && lic.status !== 'active') return false;
      if (promoStatusFilter === 'revoked' && lic.status !== 'revoked') return false;
      if (q) {
        const dev = lic.license_activations?.[0];
        const customerName = lic.customer?.full_name ?? lic.customer_name ?? '';
        const phone = lic.customer?.phone ?? lic.customer_phone ?? lic.customer_contact ?? '';
        const campaignName = lic.campaign_name ?? selectedCampaign?.name ?? '';
        if (matchesEgyptianPhoneQuery(phone, promoSearchQuery)) {
          return true;
        }
        const hay = [
          lic.id,
          customerName,
          phone,
          dev?.device_id ?? '',
          dev?.device_label ?? '',
          lic.status,
          campaignName,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [promoActivations, promoSearchQuery, promoStatusFilter, selectedCampaign]);

  const handleExportCampaignCsv = () => {
    if (!selectedCampaign) return;
    const headers = [
      'License ID',
      'Customer Name',
      'Customer Phone',
      'Campaign Name',
      'Campaign Slug',
      'Status',
      'Device Label',
      'Device ID',
      'Activated At',
      'Last Verified At',
      'Expires At',
      'Revoked At',
    ];
    const rows = promoActivations.map((lic) => {
      const dev = lic.license_activations?.[0];
      const customerName = lic.customer?.full_name ?? lic.customer_name ?? '';
      const customerPhone = lic.customer?.phone ?? lic.customer_phone ?? lic.customer_contact ?? '';
      return [
        sanitizeCsvFormulaCell(lic.id),
        sanitizeCsvFormulaCell(customerName),
        sanitizeCsvFormulaCell(customerPhone),
        sanitizeCsvFormulaCell(lic.campaign_name ?? selectedCampaign.name),
        sanitizeCsvFormulaCell(selectedCampaign.slug),
        sanitizeCsvFormulaCell(lic.status),
        sanitizeCsvFormulaCell(dev?.device_label ?? ''),
        sanitizeCsvFormulaCell(dev?.device_id ?? ''),
        sanitizeCsvFormulaCell(dev?.activated_at ?? lic.created_at),
        sanitizeCsvFormulaCell(dev?.last_verified_at ?? ''),
        sanitizeCsvFormulaCell(lic.expires_at ?? selectedCampaign.expires_at),
        sanitizeCsvFormulaCell(lic.revoked_at ?? ''),
      ];
    });
    downloadCsv(`drive-profit-campaign-${selectedCampaign.slug}.csv`, headers, rows);
    showToast('تم تصدير سجل عملاء الحملة (CSV) بنجاح.');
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
              onClick={() => {
                if (activeTab === 'campaigns') {
                  void fetchCampaigns(session.accessToken, selectedCampaignId);
                } else {
                  void fetchLicenses(session.accessToken);
                }
              }}
              disabled={activeTab === 'campaigns' ? loadingCampaigns : loadingList}
            >
              <RefreshCw
                className={`w-4 h-4 ${(activeTab === 'campaigns' ? loadingCampaigns : loadingList) ? 'animate-spin' : ''}`}
              />
              تحديث
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={handleSigningHealthcheck}
              disabled={healthcheckBusy}
              data-testid="signing-healthcheck-btn"
            >
              {healthcheckBusy ? (
                <Loader2 className="w-4 h-4 animate-spin text-emerald-500" />
              ) : (
                <Shield className="w-4 h-4 text-emerald-500" />
              )}
              فحص التوقيع
            </Button>
            {activeTab === 'lifetime' && (
              <Button variant="emerald" size="sm" onClick={() => setGenerateOpen(true)}>
                <Plus className="w-4 h-4" />
                توليد ترخيص جديد
              </Button>
            )}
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
        {/* Section Switcher: Lifetime Licenses vs Promotional Campaigns */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('lifetime')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold transition-colors ${
              activeTab === 'lifetime'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-white dark:bg-navy-900 border border-slate-200 dark:border-navy-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-navy-800'
            }`}
          >
            <KeyRound className="w-4 h-4" />
            تراخيص مدى الحياة ({stats.total})
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('campaigns');
              void fetchCampaigns(session.accessToken, selectedCampaignId);
            }}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold transition-colors ${
              activeTab === 'campaigns'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-white dark:bg-navy-900 border border-slate-200 dark:border-navy-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-navy-800'
            }`}
          >
            <Sparkles className="w-4 h-4" />
            الحملات الترويجية
            {selectedCampaign && (
              <span className="px-2 py-0.5 text-[11px] rounded-full bg-black/15 dark:bg-white/15">
                {selectedCampaign.activations_count}/{selectedCampaign.max_activations}
              </span>
            )}
          </button>
        </div>

        {healthcheckResult && (
          <Card
            data-testid="signing-healthcheck-result"
            className={`flex flex-wrap items-center justify-between gap-3 py-3 px-4 border ${
              healthcheckResult.ok
                ? 'border-emerald-500/40 bg-emerald-500/5'
                : 'border-rose-500/40 bg-rose-500/5'
            }`}
          >
            <div className="flex items-center gap-2.5 text-sm">
              <Badge tone={healthcheckResult.ok ? 'profit' : 'loss'}>
                {healthcheckResult.status}
              </Badge>
              <span className="font-semibold text-slate-900 dark:text-white">
                {healthcheckResult.message}
              </span>
            </div>
            <span className="text-xs text-slate-500 dark:text-slate-400" dir="ltr">
              {formatDateTimeEgypt(healthcheckResult.checkedAt)}
            </span>
          </Card>
        )}

        {activeTab === 'campaigns' ? (
          <div className="space-y-5">
            {promoMaintenance && (
              <Card
                data-testid="promo-maintenance-card"
                className={`flex flex-wrap items-center justify-between gap-3 py-3 px-4 border ${
                  promoMaintenance.is_enabled
                    ? 'border-amber-500/45 bg-amber-500/10'
                    : 'border-slate-200 dark:border-navy-800'
                }`}
              >
                <div className="space-y-0.5 text-xs sm:text-sm">
                  <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
                    <Badge tone={promoMaintenance.is_enabled ? 'warn' : 'profit'}>
                      {promoMaintenance.is_enabled ? 'صيانة مؤقتة مفعّلة' : 'التفعيل الترويجي مفتوح'}
                    </Badge>
                    <span>وضع صيانة تفعيل العروض الترويجية</span>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    يمنع التفعيلات الترويجية الجديدة فقط أثناء التحديث دون التأثير على تراخيص مدى الحياة أو التحقق الحالي.
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant={promoMaintenance.is_enabled ? 'emerald' : 'secondary'}
                  disabled={maintenanceBusy}
                  data-testid="toggle-promo-maintenance-btn"
                  onClick={async () => {
                    if (!session || maintenanceBusy) return;
                    setMaintenanceBusy(true);
                    try {
                      const next = !promoMaintenance.is_enabled;
                      const updated = await service.setPromoMaintenance(
                        session.accessToken,
                        next,
                        next ? 'تحديث مجدول للنظام' : undefined
                      );
                      setPromoMaintenance(updated);
                      showToast(
                        next
                          ? 'تم تفعيل وضع صيانة العروض الترويجية مؤقتاً.'
                          : 'تم إيقاف وضع الصيانة وإعادة فتح التفعيل الترويجي.'
                      );
                    } catch (err) {
                      handleAuthFailure(err);
                    } finally {
                      setMaintenanceBusy(false);
                    }
                  }}
                >
                  {maintenanceBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Power className="w-3.5 h-3.5" />
                  )}
                  {promoMaintenance.is_enabled ? 'إنهاء وضع الصيانة' : 'تفعيل وضع الصيانة'}
                </Button>
              </Card>
            )}

            {loadingCampaigns && !selectedCampaign ? (
              <Card className="py-12 text-center text-sm text-slate-500 flex items-center justify-center gap-2">
                <Loader2 className="w-5 h-5 animate-spin text-emerald-500" />
                جاري تحميل بيانات الحملة الترويجية...
              </Card>
            ) : !selectedCampaign ? (
              <EmptyState
                icon={<Sparkles className="w-6 h-6" />}
                title="لا توجد حملات ترويجية مُعدة بعد"
                description="تأكد من تطبيق migration الحملات الترويجية في قاعدة بيانات Supabase."
              />
            ) : (
              <>
                {/* Campaign Header & Status Controls */}
                <Card className="space-y-4">
                  <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">
                          {selectedCampaign.name}
                        </h2>
                        {selectedCampaign.is_expired ? (
                          <Badge tone="loss">منتهية الصلاحية</Badge>
                        ) : selectedCampaign.remaining_slots <= 0 ? (
                          <Badge tone="warn">اكتمل الحد الأقصى</Badge>
                        ) : selectedCampaign.is_enabled ? (
                          <Badge tone="profit">نشطة</Badge>
                        ) : (
                          <Badge tone="warn">متوقفة</Badge>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-4 gap-y-1">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5 text-emerald-500" />
                          الانتهاء: {formatCairoDateTime(selectedCampaign.expires_at)} (توقيت القاهرة)
                        </span>
                        <span>المتبقي: {formatRemainingTimeArabic(selectedCampaign.expires_at)}</span>
                        <span className="font-mono" dir="ltr">
                          {selectedCampaign.slug}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <Button
                        variant={selectedCampaign.is_enabled ? 'danger' : 'emerald'}
                        size="sm"
                        disabled={selectedCampaign.is_expired}
                        onClick={() =>
                          setPendingAction({
                            type: 'toggle_campaign',
                            campaign: selectedCampaign,
                            nextEnabled: !selectedCampaign.is_enabled,
                          })
                        }
                      >
                        <Power className="w-4 h-4" />
                        {selectedCampaign.is_enabled ? 'إيقاف الحملة' : 'تفعيل الحملة'}
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={promoActivations.length === 0}
                        onClick={handleExportCampaignCsv}
                      >
                        <Download className="w-4 h-4" />
                        تصدير CSV
                      </Button>
                    </div>
                  </div>

                  {/* Campaign Progress Bar */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs font-bold text-slate-600 dark:text-slate-300">
                      <span>نسبة استهلاك المقاعد (عدّاد تصاعدي غير قابل للتناقص)</span>
                      <span>
                        {selectedCampaign.activations_count} / {selectedCampaign.max_activations} (
                        {Math.min(
                          100,
                          Math.round(
                            (selectedCampaign.activations_count /
                              Math.max(1, selectedCampaign.max_activations)) *
                              100
                          )
                        )}
                        %)
                      </span>
                    </div>
                    <div className="w-full h-2.5 rounded-full bg-slate-200 dark:bg-navy-800 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-emerald-500 transition-all"
                        style={{
                          width: `${Math.min(
                            100,
                            (selectedCampaign.activations_count /
                              Math.max(1, selectedCampaign.max_activations)) *
                              100
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                </Card>

                {/* Campaign KPI Strip */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
                  <StatCard
                    compact
                    title="الحد الأقصى للحملة"
                    value={String(selectedCampaign.max_activations)}
                    icon={<Users className="w-4 h-4" />}
                  />
                  <StatCard
                    compact
                    title="التفعيلات الناجحة"
                    value={String(selectedCampaign.activations_count)}
                    tone="profit"
                    icon={<Smartphone className="w-4 h-4" />}
                  />
                  <StatCard
                    compact
                    title="المقاعد المتبقية"
                    value={String(selectedCampaign.remaining_slots)}
                    tone={selectedCampaign.remaining_slots > 0 ? 'warn' : 'loss'}
                    icon={<Sparkles className="w-4 h-4" />}
                  />
                  <StatCard
                    compact
                    title="التراخيص الملغاة"
                    value={String(promoActivations.filter((a) => a.status === 'revoked').length)}
                    tone="loss"
                    icon={<Ban className="w-4 h-4" />}
                  />
                </div>

                {/* Promotional Activations Filter & Search */}
                <Card padding="sm" className="space-y-3">
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="search"
                      data-testid="promo-search-input"
                      placeholder="ابحث باسم العميل، رقم الموبايل (كامل أو جزئي)، معرّف الجهاز، أو اسم الحملة..."
                      value={promoSearchQuery}
                      onChange={(e) => setPromoSearchQuery(e.target.value)}
                      className="w-full rounded-xl bg-slate-50 dark:bg-navy-950/80 border border-slate-200 dark:border-navy-700 pr-10 pl-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: 'all', label: `الكل (${promoActivations.length})` },
                        {
                          id: 'active',
                          label: `نشط (${promoActivations.filter((a) => a.status === 'active').length})`,
                        },
                        {
                          id: 'revoked',
                          label: `ملغي (${promoActivations.filter((a) => a.status === 'revoked').length})`,
                        },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setPromoStatusFilter(f.id)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                          promoStatusFilter === f.id
                            ? 'bg-navy-800 text-white dark:bg-emerald-600'
                            : 'bg-slate-100 dark:bg-navy-800 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </Card>

                {/* Promotional Activations List */}
                {filteredPromoActivations.length === 0 ? (
                  <EmptyState
                    icon={<Smartphone className="w-6 h-6" />}
                    title={
                      promoActivations.length === 0
                        ? 'لا توجد تفعيلات ترويجية بعد'
                        : 'لا توجد نتائج مطابقة للبحث'
                    }
                    description={
                      promoActivations.length === 0
                        ? 'عند تفعيل المستخدمين عبر كود الحملة ستظهر أجهزتهم وتواريخ التحقق هنا.'
                        : 'جرّب تغيير نص البحث أو فلتر الحالة.'
                    }
                  />
                ) : (
                  <div className="space-y-3">
                    {filteredPromoActivations.map((lic) => {
                      const dev = lic.license_activations?.[0];
                      const isRevoked = lic.status === 'revoked';
                      const customerName = lic.customer?.full_name ?? lic.customer_name ?? null;
                      const customerPhone =
                        lic.customer?.phone ?? lic.customer_phone ?? lic.customer_contact ?? null;
                      const campaignDisplayName = lic.campaign_name ?? selectedCampaign.name;
                      return (
                        <Card key={lic.id} className="space-y-2.5">
                          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
                            <div className="space-y-2 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span
                                  className="font-mono text-xs font-extrabold px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-navy-950 text-slate-900 dark:text-emerald-300"
                                  dir="ltr"
                                >
                                  PROMO • {lic.id.slice(0, 8)}
                                </span>
                                {isRevoked ? (
                                  <Badge tone="loss">ملغي</Badge>
                                ) : (
                                  <Badge tone="profit">نشط — ترويجي</Badge>
                                )}
                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-navy-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                                  <Sparkles className="w-3 h-3 text-emerald-500" />
                                  {campaignDisplayName}
                                </span>
                                <span className="text-xs text-slate-500 dark:text-slate-400">
                                  تفعيل: {formatDateTimeEgypt(dev?.activated_at ?? lic.created_at)}
                                </span>
                              </div>

                              <div className="flex flex-wrap items-center gap-2">
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-navy-800 text-xs font-bold text-slate-900 dark:text-white">
                                  <User className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                                  {customerName || 'عميل قديم (بدون اسم مسجل)'}
                                </span>
                                {customerPhone ? (
                                  <span
                                    dir="ltr"
                                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-xs font-mono font-bold text-emerald-700 dark:text-emerald-300"
                                  >
                                    <Phone className="w-3.5 h-3.5 shrink-0" />
                                    {formatEgyptianPhoneDisplay(customerPhone)}
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-navy-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                                    <Phone className="w-3.5 h-3.5 shrink-0" />
                                    بدون رقم موبايل مسجل
                                  </span>
                                )}
                              </div>

                              {dev && (
                                <div className="p-2 rounded-xl bg-emerald-500/5 border border-emerald-500/20 text-xs flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-600 dark:text-slate-300">
                                  <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-300">
                                    <Smartphone className="w-3.5 h-3.5" />
                                    {dev.device_label || 'جهاز مفعّل'}
                                  </span>
                                  <span className="font-mono text-[11px]" dir="ltr">
                                    {dev.device_id}
                                  </span>
                                  <span>آخر تحقق: {formatDateTimeEgypt(dev.last_verified_at)}</span>
                                </div>
                              )}
                            </div>

                            {!isRevoked && (
                              <div className="flex items-center gap-2 shrink-0">
                                <Button
                                  variant="danger"
                                  size="sm"
                                  onClick={() =>
                                    setPendingAction({
                                      type: 'revoke_promo',
                                      license: lic,
                                      campaignId: selectedCampaign.id,
                                    })
                                  }
                                >
                                  <Ban className="w-3.5 h-3.5" />
                                  إلغاء الترخيص الترويجي
                                </Button>
                              </div>
                            )}
                          </div>
                        </Card>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        ) : (
          <>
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
          </>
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
        danger={
          pendingAction?.type === 'revoke' ||
          pendingAction?.type === 'revoke_promo' ||
          (pendingAction?.type === 'toggle_campaign' && !pendingAction.nextEnabled)
        }
        title={
          pendingAction?.type === 'revoke'
            ? 'تأكيد إلغاء الترخيص'
            : pendingAction?.type === 'revoke_promo'
              ? 'تأكيد إلغاء الترخيص الترويجي'
              : pendingAction?.type === 'toggle_campaign'
                ? pendingAction.nextEnabled
                  ? 'تأكيد تفعيل الحملة الترويجية'
                  : 'تأكيد إيقاف الحملة الترويجية'
                : pendingAction?.type === 'restore'
                  ? 'تأكيد استعادة الترخيص'
                  : 'تأكيد إعادة ضبط الجهاز'
        }
        message={
          pendingAction?.type === 'revoke'
            ? `هل أنت متأكد من إلغاء ترخيص (${pendingAction.license.customer_name || pendingAction.license.key_prefix})؟ سيتوقف التطبيق على جهاز العميل عند أول تحقق عبر الإنترنت ولن يمكن إعادة تفعيله.`
            : pendingAction?.type === 'revoke_promo'
              ? `هل أنت متأكد من إلغاء الترخيص الترويجي (${pendingAction.license.id.slice(0, 8)})؟ سيُحظر الجهاز المرتبط به من إعادة التفعيل في هذه الحملة، ولن يتم إعادة تحرير مقعده من الحد الأقصى (400).`
              : pendingAction?.type === 'toggle_campaign'
                ? pendingAction.nextEnabled
                  ? `هل تريد تفعيل الحملة (${pendingAction.campaign.name}) للسماح بالتفعيلات الجديدة حتى الحد الأقصى (${pendingAction.campaign.max_activations}) أو تاريخ الانتهاء؟`
                  : `هل تريد إيقاف الحملة (${pendingAction.campaign.name})؟ لن يتم قبول أي تفعيلات جديدة بينما تستمر التراخيص الترويجية المفعّلة سابقاً حتى تاريخ انتهائها.`
                : pendingAction?.type === 'restore'
                  ? `هل تريد استعادة ترخيص (${pendingAction.license.customer_name || pendingAction.license.key_prefix}) ليصبح نشطاً وقابلاً للتفعيل مرة أخرى؟`
                  : pendingAction
                    ? `هل تريد فك ارتباط الجهاز الحالي لترخيص (${pendingAction.license.customer_name || pendingAction.license.key_prefix})؟ سيسمح ذلك للعميل بنقل الترخيص وتفعيله على جهاز جديد.`
                    : ''
        }
        confirmLabel={
          pendingAction?.type === 'revoke' || pendingAction?.type === 'revoke_promo'
            ? 'نعم، إلغاء الترخيص'
            : pendingAction?.type === 'toggle_campaign'
              ? pendingAction.nextEnabled
                ? 'نعم، تفعيل الحملة'
                : 'نعم، إيقاف الحملة'
              : pendingAction?.type === 'restore'
                ? 'نعم، استعادة'
                : 'نعم، إعادة ضبط الجهاز'
        }
      />
    </div>
  );
};
