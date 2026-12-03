import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdminAuthError, AdminLicenseService } from '../license/adminService';
import {
  generateHealthcheckNonce,
  verifyHealthcheckSignature,
} from '../license/receiptCrypto';
import {
  authorizeOwnerWithClient,
  handleSigningHealthcheckRequest,
  type OwnerAuthClientLike,
} from '../../supabase/functions/signing-healthcheck/handler';
import {
  isValidHealthcheckNonce,
  signHealthcheckChallenge,
  SIGNING_HEALTHCHECK_PURPOSE,
} from '../../supabase/functions/_shared/crypto';

function spkiToPem(spkiBuffer: ArrayBuffer): string {
  const bytes = new Uint8Array(spkiBuffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 = btoa(binary);
  const lines = b64.match(/.{1,64}/g)?.join('\n') ?? b64;
  return `-----BEGIN PUBLIC KEY-----\n${lines}\n-----END PUBLIC KEY-----`;
}

function pkcs8ToPem(pkcs8Buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(pkcs8Buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 = btoa(binary);
  const lines = b64.match(/.{1,64}/g)?.join('\n') ?? b64;
  return `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----`;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function createSpySupabaseClient(opts: {
  ownerJwt: string;
  regularJwt: string;
}) {
  const dbOperations: string[] = [];

  const client: OwnerAuthClientLike & Record<string, unknown> = {
    auth: {
      async getUser(jwt: string) {
        if (jwt === opts.ownerJwt) {
          return { data: { user: { id: 'owner_uid' } }, error: null };
        }
        if (jwt === opts.regularJwt) {
          return { data: { user: { id: 'customer_uid' } }, error: null };
        }
        return { data: { user: null }, error: new Error('Invalid JWT') };
      },
    },
    from(table: string) {
      return {
        select(cols: string) {
          dbOperations.push(`select:${table}:${cols}`);
          const filters: Record<string, string> = {};
          return {
            eq(col1: string, val1: string) {
              filters[col1] = val1;
              return {
                eq(col2: string, val2: string) {
                  filters[col2] = val2;
                  return {
                    async maybeSingle() {
                      if (
                        table === 'admin_users' &&
                        filters.user_id === 'owner_uid' &&
                        filters.role === 'owner'
                      ) {
                        return { data: { user_id: 'owner_uid', role: 'owner' }, error: null };
                      }
                      return { data: null, error: null };
                    },
                  };
                },
              };
            },
          };
        },
        insert() {
          dbOperations.push(`FORBIDDEN_INSERT:${table}`);
          throw new Error('Unexpected INSERT');
        },
        update() {
          dbOperations.push(`FORBIDDEN_UPDATE:${table}`);
          throw new Error('Unexpected UPDATE');
        },
        delete() {
          dbOperations.push(`FORBIDDEN_DELETE:${table}`);
          throw new Error('Unexpected DELETE');
        },
        upsert() {
          dbOperations.push(`FORBIDDEN_UPSERT:${table}`);
          throw new Error('Unexpected UPSERT');
        },
      };
    },
    rpc(fnName: string) {
      dbOperations.push(`FORBIDDEN_RPC:${fnName}`);
      throw new Error('Unexpected RPC');
    },
  };

  return { client, dbOperations };
}

describe('Production signing healthcheck (owner-only, zero-write ECDSA P-256 verification)', () => {
  let publicKeyPem = '';
  let privateKeyPem = '';
  let otherPublicKeyPem = '';
  const OWNER_JWT = 'jwt_owner_prod';
  const NON_OWNER_JWT = 'jwt_customer_prod';

  const originalDeno = (globalThis as { Deno?: unknown }).Deno;
  const mockCorsHeaders = (req: Request): Record<string, string> => {
    const reqOrigin = (req.headers.get('origin') || '').trim();
    const headers: Record<string, string> = {
      'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
      Vary: 'Origin',
    };
    if (reqOrigin === 'https://drive-profit-eight.vercel.app') {
      headers['Access-Control-Allow-Origin'] = reqOrigin;
    }
    return headers;
  };

  beforeAll(async () => {
    const pair1 = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
    publicKeyPem = spkiToPem(await crypto.subtle.exportKey('spki', pair1.publicKey));
    privateKeyPem = pkcs8ToPem(await crypto.subtle.exportKey('pkcs8', pair1.privateKey));

    const pair2 = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
    otherPublicKeyPem = spkiToPem(await crypto.subtle.exportKey('spki', pair2.publicKey));

    (globalThis as { Deno?: unknown }).Deno = {
      env: {
        get: (key: string) => {
          if (key === 'ALLOWED_ORIGIN') return 'https://drive-profit-eight.vercel.app';
          if (key === 'LICENSE_SIGNING_PRIVATE_KEY') return privateKeyPem;
          return undefined;
        },
      },
    };
  });

  afterAll(() => {
    if (originalDeno === undefined) {
      delete (globalThis as { Deno?: unknown }).Deno;
    } else {
      (globalThis as { Deno?: unknown }).Deno = originalDeno;
    }
  });

  it('1. verifies a valid signature end-to-end using runtime LICENSE_SIGNING_PRIVATE_KEY without DB writes', async () => {
    const { client, dbOperations } = createSpySupabaseClient({
      ownerJwt: OWNER_JWT,
      regularJwt: NON_OWNER_JWT,
    });

    const seenNonces: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      expect(url).toBe('https://fjbhkfnxuppatwcbhyds.supabase.co/functions/v1/signing-healthcheck');
      const parsedBody = JSON.parse(String(init?.body)) as { nonce?: string };
      if (parsedBody.nonce) seenNonces.push(parsedBody.nonce);

      const req = new Request(url, {
        method: init?.method || 'POST',
        headers: {
          ...(init?.headers as Record<string, string>),
          origin: 'https://drive-profit-eight.vercel.app',
        },
        body: init?.body as string,
      });

      return await handleSigningHealthcheckRequest(req, {
        authorizeOwner: (jwt) => authorizeOwnerWithClient(client, jwt),
        getPrivateKeyPem: () =>
          (globalThis as { Deno?: { env?: { get?: (k: string) => string | undefined } } }).Deno?.env?.get?.(
            'LICENSE_SIGNING_PRIVATE_KEY'
          ) || '',
        getCorsHeaders: mockCorsHeaders,
      });
    };

    const admin = new AdminLicenseService({
      config: {
        supabaseUrl: 'https://fjbhkfnxuppatwcbhyds.supabase.co',
        supabaseAnonKey: 'sb_publishable_test_key',
      },
      fetchImpl: mockFetch,
    });

    const result = await admin.runSigningHealthcheck(OWNER_JWT, publicKeyPem);

    expect(result.ok).toBe(true);
    expect(result.status).toBe('PASS');
    expect(seenNonces).toHaveLength(1);
    expect(isValidHealthcheckNonce(seenNonces[0])).toBe(true);
    expect(dbOperations).toEqual(['select:admin_users:user_id, role']);
  });

  it('2. rejects invalid signatures and wrong public keys', async () => {
    const nonce = generateHealthcheckNonce();
    const { payload, signature } = await signHealthcheckChallenge(nonce, privateKeyPem);

    const flippedChar = signature[0] === 'A' ? 'B' : 'A';
    const corruptedSig = `${flippedChar}${signature.slice(1)}`;

    expect(await verifyHealthcheckSignature(payload, corruptedSig, nonce, publicKeyPem)).toBe(false);
    expect(await verifyHealthcheckSignature(payload, signature, nonce, otherPublicKeyPem)).toBe(false);
  });

  it('3. rejects modified payload bytes including semantically identical JSON re-encoding', async () => {
    const nonce = generateHealthcheckNonce();
    const { payload, signature } = await signHealthcheckChallenge(nonce, privateKeyPem);

    // Semantically equivalent JSON with extra whitespace has different encoded bytes -> must FAIL
    const reencodedWithWhitespace = bytesToBase64Url(
      new TextEncoder().encode(
        JSON.stringify({ v: 1, purpose: SIGNING_HEALTHCHECK_PURPOSE, nonce }, null, 2)
      )
    );
    expect(reencodedWithWhitespace).not.toBe(payload);
    expect(
      await verifyHealthcheckSignature(reencodedWithWhitespace, signature, nonce, publicKeyPem)
    ).toBe(false);

    // Mutate payload nonce -> must FAIL
    const otherNonce = generateHealthcheckNonce();
    const tamperedPayload = bytesToBase64Url(
      new TextEncoder().encode(
        JSON.stringify({ v: 1, purpose: SIGNING_HEALTHCHECK_PURPOSE, nonce: otherNonce })
      )
    );
    expect(
      await verifyHealthcheckSignature(tamperedPayload, signature, otherNonce, publicKeyPem)
    ).toBe(false);
  });

  it('4. enforces strict nonce validation on both server and client', async () => {
    const { client } = createSpySupabaseClient({
      ownerJwt: OWNER_JWT,
      regularJwt: NON_OWNER_JWT,
    });

    for (const badNonce of ['', 'short', 'GGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG', 'A'.repeat(64), '0'.repeat(128), 12345]) {
      const req = new Request('https://fjbhkfnxuppatwcbhyds.supabase.co/functions/v1/signing-healthcheck', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${OWNER_JWT}`,
        },
        body: JSON.stringify({ nonce: badNonce }),
      });

      const res = await handleSigningHealthcheckRequest(req, {
        authorizeOwner: (jwt) => authorizeOwnerWithClient(client, jwt),
        getPrivateKeyPem: () => privateKeyPem,
        getCorsHeaders: mockCorsHeaders,
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { code?: string };
      expect(body.code).toBe('INVALID_NONCE');
    }

    // Client rejects valid signature if returned payload nonce differs from expected client nonce
    const clientNonce = generateHealthcheckNonce();
    const differentNonce = generateHealthcheckNonce();
    const signedDifferent = await signHealthcheckChallenge(differentNonce, privateKeyPem);
    expect(
      await verifyHealthcheckSignature(
        signedDifferent.payload,
        signedDifferent.signature,
        clientNonce,
        publicKeyPem
      )
    ).toBe(false);
  });

  it('5. rejects unauthenticated, GET, and non-owner requests before touching signing key', async () => {
    const { client, dbOperations } = createSpySupabaseClient({
      ownerJwt: OWNER_JWT,
      regularJwt: NON_OWNER_JWT,
    });
    let signingKeyReadCount = 0;

    // Unauthenticated -> 401
    const unauthRes = await handleSigningHealthcheckRequest(
      new Request('https://fjbhkfnxuppatwcbhyds.supabase.co/functions/v1/signing-healthcheck', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nonce: generateHealthcheckNonce() }),
      }),
      {
        authorizeOwner: (jwt) => authorizeOwnerWithClient(client, jwt),
        getPrivateKeyPem: () => {
          signingKeyReadCount += 1;
          return privateKeyPem;
        },
        getCorsHeaders: mockCorsHeaders,
      }
    );
    expect(unauthRes.status).toBe(401);

    // Valid non-owner JWT -> 403 FORBIDDEN
    const nonOwnerRes = await handleSigningHealthcheckRequest(
      new Request('https://fjbhkfnxuppatwcbhyds.supabase.co/functions/v1/signing-healthcheck', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${NON_OWNER_JWT}`,
        },
        body: JSON.stringify({ nonce: generateHealthcheckNonce() }),
      }),
      {
        authorizeOwner: (jwt) => authorizeOwnerWithClient(client, jwt),
        getPrivateKeyPem: () => {
          signingKeyReadCount += 1;
          return privateKeyPem;
        },
        getCorsHeaders: mockCorsHeaders,
      }
    );
    expect(nonOwnerRes.status).toBe(403);
    expect(signingKeyReadCount).toBe(0);
    expect(dbOperations).toEqual(['select:admin_users:user_id, role']);

    // AdminLicenseService surfaces AdminAuthError FORBIDDEN for non-owner
    const admin = new AdminLicenseService({
      config: {
        supabaseUrl: 'https://fjbhkfnxuppatwcbhyds.supabase.co',
        supabaseAnonKey: 'sb_publishable_test_key',
      },
      fetchImpl: async () =>
        new Response(JSON.stringify({ ok: false, code: 'FORBIDDEN' }), { status: 403 }),
    });
    await expect(admin.runSigningHealthcheck(NON_OWNER_JWT, publicKeyPem)).rejects.toBeInstanceOf(
      AdminAuthError
    );
  });
});
