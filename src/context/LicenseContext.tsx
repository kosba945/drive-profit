import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  getArabicLicenseError,
  LicenseService,
  shouldTriggerStartupOnlineVerify,
} from '../license/licenseService';
import type {
  ActivateOptions,
  ActivateResult,
  ActivationReceiptPayload,
  LicenseGateStatus,
  VerifyOnlineResult,
} from '../license/types';

interface LicenseContextValue {
  status: LicenseGateStatus;
  licenseInfo: ActivationReceiptPayload | null;
  isPromotional: boolean;
  expiresAt: string | null;
  clockRollbackDetected: boolean;
  deviceId: string;
  activatedAt: string | null;
  lastVerifiedAt: string | null;
  noticeMessage: string | null;
  isConfigured: boolean;
  activate: (licenseKey: string, options?: ActivateOptions) => Promise<ActivateResult>;
  verifyNow: () => Promise<VerifyOnlineResult>;
}

const LicenseContext = createContext<LicenseContextValue | undefined>(undefined);

const PROMO_EXPIRY_POLL_MS = 60 * 1000; // 1 minute foreground check for promotional plans only

export const LicenseProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const service = useMemo(() => new LicenseService(), []);
  const deviceId = useMemo(() => service.getDeviceId(), [service]);
  const verifyInFlightRef = useRef<Promise<VerifyOnlineResult> | null>(null);

  const [status, setStatus] = useState<LicenseGateStatus>('loading');
  const [licenseInfo, setLicenseInfo] = useState<ActivationReceiptPayload | null>(null);
  const [activatedAt, setActivatedAt] = useState<string | null>(null);
  const [lastVerifiedAt, setLastVerifiedAt] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [clockRollbackDetected, setClockRollbackDetected] = useState(false);

  const runOnlineVerification = useCallback(async (): Promise<VerifyOnlineResult> => {
    if (verifyInFlightRef.current) {
      return verifyInFlightRef.current;
    }

    const promise = (async () => {
      try {
        const res = await service.verifyOnlineBackground();
        if (res.checked) {
          if (res.valid && res.status === 'active') {
            if (res.verifiedAt) setLastVerifiedAt(res.verifiedAt);
          } else if (res.status === 'expired') {
            setStatus('expired');
            setNoticeMessage(getArabicLicenseError('LICENSE_EXPIRED'));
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
      } finally {
        verifyInFlightRef.current = null;
      }
    })();

    verifyInFlightRef.current = promise;
    return promise;
  }, [service]);

  // Initial offline-first verification on startup (runs strictly once per mount — zero loops)
  useEffect(() => {
    let mounted = true;
    (async () => {
      const local = await service.verifyLocalOffline();
      if (!mounted) return;

      setClockRollbackDetected(local.clockRollbackDetected);

      if (local.valid && local.payload) {
        setLicenseInfo(local.payload);
        setActivatedAt(local.activatedAt);
        setLastVerifiedAt(local.lastVerifiedAt);
        setStatus('active');

        const shouldVerify = shouldTriggerStartupOnlineVerify({
          lastVerifiedAt: local.lastVerifiedAt,
          clockRollbackDetected: local.clockRollbackDetected,
          isOnline: typeof navigator !== 'undefined' && navigator.onLine,
        });

        if (shouldVerify) {
          void runOnlineVerification();
        }
      } else if (local.expired && local.payload) {
        setLicenseInfo(local.payload);
        setActivatedAt(local.activatedAt);
        setLastVerifiedAt(local.lastVerifiedAt);
        setStatus('expired');
        setNoticeMessage(getArabicLicenseError('LICENSE_EXPIRED'));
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

  // Lightweight foreground expiration monitor ONLY for active promotional licenses (zero overhead for Lifetime)
  useEffect(() => {
    if (status !== 'active' || licenseInfo?.plan !== 'promotional') {
      return;
    }

    const intervalId = window.setInterval(() => {
      void (async () => {
        const local = await service.verifyLocalOffline();
        setClockRollbackDetected(local.clockRollbackDetected);
        if (local.expired) {
          setStatus('expired');
          setNoticeMessage(getArabicLicenseError('LICENSE_EXPIRED'));
        }
      })();
    }, PROMO_EXPIRY_POLL_MS);

    return () => window.clearInterval(intervalId);
  }, [status, licenseInfo, service]);

  const activate = useCallback(
    async (licenseKey: string, options?: ActivateOptions): Promise<ActivateResult> => {
      setNoticeMessage(null);
      const res = await service.activateOnline(licenseKey, options);
      if (res.ok && res.payload) {
        const nowIso = new Date().toISOString();
        setLicenseInfo(res.payload);
        setActivatedAt(res.payload.issuedAt || nowIso);
        setLastVerifiedAt(nowIso);
        setClockRollbackDetected(false);
        setStatus('active');
      }
      return res;
    },
    [service]
  );

  const isPromotional = licenseInfo?.plan === 'promotional';
  const expiresAt = licenseInfo?.plan === 'promotional' ? licenseInfo.expiresAt : null;

  return (
    <LicenseContext.Provider
      value={{
        status,
        licenseInfo,
        isPromotional,
        expiresAt,
        clockRollbackDetected,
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
