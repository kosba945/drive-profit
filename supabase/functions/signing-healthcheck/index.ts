import { getCorsHeaders } from '../_shared/cors.ts';
import { createSupabaseAdminClient } from '../_shared/supabaseAdmin.ts';
import {
  authorizeOwnerWithClient,
  handleSigningHealthcheckRequest,
  type OwnerAuthClientLike,
} from './handler.ts';

Deno.serve(async (req: Request) =>
  handleSigningHealthcheckRequest(req, {
    authorizeOwner: (jwt: string) =>
      authorizeOwnerWithClient(
        createSupabaseAdminClient() as unknown as OwnerAuthClientLike,
        jwt
      ),
    getPrivateKeyPem: () => Deno.env.get('LICENSE_SIGNING_PRIVATE_KEY') || '',
    getCorsHeaders,
  })
);
