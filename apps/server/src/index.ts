/**
 * Cloudflare Worker entry point.
 * Routes:
 *   GET  /health                 -> liveness probe
 *   ANY  /room/:campaignId       -> WebSocket upgrade into the CampaignRoom Durable Object
 *   POST /api/roll               -> (fallback) single-shot authoritative roll over HTTP
 * All responses carry CORS headers restricted to ALLOWED_ORIGIN.
 */
import { rollDice } from './dice';

// Durable Object classes must be exported from the worker entry module.
export { CampaignRoom } from './campaign-room';

export interface Env {
  CAMPAIGN_ROOM: DurableObjectNamespace;
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  ALLOWED_ORIGIN: string;
}

function corsHeaders(env: Env): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
  };
}

function json(data: unknown, status = 200, env?: Env): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...(env ? corsHeaders(env) : {}) },
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }

    if (url.pathname === '/health') {
      return json({ ok: true, service: 'dnd-online-api', time: Date.now() }, 200, env);
    }

    // Real-time game room: /room/:campaignId (WebSocket)
    const roomMatch = /^\/room\/([a-zA-Z0-9-]{4,64})$/.exec(url.pathname);
    if (roomMatch) {
      const upgradeHeader = request.headers.get('Upgrade');
      if (upgradeHeader !== 'websocket') {
        return json({ error: 'Expected WebSocket upgrade' }, 400, env);
      }
      const id = env.CAMPAIGN_ROOM.idFromName(roomMatch[1]);
      const stub = env.CAMPAIGN_ROOM.get(id);
      // Forward Authorization header so the DO can verify the Supabase JWT.
      return stub.fetch(request);
    }

    // Fallback HTTP roll endpoint (rate-limited per IP by simple counter).
    if (url.pathname === '/api/roll' && request.method === 'POST') {
      const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
      const ns = env.CAMPAIGN_ROOM.idFromName('ratelimit');
      // Delegate simple rate limiting to a tiny DO so it survives isolates.
      const rl = await env.CAMPAIGN_ROOM.get(ns).fetch('https://internal/ratelimit', {
        method: 'POST',
        body: JSON.stringify({ ip }),
      });
      if (!rl.ok) return json({ error: 'Rate limit exceeded' }, 429, env);

      try {
        const auth = request.headers.get('Authorization') ?? '';
        const token = auth.replace(/^Bearer\\s+/i, '');
        if (!token) return json({ error: 'Authentication required' }, 401, env);
        const authRes = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
          headers: { Authorization: `Bearer ${token}`, apikey: env.SUPABASE_SERVICE_ROLE_KEY },
        });
        if (!authRes.ok) return json({ error: 'Invalid session' }, 401, env);
        const user = await authRes.json() as { id: string; email?: string; user_metadata?: { display_name?: string } };
        const body = (await request.json()) as { expression?: string; campaignId?: string };
        if (!body.expression || !body.campaignId) return json({ error: 'expression and campaignId are required' }, 400, env);
        const memberRes = await fetch(`${env.SUPABASE_URL}/rest/v1/campaign_members?campaign_id=eq.${encodeURIComponent(body.campaignId)}&user_id=eq.${encodeURIComponent(user.id)}&select=user_id&limit=1`, {
          headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` },
        });
        if (!memberRes.ok) return json({ error: 'Could not verify campaign membership' }, 503, env);
        const members = await memberRes.json() as { user_id: string }[];
        if (!members.length) return json({ error: 'Not a campaign member' }, 403, env);
        const name = user.user_metadata?.display_name || user.email?.split('@')[0] || 'Adventurer';
        const result = rollDice(String(body.expression), user.id, name);
        return json(result, 200, env);
      } catch (e) {
        return json({ error: e instanceof Error ? e.message : 'Roll failed' }, 400, env);
      }
    }

    return json({ error: 'Not found' }, 404, env);
  },
} satisfies ExportedHandler<Env>;
