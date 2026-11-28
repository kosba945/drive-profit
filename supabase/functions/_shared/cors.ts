export function getCorsHeaders(req: Request): Record<string, string> {
  const configured = (Deno.env.get('ALLOWED_ORIGIN') || '*').trim();
  const reqOrigin = (req.headers.get('origin') || '').trim();

  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'X-Content-Type-Options': 'nosniff',
  };

  if (configured === '*') {
    headers['Access-Control-Allow-Origin'] = '*';
  } else {
    const allowedList = configured
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    headers['Vary'] = 'Origin';
    if (reqOrigin && allowedList.includes(reqOrigin)) {
      headers['Access-Control-Allow-Origin'] = reqOrigin;
    } else if (!reqOrigin && allowedList.length > 0) {
      headers['Access-Control-Allow-Origin'] = allowedList[0];
    }
    // If a browser sends an unlisted Origin, omit Access-Control-Allow-Origin so CORS blocks it cleanly.
  }

  return headers;
}

export function jsonResponse(
  req: Request,
  body: Record<string, unknown>,
  status = 200
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...getCorsHeaders(req),
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}
