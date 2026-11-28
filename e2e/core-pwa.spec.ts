import { test, expect } from '@playwright/test';
import { IsolatedSupabaseBackend } from './helpers/mockSupabaseServer';

test.describe('Core Drive Profit Workflows, Data Isolation, Mobile RTL & PWA Metadata', () => {
  test('Trip calculator, paid trip + empty movement flow, and JSON backup isolation', async ({
    browser,
  }) => {
    const backend = new IsolatedSupabaseBackend();
    const { key } = backend.seedLicense();

    const ctx = await browser.newContext();
    await backend.attachToContext(ctx);
    const page = await ctx.newPage();

    // Activate app
    await page.goto('/');
    await page.locator('#license-key-input').fill(key);
    await page.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();
    await expect(page.getByRole('heading', { name: 'لوحة التحكم المالية' })).toBeVisible();

    // 1. Trip Profitability Calculator (350 EGP, 35 KM, 10%, 6 EGP/KM => +105; +35 empty => -105)
    await page.getByRole('link', { name: 'حاسبة المشوار' }).first().click();
    await page.getByLabel('سعر المشوار المعروض').fill('350');
    await page.getByLabel('مسافة المشوار المدفوعة').fill('35');
    await expect(page.getByText('+105 ج.م')).toBeVisible();
    await expect(page.getByText('مشوار مربح — يُنصح بقبوله')).toBeVisible();

    await page.getByLabel('مسافة العودة الفاضية المتوقعة').fill('35');
    await expect(page.getByText('-105 ج.م')).toBeVisible();
    await expect(page.getByText('مشوار خاسر — لا تقبله')).toBeVisible();

    // 2. Add a Paid Trip and link an Empty Movement inside Trip Details
    await page.getByRole('link', { name: 'الرحلات' }).first().click();
    await page.getByRole('button', { name: 'إضافة رحلة جديدة' }).click();
    await page.getByLabel('نقطة الانطلاق').fill('مدينة نصر');
    await page.getByLabel('الوجهة').fill('الشيخ زايد');
    await page.getByLabel('إجمالي الأجرة').fill('350');
    await page.getByLabel('المسافة المدفوعة').fill('35');
    await page.getByRole('button', { name: 'حفظ الرحلة' }).click();

    await expect(page.getByText('مدينة نصر ← الشيخ زايد')).toBeVisible();
    await expect(page.getByText('+105 ج.م').first()).toBeVisible();

    // Open trip details & add 35 KM empty movement
    await page.getByText('مدينة نصر ← الشيخ زايد').click();
    await page.getByRole('button', { name: 'إضافة حركة فاضية' }).first().click();
    await page.getByLabel('المسافة الفاضية').fill('35');
    await page.getByRole('button', { name: 'إضافة الحركة الفاضية' }).click();
    await expect(page.getByText('-105 ج.م').first()).toBeVisible();

    // 3. Export JSON backup from Settings and verify zero license receipt data inside export
    await page.getByRole('link', { name: 'الإعدادات' }).first().click();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'تصدير نسخة احتياطية (JSON)' }).click();
    const download = await downloadPromise;
    const stream = await download.createReadStream();
    let exportedJson = '';
    if (stream) {
      for await (const chunk of stream) {
        exportedJson += chunk.toString('utf-8');
      }
    }
    expect(exportedJson).toContain('"app": "DriveProfit"');
    expect(exportedJson).toContain('مدينة نصر');
    expect(exportedJson).not.toContain('drive-profit-license-receipt-v1');
    expect(exportedJson).not.toContain('drive-profit-device-id-v1');

    // 4. Verify clearing localStorage leaves Dexie IndexedDB trip intact
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(page.getByText('تفعيل الترخيص الدائم (مدى الحياة) لجهاز واحد')).toBeVisible();

    await ctx.close();
  });

  test('Mobile viewport (390x844) renders RTL cleanly with no horizontal overflow and PWA tags', async ({
    browser,
  }) => {
    const backend = new IsolatedSupabaseBackend();
    const { key } = backend.seedLicense();

    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await backend.attachToContext(ctx);
    const page = await ctx.newPage();

    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', /#/);
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
      'href',
      '/icons/apple-touch-icon.png'
    );

    // Check zero horizontal overflow on Activation screen
    const activationOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    );
    expect(activationOverflow).toBe(false);

    // Activate & verify mobile bottom navigation + zero horizontal overflow on Dashboard
    await page.locator('#license-key-input').fill(key);
    await page.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();
    await expect(page.getByRole('heading', { name: 'لوحة التحكم المالية' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'التنقل السفلي' })).toBeVisible();

    const dashboardOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    );
    expect(dashboardOverflow).toBe(false);

    await ctx.close();
  });
});
