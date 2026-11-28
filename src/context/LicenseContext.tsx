import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { getArabicLicenseError, LicenseService } from '../license/licenseService';
import type {
  ActivateResult,
  ActivationReceiptPayload,
  LicenseGateStatus,
  VerifyOnlineResult,
} from '../license/types';

interface LicenseContextValue {
  status: LicenseGateStatus;
  licenseInfo: ActivationReceiptPayload | null;
  deviceId: string;
  activatedAt: string | null;
  lastVerifiedAt: string | null;
  noticeMessage: string | null;
  isConfigured: boolean;
  activate: (licenseKey: string) => Promise<ActivateResult>;
  verifyNow: () => Promise<VerifyOnlineResult>;
}

const LicenseContext = createContext<LicenseContextValue | undefined>(undefined);

const BACKGROUND_VERIFY_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours

export const LicenseProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const service = useMemo(() => new LicenseService(), []);
  const deviceId = useMemo(() => service.getDeviceId(), [service]);

  const [status, setStatus] = useState<LicenseGateStatus>('loading');
  const [licenseInfo, setLicenseInfo] = useState<ActivationReceiptPayload | null>(null);
  const [activatedAt, setActivatedAt] = useState<string | null>(null);
  const [lastVerifiedAt, setLastVerifiedAt] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);

  const runOnlineVerification = useCallback(async (): Promise<VerifyOnlineResult> => {
    const res = await service.verifyOnlineBackground();
    if (res.checked) {
      if (res.valid && res.status === 'active') {
        if (res.verifiedAt) setLastVerifiedAt(res.verifiedAt);
      } else if (res.status === 'revoked') {
        setLicenseInfo(null);
        setStatus('revoked');
        setNoticeMessage(getArabicLicenseError('LICENSE_REVOKED'));
      } else if (res.status === 'device_reset') {
        setLicenseInfo(null);
        setStatus('unlicensed');
        setNoticeMessage(getArabicLicenseError('DEVICE_RESET'));
      } else if (res.status === 'invalid') {
        setLicenseInfo(null);
        setStatus('unlicensed');
        setNoticeMessage(getArabicLicenseError('INVALID_RECEIPT'));
      }
    }
    return res;
  }, [service]);

  // Initial offline-first verification on startup
  useEffect(() => {
    let mounted = true;
    (async () => {
      const local = await service.verifyLocalOffline();
      if (!mounted) return;

      if (local.valid && local.payload) {
        setLicenseInfo(local.payload);
        setActivatedAt(local.activatedAt);
        setLastVerifiedAt(local.lastVerifiedAt);
        setStatus('active');

        // Background verification if online and last check was > 24h ago (or never)
        const shouldVerify =
          !local.lastVerifiedAt ||
          Date.now() - new Date(local.lastVerifiedAt).getTime() >= BACKGROUND_VERIFY_INTERVAL_MS;

        if (shouldVerify && typeof navigator !== 'undefined' && navigator.onLine) {
          void runOnlineVerification();
        }
      } else {
        setLicenseInfo(null);
        setStatus('unlicensed');
        if (local.corrupted) {
          setNoticeMessage('إيصال التفعيل المحفوظ غير صالح أو لا يطابق هذا الجهاز. يرجى إعادة التفعيل.');
        }
      }
    })();

    return () => {
      mounted = false;
    };
  }, [service, runOnlineVerification]);

  // Trigger silent background check when connection is restored
  useEffect(() => {
    const onOnline = () => {
      if (status === 'active') {
        void runOnlineVerification();
      }
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [status, runOnlineVerification]);

  const activate = useCallback(
    async (licenseKey: string): Promise<ActivateResult> => {
      setNoticeMessage(null);
      const res = await service.activateOnline(licenseKey);
      if (res.ok && res.payload) {
        const nowIso = new Date().toISOString();
        setLicenseInfo(res.payload);
        setActivatedAt(res.payload.issuedAt || nowIso);
        setLastVerifiedAt(nowIso);
        setStatus('active');
      }
      return res;
    },
    [service]
  );

  return (
    <LicenseContext.Provider
      value={{
        status,
        licenseInfo,
        deviceId,
        activatedAt,
        lastVerifiedAt,
        noticeMessage,
        isConfigured: service.isConfigured(),
        activate,
        verifyNow: runOnlineVerification,
      }}
    >
      {children}
    </LicenseContext.Provider>
  );
};

export function useLicense(): LicenseContextValue {
  const ctx = useContext(LicenseContext);
  if (!ctx) throw new Error('useLicense must be used inside LicenseProvider');
  return ctx;
}
