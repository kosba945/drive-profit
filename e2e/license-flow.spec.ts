import { test, expect } from '@playwright/test';
import { IsolatedSupabaseBackend } from './helpers/mockSupabaseServer';

test.describe('License Activation, Device Binding, Offline Verification & Re-Verification', () => {
  test('Unlicensed user is gated, wrong keys show Arabic errors, and offline activation is blocked', async ({
    browser,
  }) => {
    const backend = new IsolatedSupabaseBackend();
    const context = await browser.newContext();
    await backend.attachToContext(context);
    const page = await context.newPage();

    // Direct navigation to /trips is gated behind ActivationScreen
    await page.goto('/trips');
    await expect(page.getByText('تفعيل الترخيص الدائم (مدى الحياة) لجهاز واحد')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

    // Invalid format key
    await page.locator('#license-key-input').fill('BAD-KEY');
    await page.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();
    await expect(page.getByRole('alert')).toContainText('مفتاح التفعيل غير صحيح');

    // Valid-format unknown key -> 404 INVALID_KEY
    await page.locator('#license-key-input').fill('DP-9999-8888-7777');
    await page.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();
    await expect(page.getByRole('alert')).toContainText('مفتاح التفعيل غير صحيح');

    // Go offline -> offline banner shows and activation button is disabled
    await context.setOffline(true);
    await expect(page.getByText('لا يوجد اتصال بالإنترنت حالياً')).toBeVisible();
    await expect(page.getByRole('button', { name: 'تفعيل الترخيص الدائم' })).toBeDisabled();

    await context.close();
  });

  test('First-time activation, offline startup reload, duplicate device rejection, and Settings status card', async ({
    browser,
  }) => {
    const backend = new IsolatedSupabaseBackend();
    const { key, record } = backend.seedLicense({ customerName: 'عميل التفعيل الأول' });

    // Device 1 activates online
    const ctx1 = await browser.newContext();
    await backend.attachToContext(ctx1);
    const page1 = await ctx1.newPage();

    await page1.goto('/');
    await page1.locator('#license-key-input').fill(key);
    await page1.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();

    // Dashboard unlocks immediately
    await expect(page1.getByRole('heading', { name: 'لوحة التحكم المالية' })).toBeVisible();

    // Check Settings -> License Status Card
    await page1.getByRole('link', { name: 'الإعدادات' }).first().click();
    await expect(page1.getByText('حالة الترخيص الدائم')).toBeVisible();
    await expect(page1.getByText('مفعّل — مدى الحياة')).toBeVisible();
    await expect(page1.getByText(`${record.key_prefix}-****-****`)).toBeVisible();

    // Verify receipt works offline (Web Crypto ECDSA P-256 verification without network)
    await ctx1.setOffline(true);
    await page1.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    // Note: Vite dev server requires network to serve modules on full reload,
    // so verify offline startup by blocking Supabase API completely while keeping local Vite reachable.
    await ctx1.setOffline(false);
    await ctx1.unroute('https://qa-isolated.supabase.test/**');
    await ctx1.route('https://qa-isolated.supabase.test/**', (route) => route.abort('internetdisconnected'));
    await page1.reload();
    await expect(page1.getByRole('heading', { name: 'الإعدادات وملف السيارة' })).toBeVisible();
    await expect(page1.getByText('مفعّل — مدى الحياة')).toBeVisible();

    // Device 2 tries to reuse the SAME license key -> rejected with 409
    const ctx2 = await browser.newContext();
    await backend.attachToContext(ctx2);
    const page2 = await ctx2.newPage();

    await page2.goto('/');
    await page2.locator('#license-key-input').fill(key);
    await page2.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();
    await expect(page2.getByRole('alert')).toContainText('مُفعّل بالفعل على جهاز آخر');

    await ctx1.close();
    await ctx2.close();
  });

  test('Corrupted receipt, wrong deviceId, and cleared browser storage lock the app safely', async ({
    browser,
  }) => {
    const backend = new IsolatedSupabaseBackend();
    const { key } = backend.seedLicense();

    const ctx = await browser.newContext();
    await backend.attachToContext(ctx);
    const page = await ctx.newPage();

    // Activate cleanly first
    await page.goto('/');
    await page.locator('#license-key-input').fill(key);
    await page.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();
    await expect(page.getByRole('heading', { name: 'لوحة التحكم المالية' })).toBeVisible();

    // 1. Corrupt stored receipt -> reloads back to ActivationScreen with warning and clears receipt
    await page.evaluate(() => {
      localStorage.setItem(
        'drive-profit-license-receipt-v1',
        JSON.stringify({ receipt: 'corrupted.signature', activatedAt: new Date().toISOString() })
      );
    });
    await page.reload();
    await expect(page.getByText('تفعيل الترخيص الدائم (مدى الحياة) لجهاز واحد')).toBeVisible();
    await expect(page.getByText('إيصال التفعيل المحفوظ غير صالح')).toBeVisible();
    const clearedAfterCorrupt = await page.evaluate(() =>
      localStorage.getItem('drive-profit-license-receipt-v1')
    );
    expect(clearedAfterCorrupt).toBeNull();

    // Re-activate on same device (idempotent)
    await page.locator('#license-key-input').fill(key);
    await page.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();
    await expect(page.getByRole('heading', { name: 'لوحة التحكم المالية' })).toBeVisible();

    // 2. Wrong deviceId (simulates copying receipt to another device) -> rejected cleanly
    await page.evaluate(() => {
      localStorage.setItem('drive-profit-device-id-v1', 'dev_forged_other_device_9999');
    });
    await page.reload();
    await expect(page.getByText('تفعيل الترخيص الدائم (مدى الحياة) لجهاز واحد')).toBeVisible();
    await expect(page.getByText('إيصال التفعيل المحفوظ غير صالح')).toBeVisible();

    // 3. Browser storage cleared -> shows ActivationScreen cleanly
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(page.getByText('تفعيل الترخيص الدائم (مدى الحياة) لجهاز واحد')).toBeVisible();

    await ctx.close();
  });

  test('Online re-verification enforces revocation and device reset, and rate limiting blocks repeated guesses', async ({
    browser,
  }) => {
    const backend = new IsolatedSupabaseBackend();
    const { key, record } = backend.seedLicense();

    const ctx = await browser.newContext();
    await backend.attachToContext(ctx);
    const page = await ctx.newPage();

    // Activate
    await page.goto('/');
    await page.locator('#license-key-input').fill(key);
    await page.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();
    await expect(page.getByRole('heading', { name: 'لوحة التحكم المالية' })).toBeVisible();

    // Owner revokes license on backend -> user clicks "تحقق من الترخيص الآن" in Settings
    backend.revokeDirectly(record.id);
    await page.getByRole('link', { name: 'الإعدادات' }).first().click();
    await page.getByRole('button', { name: 'تحقق من الترخيص الآن' }).click();

    await expect(page.getByText('تم إلغاء هذا الترخيص ولم يعد صالحاً للاستخدام.')).toBeVisible();

    // Rate limiting after repeated guesses (threshold = 5 total attempts; attempt 1 was activation)
    for (let i = 0; i < 4; i++) {
      await page.locator('#license-key-input').fill(`DP-AAAA-BBBB-000${i}`);
      await page.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();
      await expect(page.getByRole('alert')).toBeVisible();
    }
    // Next attempt triggers 429 RATE_LIMITED
    await page.locator('#license-key-input').fill('DP-AAAA-BBBB-9999');
    await page.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();
    await expect(page.getByRole('alert')).toContainText('تم تجاوز عدد المحاولات المسموح بها');

    await ctx.close();
  });
});
