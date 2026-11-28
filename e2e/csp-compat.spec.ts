import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  ISOLATED_SUPABASE_URL,
  IsolatedSupabaseBackend,
  OWNER_EMAIL,
  OWNER_PASSWORD,
} from './helpers/mockSupabaseServer';

interface VercelConfig {
  headers: Array<{
    source: string;
    headers: Array<{ key: string; value: string }>;
  }>;
}

function readCspReportOnlyFromVercelJson(): string {
  const raw = fs.readFileSync(path.resolve('vercel.json'), 'utf-8');
  const parsed = JSON.parse(raw) as VercelConfig;
  const globalBlock = parsed.headers.find((h) => h.source === '/(.*)');
  const cspHeader = globalBlock?.headers.find(
    (h) => h.key === 'Content-Security-Policy-Report-Only'
  );
  if (!cspHeader?.value) {
    throw new Error('Content-Security-Policy-Report-Only header missing from vercel.json');
  }
  return cspHeader.value;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

test.describe('Content-Security-Policy-Report-Only Compatibility Verification', () => {
  test('vercel.json defines hardened CSP-Report-Only and built dist/ produces zero CSP violations', async ({
    browser,
  }) => {
    const cspPolicy = readCspReportOnlyFromVercelJson();

    // Verify essential security directives (exact Supabase origin, no wildcard)
    expect(cspPolicy).toContain("default-src 'self'");
    expect(cspPolicy).toContain("script-src 'self'");
    expect(cspPolicy).toContain('https://fjbhkfnxuppatwcbhyds.supabase.co');
    expect(cspPolicy).not.toContain('https://*.supabase.co');
    expect(cspPolicy).toContain("worker-src 'self'");
    expect(cspPolicy).toContain("manifest-src 'self'");
    expect(cspPolicy).toContain("object-src 'none'");
    expect(cspPolicy).toContain("frame-ancestors 'none'");

    // Verify production dist/index.html has zero inline scripts
    const distDir = path.resolve('dist');
    const distHtml = fs.readFileSync(path.join(distDir, 'index.html'), 'utf-8');
    const inlineScriptMatches = distHtml.match(/<script(?![^>]*\bsrc=)[^>]*>/gi) ?? [];
    expect(inlineScriptMatches).toHaveLength(0);

    // Serve built dist/ locally with exact vercel.json headers and check / and /admin in Chromium
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      let filePath = path.join(distDir, reqPath === '/' ? 'index.html' : reqPath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(distDir, 'index.html');
      }
      const ext = path.extname(filePath);
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Content-Security-Policy-Report-Only': cspPolicy,
      });
      fs.createReadStream(filePath).pipe(res);
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    const ctx = await browser.newContext();
    // Block external Google Fonts network calls so test remains 100% offline/isolated
    await ctx.route('https://fonts.googleapis.com/**', (r) =>
      r.fulfill({ status: 200, contentType: 'text/css', body: '' })
    );
    await ctx.route('https://fonts.gstatic.com/**', (r) => r.fulfill({ status: 200, body: '' }));

    const page = await ctx.newPage();
    const violations: Array<{ directive: string; blockedURI: string }> = [];
    await page.addInitScript(() => {
      (window as unknown as { __cspViolations: Array<{ directive: string; blockedURI: string }> }).__cspViolations = [];
      document.addEventListener('securitypolicyviolation', (e) => {
        (window as unknown as { __cspViolations: Array<{ directive: string; blockedURI: string }> }).__cspViolations.push({
          directive: e.violatedDirective,
          blockedURI: e.blockedURI,
        });
      });
    });

    try {
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      await expect(page.getByText('تفعيل الترخيص الدائم (مدى الحياة) لجهاز واحد')).toBeVisible();
      violations.push(
        ...(await page.evaluate(
          () =>
            (window as unknown as { __cspViolations: Array<{ directive: string; blockedURI: string }> })
              .__cspViolations
        ))
      );

      await page.goto(`${baseUrl}/admin`, { waitUntil: 'networkidle' });
      await expect(page.getByRole('heading', { name: 'إدارة تراخيص Drive Profit' })).toBeVisible();
      violations.push(
        ...(await page.evaluate(
          () =>
            (window as unknown as { __cspViolations: Array<{ directive: string; blockedURI: string }> })
              .__cspViolations
        ))
      );

      expect(violations).toEqual([]);
    } finally {
      await ctx.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('Charts, CSV/JSON exports, Supabase API calls, and Admin dashboard produce zero app CSP violations', async ({
    browser,
  }) => {
    const rawPolicy = readCspReportOnlyFromVercelJson();
    // Adapt only the connect-src host for the local isolated mock endpoint and Vite HMR dev script
    const testPolicy = rawPolicy
      .replace('https://fjbhkfnxuppatwcbhyds.supabase.co', `${ISOLATED_SUPABASE_URL} ws://127.0.0.1:4173`)
      .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'");

    const backend = new IsolatedSupabaseBackend();
    const { key } = backend.seedLicense();

    const ctx = await browser.newContext();
    await backend.attachToContext(ctx);
    await ctx.route('https://fonts.googleapis.com/**', (r) =>
      r.fulfill({ status: 200, contentType: 'text/css', body: '' })
    );
    await ctx.route('https://fonts.gstatic.com/**', (r) => r.fulfill({ status: 200, body: '' }));

    // Inject CSP-Report-Only header on local document responses
    await ctx.route('http://127.0.0.1:4173/**', async (route) => {
      const response = await route.fetch();
      const headers = {
        ...response.headers(),
        'content-security-policy-report-only': testPolicy,
      };
      await route.fulfill({ response, headers });
    });

    const page = await ctx.newPage();
    await page.addInitScript(() => {
      (window as unknown as { __cspViolations: Array<{ directive: string; blockedURI: string }> }).__cspViolations = [];
      document.addEventListener('securitypolicyviolation', (e) => {
        (window as unknown as { __cspViolations: Array<{ directive: string; blockedURI: string }> }).__cspViolations.push({
          directive: e.violatedDirective,
          blockedURI: e.blockedURI,
        });
      });
    });

    // 1. Activate + load Dashboard (Recharts)
    await page.goto('/');
    await page.locator('#license-key-input').fill(key);
    await page.getByRole('button', { name: 'تفعيل الترخيص الدائم' }).click();
    await expect(page.getByRole('heading', { name: 'لوحة التحكم المالية' })).toBeVisible();

    // 2. Reports page (Recharts + CSV blob export)
    await page.getByRole('link', { name: 'التقارير' }).first().click();
    await expect(page.getByRole('heading', { name: 'التقارير الأسبوعية والشهرية' })).toBeVisible();
    const csvDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'تصدير CSV' }).click();
    await csvDownload;

    // 3. Settings page (JSON backup blob export)
    await page.getByRole('link', { name: 'الإعدادات' }).first().click();
    const jsonDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'تصدير نسخة احتياطية (JSON)' }).click();
    await jsonDownload;

    const appViolations = await page.evaluate(
      () =>
        (window as unknown as { __cspViolations: Array<{ directive: string; blockedURI: string }> })
          .__cspViolations
    );
    expect(appViolations).toEqual([]);

    // 4. Admin login & dashboard under CSP-Report-Only
    await page.goto('/admin');
    await page.getByLabel('البريد الإلكتروني للمالك').fill(OWNER_EMAIL);
    await page.getByLabel('كلمة المرور').fill(OWNER_PASSWORD);
    await page.getByRole('button', { name: 'تسجيل دخول المالك' }).click();
    await expect(page.getByRole('heading', { name: 'لوحة إدارة التراخيص — Drive Profit' })).toBeVisible();

    const adminViolations = await page.evaluate(
      () =>
        (window as unknown as { __cspViolations: Array<{ directive: string; blockedURI: string }> })
          .__cspViolations
    );
    expect(adminViolations).toEqual([]);

    await ctx.close();
  });
});
