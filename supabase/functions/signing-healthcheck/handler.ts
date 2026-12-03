import {
  isValidHealthcheckNonce,
  signHealthcheckChallenge,
  validateSigningPrivateKey,
} from '../_shared/crypto.ts';

export type OwnerAuthVerdict =
  | { status: 'ok' }
  | { status: 'unauthorized' }
  | { status: 'forbidden' }
  | { status: 'server_error' };

export interface OwnerAuthClientLike {
  auth: {
    getUser: (jwt: string) => Promise<{
      data: { user: { id: string } | null };
      error: unknown;
    }>;
  };
  from: (table: string) => {
    select: (cols: string) => {
      eq: (
        col: string,
        val: string
      ) => {
        eq: (
          col: string,
          val: string
        ) => {
          maybeSingle: () => Promise<{
            data: { user_id: string; role: string } | null;
            error: unknown;
          }>;
        };
      };
    };
  };
}

/**
 * Verifies a Supabase Auth Bearer JWT and confirms `admin_users.role === 'owner'`
 * using a strictly SELECT-only lookup with zero database writes.
 */
export async function authorizeOwnerWithClient(
  supabase: OwnerAuthClientLike,
  jwt: string
): Promise<OwnerAuthVerdict> {
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser(jwt);

  if (userError || !user) {
    return { status: 'unauthorized' };
  }

  const { data: adminRow, error: adminErr } = await supabase
    .from('admin_users')
    .select('user_id, role')
    .eq('user_id', user.id)
    .eq('role', 'owner')
    .maybeSingle();

  if (adminErr) {
    return { status: 'server_error' };
  }
  if (!adminRow) {
    return { status: 'forbidden' };
  }

  return { status: 'ok' };
}

export interface SigningHealthcheckHandlerDeps {
  authorizeOwner: (jwt: string) => Promise<OwnerAuthVerdict>;
  getPrivateKeyPem: () => string;
  getCorsHeaders: (req: Request) => Record<string, string>;
}

function buildJsonResponse(
  corsHeaders: Record<string, string>,
  body: Record<string, unknown>,
  status = 200
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

/**
 * Pure request handler for the owner-only signing healthcheck.
 * Never mutates database state, never logs secrets/tokens/nonces,
 * and signs only validated healthcheck nonces.
 */
export async function handleSigningHealthcheckRequest(
  req: Request,
  deps: SigningHealthcheckHandlerDeps
): Promise<Response> {
  const corsHeaders = deps.getCorsHeaders(req);

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return buildJsonResponse(corsHeaders, { ok: false, code: 'METHOD_NOT_ALLOWED' }, 405);
  }

  try {
    const authHeader = req.headers.get('authorization') || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      return buildJsonResponse(corsHeaders, { ok: false, code: 'UNAUTHORIZED' }, 401);
    }
    const jwt = match[1].trim();
    if (!jwt) {
      return buildJsonResponse(corsHeaders, { ok: false, code: 'UNAUTHORIZED' }, 401);
    }

    const authVerdict = await deps.authorizeOwner(jwt);
    if (authVerdict.status === 'unauthorized') {
      return buildJsonResponse(corsHeaders, { ok: false, code: 'UNAUTHORIZED' }, 401);
    }
    if (authVerdict.status === 'forbidden') {
      return buildJsonResponse(corsHeaders, { ok: false, code: 'FORBIDDEN' }, 403);
    }
    if (authVerdict.status === 'server_error') {
      return buildJsonResponse(corsHeaders, { ok: false, code: 'SERVER_ERROR' }, 500);
    }

    let body: { nonce?: unknown };
    try {
      body = (await req.json()) as { nonce?: unknown };
    } catch {
      return buildJsonResponse(corsHeaders, { ok: false, code: 'INVALID_REQUEST' }, 400);
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return buildJsonResponse(corsHeaders, { ok: false, code: 'INVALID_REQUEST' }, 400);
    }

    if (!isValidHealthcheckNonce(body.nonce)) {
      return buildJsonResponse(corsHeaders, { ok: false, code: 'INVALID_NONCE' }, 400);
    }

    const privateKeyPem = deps.getPrivateKeyPem();
    if (!(await validateSigningPrivateKey(privateKeyPem))) {
      console.error('Missing or invalid LICENSE_SIGNING_PRIVATE_KEY secret');
      return buildJsonResponse(corsHeaders, { ok: false, code: 'SERVER_MISCONFIGURED' }, 500);
    }

    const { payload, signature } = await signHealthcheckChallenge(body.nonce, privateKeyPem);
    return buildJsonResponse(corsHeaders, { ok: true, payload, signature }, 200);
  } catch (err) {
    console.error(
      'signing-healthcheck unhandled error:',
      err instanceof Error ? err.message : 'unknown'
    );
    return buildJsonResponse(corsHeaders, { ok: false, code: 'SERVER_ERROR' }, 500);
  }
}
