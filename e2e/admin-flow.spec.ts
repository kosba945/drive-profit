import { test, expect } from '@playwright/test';
import {
  IsolatedSupabaseBackend,
  OWNER_EMAIL,
  OWNER_PASSWORD,
  REGULAR_USER_EMAIL,
  REGULAR_USER_PASSWORD,
} from './helpers/mockSupabaseServer';

test.describe('Admin Authentication, Authorization & Full License Lifecycle', () => {
  test('Rejects invalid credentials and blocks regular non-owner users from /admin', async ({
    browser,
  }) => {
    const backend = new IsolatedSupabaseBackend();
    const ctx = await browser.newContext();
    await backend.attachToContext(ctx);
    const page = await ctx.newPage();

    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'إدارة تراخيص Drive Profit' })).toBeVisible();

    // Wrong password
    await page.getByLabel('البريد الإلكتروني للمالك').fill(OWNER_EMAIL);
    await page.getByLabel('كلمة المرور').fill('WrongPassword123');
    await page.getByRole('button', { name: 'تسجيل دخول المالك' }).click();
    await expect(page.getByRole('alert')).toContainText('البريد الإلكتروني أو كلمة المرور غير صحيحة');

    // Regular authenticated user (not in admin_users) -> 403 FORBIDDEN
    await page.getByLabel('البريد الإلكتروني للمالك').fill(REGULAR_USER_EMAIL);
    await page.getByLabel('كلمة المرور').fill(REGULAR_USER_PASSWORD);
    await page.getByRole('button', { name: 'تسجيل دخول المالك' }).click();
    await expect(page.getByRole('alert')).toContainText('غير مصرح لك بالوصول إلى لوحة إدارة التراخيص');

    // Dashboard controls must NOT be rendered
    await expect(page.getByRole('button', { name: 'توليد ترخيص جديد' })).toHaveCount(0);

    await ctx.close();
  });

  test('Owner generates key (shown once), edits info, transfers device via reset, revokes and restores', async ({
    browser,
  }) => {
    const backend = new IsolatedSupabaseBackend();

    const adminCtx = await browser.newContext();
    await backend.attachToContext(adminCtx);
    const adminPage = await adminCtx.newPage();

    // 1. Owner signs in
    await adminPage.goto('/admin');
    await adminPage.getByLabel('البريد الإلكتروني للمالك').fill(OWNER_EMAIL);
    await adminPage.getByLabel('كلمة المرور').fill(OWNER_PASSWORD);
    await adminPage.getByRole('button', { name: 'تسجيل دخول المالك' }).click();
    await expect(adminPage.getByRole('heading', { name: 'لوحة إدارة التراخيص — Drive Profit' })).toBeVisible();

    // 2. Generate lifetime license key
    await adminPage.getByRole('button', { name: 'توليد ترخيص جديد' }).click();
    await adminPage.getByLabel('اسم العميل').fill('محمود السائق');
    await adminPage.getByLabel('رقم الهاتف أو البريد الإلكتروني (اختياري)').fill('01098765432');
    await adminPage.getByRole('button', { name: 'توليد المفتاح الآن' }).click();

    // Verify one-time reveal modal shows valid DP-XXXX-XXXX-XXXX key
    await expect(adminPage.getByText('تم توليد مفتاح الترخيص بنجاح')).toBeVisible();
    const keyLocator = adminPage.locator('.select-all');
    const generatedKey = (await keyLocator.innerText()).trim();
    expect(generatedKey).toMatch(/^DP-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    // Close modal -> plaintext key must no longer exist in DOM, only masked prefix
    await adminPage.getByRole('button', { name: 'حفظت المفتاح — إغلاق' }).click();
    await expect(adminPage.getByText(generatedKey)).toHaveCount(0);
    await expect(adminPage.getByText(`${generatedKey.slice(0, 7)}-****-****`)).toBeVisible();

    // 3. Edit customer info & notes
    await adminPage.getByRole('button', { name: 'تعديل' }).first().click();
    await adminPage.getByLabel('اسم العميل').fill('محمود عبد الله');
    await adminPage.getByRole('button', { name: 'حفظ التعديلات' }).click();
    await expect(adminPage.getByText('محمود عبد الله')).toBeVisible();

    // 4. Customer Device 1 activates the generated key
    const dev1Ctx = await browser.newContext();
    await backend.attachToContext(dev1Ctx);
    const dev1Page = await dev1Ctx.newPage();
    await dev1Page.goto('/');
    await dev1Page.locator('#license-key-input').fill(generatedKey);
    await dev1Page.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();
    await expect(dev1Page.getByRole('heading', { name: 'لوحة التحكم المالية' })).toBeVisible();

    // Refresh admin list -> shows "مفعّل على جهاز" and Reset button
    await adminPage.getByRole('button', { name: 'تحديث' }).click();
    await expect(adminPage.getByText('مفعّل على جهاز').first()).toBeVisible();

    // 5. Device 2 is blocked before reset
    const dev2Ctx = await browser.newContext();
    await backend.attachToContext(dev2Ctx);
    const dev2Page = await dev2Ctx.newPage();
    await dev2Page.goto('/');
    await dev2Page.locator('#license-key-input').fill(generatedKey);
    await dev2Page.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();
    await expect(dev2Page.getByRole('alert')).toContainText('مُفعّل بالفعل على جهاز آخر');

    // 6. Owner resets device activation with confirmation dialog
    await adminPage.getByRole('button', { name: 'إعادة ضبط الجهاز' }).click();
    await expect(adminPage.getByText('تأكيد إعادة ضبط الجهاز')).toBeVisible();
    await adminPage.getByRole('button', { name: 'نعم، إعادة ضبط الجهاز' }).click();
    await expect(adminPage.getByText('جاهز للتفعيل').first()).toBeVisible();

    // Device 2 can now activate successfully!
    await dev2Page.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();
    await expect(dev2Page.getByRole('heading', { name: 'لوحة التحكم المالية' })).toBeVisible();

    // 7. Owner revokes license with confirmation dialog
    await adminPage.getByRole('button', { name: 'تحديث' }).click();
    await adminPage.getByRole('button', { name: 'إلغاء الترخيص' }).click();
    await expect(adminPage.getByText('تأكيد إلغاء الترخيص')).toBeVisible();
    await adminPage.getByRole('button', { name: 'نعم، إلغاء الترخيص' }).click();
    await expect(adminPage.getByText('ملغي').first()).toBeVisible();

    // 8. Owner restores license with confirmation dialog
    await adminPage.getByRole('button', { name: 'استعادة' }).click();
    await expect(adminPage.getByText('تأكيد استعادة الترخيص')).toBeVisible();
    await adminPage.getByRole('button', { name: 'نعم، استعادة' }).click();
    await expect(adminPage.getByText('جاهز للتفعيل').first()).toBeVisible();

    // 9. Owner signs out -> returns to login form
    await adminPage.getByRole('button', { name: 'خروج' }).click();
    await expect(adminPage.getByRole('button', { name: 'تسجيل دخول المالك' })).toBeVisible();

    await adminCtx.close();
    await dev1Ctx.close();
    await dev2Ctx.close();
  });
});
