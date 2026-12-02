import { test, expect } from '@playwright/test';
import {
  IsolatedSupabaseBackend,
  OWNER_EMAIL,
  OWNER_PASSWORD,
} from './helpers/mockSupabaseServer';

const TEST_PROMO_CODE = 'PROMO90TEST';

test.describe('Promotional Campaign Activation, Expiration, Data Preservation & Admin Management', () => {
  test('Promotional activation unlocks offline-first app, displays Cairo expiry, handles expiry without data loss, and upgrades seamlessly to Lifetime', async ({
    browser,
  }) => {
    const backend = new IsolatedSupabaseBackend();
    backend.seedCampaign({
      code: TEST_PROMO_CODE,
      maxActivations: 400,
      expiresAt: '2027-03-02T21:59:59.000Z',
      isEnabled: true,
    });
    const { key: lifetimeKey } = backend.seedLicense({ customerName: 'عميل ترقية مدى الحياة' });

    const ctx = await browser.newContext();
    await backend.attachToContext(ctx);
    const page = await ctx.newPage();

    // 1. Activate using promotional campaign code
    await page.goto('/');
    await page.locator('#license-key-input').fill(TEST_PROMO_CODE);
    await page.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();
    await expect(page.getByRole('heading', { name: 'لوحة التحكم المالية' })).toBeVisible();

    // AppShell displays promotional expiration banner
    await expect(page.getByText('ترخيص ترويجي نشط حتى')).toBeVisible();

    // 2. Record a paid trip in IndexedDB to prove user data survives expiration
    await page.getByRole('link', { name: 'الرحلات' }).first().click();
    await page.getByRole('button', { name: 'إضافة رحلة جديدة' }).click();
    await page.getByLabel('نقطة الانطلاق').fill('التجمع الخامس');
    await page.getByLabel('الوجهة').fill('مطار القاهرة');
    await page.getByLabel('إجمالي الأجرة').fill('450');
    await page.getByLabel('المسافة المدفوعة').fill('30');
    await page.getByRole('button', { name: 'حفظ الرحلة' }).click();
    await expect(page.getByText('التجمع الخامس')).toBeVisible();

    // 3. Settings displays promotional license card & Cairo expiry
    await page.getByRole('link', { name: 'الإعدادات' }).first().click();
    await expect(page.getByText('حالة الترخيص الترويجي')).toBeVisible();
    await expect(page.getByText('ترخيص ترويجي (مؤقت)')).toBeVisible();
    await expect(page.getByText('تاريخ انتهاء الترخيص الترويجي:')).toBeVisible();

    // 4. Offline reload before expiration works smoothly (Supabase blocked)
    await ctx.unroute('https://qa-isolated.supabase.test/**');
    await ctx.route('https://qa-isolated.supabase.test/**', (r) => r.abort('internetdisconnected'));
    await page.reload();
    await expect(page.getByText('حالة الترخيص الترويجي')).toBeVisible();

    // 5. Reconnect and advance server clock past March 2, 2027 23:59:59 Africa/Cairo
    await ctx.unroute('https://qa-isolated.supabase.test/**');
    await backend.attachToContext(ctx);
    backend.setServerClock('2027-03-03T00:00:00.000Z');

    await page.getByRole('button', { name: 'تحقق من الترخيص الآن' }).click();

    // Transitions cleanly to Expired License state
    await expect(page.getByText('انتهت صلاحية الترخيص الترويجي')).toBeVisible();
    await expect(page.getByText('جميع رحلاتك وسجلاتك محفوظة بأمان على جهازك')).toBeVisible();

    // User can export JSON backup right from Expired screen
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'تصدير نسخة احتياطية من بياناتك (JSON)' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain('.json');

    // Trying to reactivate with expired promo code is rejected cleanly
    await page.locator('#license-key-input').fill(TEST_PROMO_CODE);
    await page.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();
    await expect(page.getByRole('alert')).toContainText('انتهت صلاحية هذه الحملة الترويجية');

    // 6. Upgrade seamlessly to a Lifetime key -> unlocks back to /settings with Lifetime badge, and all IndexedDB trip data is still intact!
    await page.locator('#license-key-input').fill(lifetimeKey);
    await page.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();
    await expect(page.getByRole('heading', { name: 'الإعدادات وملف السيارة' })).toBeVisible();
    await expect(page.getByText('مفعّل — مدى الحياة')).toBeVisible();
    await expect(page.getByText('ترخيص ترويجي نشط حتى')).toHaveCount(0);
    await page.getByRole('link', { name: 'الرحلات' }).first().click();
    await expect(page.getByText('التجمع الخامس')).toBeVisible();

    await ctx.close();
  });

  test('Admin Dashboard manages promotional campaign status, cap, activations, revocation without releasing slots, and CSV export', async ({
    browser,
  }) => {
    const backend = new IsolatedSupabaseBackend();
    backend.seedCampaign({
      code: TEST_PROMO_CODE,
      maxActivations: 400,
      activationsCount: 399, // Only 1 slot remaining
      expiresAt: '2027-03-02T21:59:59.000Z',
      isEnabled: true,
    });

    // User #400 claims the final slot
    const user400Ctx = await browser.newContext();
    await backend.attachToContext(user400Ctx);
    const user400Page = await user400Ctx.newPage();
    await user400Page.goto('/');
    await user400Page.locator('#license-key-input').fill(TEST_PROMO_CODE);
    await user400Page.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();
    await expect(user400Page.getByRole('heading', { name: 'لوحة التحكم المالية' })).toBeVisible();

    // User #401 is rejected with 409 CAMPAIGN_LIMIT_REACHED
    const user401Ctx = await browser.newContext();
    await backend.attachToContext(user401Ctx);
    const user401Page = await user401Ctx.newPage();
    await user401Page.goto('/');
    await user401Page.locator('#license-key-input').fill(TEST_PROMO_CODE);
    await user401Page.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();
    await expect(user401Page.getByRole('alert')).toContainText('اكتمل الحد الأقصى لمستخدمي هذه الحملة');

    // Owner signs into /admin and switches to Promotional Campaigns tab
    const adminCtx = await browser.newContext();
    await backend.attachToContext(adminCtx);
    const adminPage = await adminCtx.newPage();
    await adminPage.goto('/admin');
    await adminPage.getByLabel('البريد الإلكتروني للمالك').fill(OWNER_EMAIL);
    await adminPage.getByLabel('كلمة المرور').fill(OWNER_PASSWORD);
    await adminPage.getByRole('button', { name: 'تسجيل دخول المالك' }).click();
    await expect(adminPage.getByRole('heading', { name: 'لوحة إدارة التراخيص — Drive Profit' })).toBeVisible();

    await adminPage.getByRole('button', { name: /الحملات الترويجية/ }).click();
    await expect(adminPage.getByText('400 / 400')).toBeVisible();
    await expect(adminPage.getByText('اكتمل الحد الأقصى')).toBeVisible();

    // Export campaign activations CSV
    const csvDownloadPromise = adminPage.waitForEvent('download');
    await adminPage.getByRole('button', { name: 'تصدير CSV' }).click();
    const csvDownload = await csvDownloadPromise;
    expect(csvDownload.suggestedFilename()).toContain('drive-profit-campaign-');

    // Disable campaign via confirmation dialog
    await adminPage.getByRole('button', { name: 'إيقاف الحملة' }).click();
    await expect(adminPage.getByText('تأكيد إيقاف الحملة الترويجية')).toBeVisible();
    await adminPage.getByRole('button', { name: 'نعم، إيقاف الحملة' }).click();
    await expect(adminPage.getByRole('button', { name: 'تفعيل الحملة' })).toBeVisible();

    // Revoke user #400's promotional license -> count MUST remain 400 / 400!
    await adminPage.getByRole('button', { name: 'إلغاء الترخيص الترويجي' }).first().click();
    await expect(adminPage.getByText('تأكيد إلغاء الترخيص الترويجي')).toBeVisible();
    await adminPage.getByRole('button', { name: 'نعم، إلغاء الترخيص' }).click();
    await expect(adminPage.getByText('400 / 400')).toBeVisible();

    await user400Ctx.close();
    await user401Ctx.close();
    await adminCtx.close();
  });

  test('M3 Startup Online Resync: triggers single verify-license on clock rollback without looping, and stays usable offline when disconnected', async ({
    browser,
  }) => {
    const backend = new IsolatedSupabaseBackend();
    backend.seedCampaign({
      code: TEST_PROMO_CODE,
      maxActivations: 400,
      expiresAt: '2027-03-02T21:59:59.000Z',
      isEnabled: true,
    });

    const ctx = await browser.newContext();
    await backend.attachToContext(ctx);
    let verifyCalls = 0;
    await ctx.route('https://qa-isolated.supabase.test/functions/v1/verify-license', async (route) => {
      verifyCalls += 1;
      await route.fallback();
    });
    const page = await ctx.newPage();

    // 1. Activate promotional license
    await page.goto('/');
    await page.locator('#license-key-input').fill(TEST_PROMO_CODE);
    await page.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();
    await expect(page.getByRole('heading', { name: 'لوحة التحكم المالية' })).toBeVisible();

    // 2. Simulate OS clock rolled back earlier than lastVerifiedAt & HWM (e.g., stored lastVerifiedAt 2 days ahead of local clock)
    await page.evaluate(() => {
      const futureIso = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
      const rawLic = localStorage.getItem('drive-profit-license-receipt-v1');
      if (rawLic) {
        const parsed = JSON.parse(rawLic) as Record<string, unknown>;
        parsed.lastVerifiedAt = futureIso;
        localStorage.setItem('drive-profit-license-receipt-v1', JSON.stringify(parsed));
      }
      const rawHwm = localStorage.getItem('drive-profit-clock-hwm-v1');
      if (rawHwm) {
        const hwm = JSON.parse(rawHwm) as Record<string, unknown>;
        hwm.maxObservedTimeMs = Date.parse(futureIso);
        localStorage.setItem('drive-profit-clock-hwm-v1', JSON.stringify(hwm));
      }
    });

    // 3. Reload while online -> MUST trigger verify-license strictly ONCE (no loop!)
    verifyCalls = 0;
    await page.reload();
    await expect(page.getByRole('heading', { name: 'لوحة التحكم المالية' })).toBeVisible();
    await expect.poll(() => verifyCalls).toBe(1);
    await page.waitForTimeout(400);
    expect(verifyCalls).toBe(1);

    // 4. Reload while genuinely offline (navigator.onLine === false) -> MUST remain unlocked with ZERO verify calls
    verifyCalls = 0;
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'onLine', { get: () => false, configurable: true });
    });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'لوحة التحكم المالية' })).toBeVisible();
    await page.waitForTimeout(300);
    expect(verifyCalls).toBe(0);

    await ctx.close();
  });
});
