/**
 * CampaignRoom - one Durable Object per campaign.
 * Responsibilities:
 *  - Real-time WebSocket hub (chat, dice results, token moves, fog of war,
 *    combat updates, WebRTC voice signaling relay).
 *  - Authoritative server-side dice rolling (clients never self-report results).
 *  - Presence (online/offline, mic state, push-to-talk).
 *  - Ephemeral game-state cache + recent chat history in SQLite storage
 *    (Durable Objects SQLite backend - available on the Workers Free plan).
 *  - Membership enforcement: every connection is verified against Supabase
 *    Auth (JWT) AND the campaign_members table before joining.
 */
import { rollDice, rollAbility, DiceRollResult } from './dice';

export interface Env {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  ALLOWED_ORIGIN: string;
}

interface Client {
  ws: WebSocket;
  userId: string;
  name: string;
  isGM: boolean;
  joinedAt: number;
  msgCount: number;
  msgWindowStart: number;
}

interface StoredMessage {
  id: string;
  type: string;
  from: string;
  fromName: string;
  payload: Record<string, unknown>;
  ts: number;
}

/** Shape of a row read back from the messages table (index signature
 *  satisfies SqlStorage.exec's row-type constraint). */
interface MessageRow {
  id: string;
  type: string;
  from_id: string;
  from_name: string;
  payload: string;
  ts: number;
  [key: string]: string | number;
}

const RATE_LIMIT = { windowMs: 5000, maxMsgs: 40 };
const HISTORY_LIMIT = 200;

export class CampaignRoom {
  private state: DurableObjectState;
  private env: Env;
  private clients = new Map<WebSocket, Client>();

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
    // Kick off storage init so SQLite tables exist before first message.
    this.state.blockConcurrencyWhile(() => this.initStorage());
  }

  private async initStorage() {
    await this.state.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        from_id TEXT NOT NULL,
        from_name TEXT NOT NULL,
        payload TEXT NOT NULL,
        ts INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS game_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS rate_limits (
        ip TEXT PRIMARY KEY,
        count INTEGER NOT NULL,
        window_start INTEGER NOT NULL
      );
    `);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // Internal rate-limit endpoint used by the Worker (/api/roll).
    if (url.pathname === '/ratelimit') {
      const { ip } = (await request.json()) as { ip: string };
      const now = Date.now();
      const rows = this.state.storage.sql.exec<{ count: number; window_start: number }>(
        'SELECT count, window_start FROM rate_limits WHERE ip = ?', ip,
      ).toArray();
      let entry = rows[0];
      if (!entry || now - entry.window_start > 60_000) {
        entry = { count: 0, window_start: now };
      }
      entry.count += 1;
      this.state.storage.sql.exec(
        'INSERT INTO rate_limits (ip, count, window_start) VALUES (?, ?, ?) ON CONFLICT(ip) DO UPDATE SET count = excluded.count, window_start = excluded.window_start',
        ip, entry.count, entry.window_start,
      );
      return new Response(entry.count <= 30 ? 'ok' : 'limited', { status: entry.count <= 30 ? 200 : 429 });
    }

    const upgrade = request.headers.get('Upgrade');
    if (upgrade !== 'websocket') return new Response('Expected WebSocket', { status: 400 });

    // --- Authenticate via Supabase JWT -------------------------------------
    // Browsers cannot set headers on WebSocket handshakes, so the client
    // passes the JWT as a query param (safe over WSS; Cloudflare does not
    // log query strings). Header is accepted too for non-browser clients.
    const token =
      url.searchParams.get('token') ??
      (request.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    if (!token) return new Response('Unauthorized: missing token', { status: 401 });

    let user: { id: string; email?: string; user_metadata?: { display_name?: string } };
    try {
      const res = await fetch(`${this.env.SUPABASE_URL}/auth/v1/user`, {
        headers: { Authorization: `Bearer ${token}`, apikey: this.env.SUPABASE_SERVICE_ROLE_KEY },
      });
      if (!res.ok) return new Response('Unauthorized: invalid token', { status: 401 });
      user = await res.json();
    } catch {
      return new Response('Unauthorized: auth service unreachable', { status: 401 });
    }

    // --- Verify campaign membership (never trust the client) ---------------
    const campaignId = url.pathname.split('/').pop();
    let membership: { role: string } | null = null;
    try {
      const res = await fetch(
        `${this.env.SUPABASE_URL}/rest/v1/campaign_members?campaign_id=eq.${encodeURIComponent(campaignId ?? '')}&user_id=eq.${user.id}&select=role&limit=1`,
        {
          headers: {
            apikey: this.env.SUPABASE_SERVICE_ROLE_KEY,
            Authorization: `Bearer ${this.env.SUPABASE_SERVICE_ROLE_KEY}`,
          },
        },
      );
      const rows = (await res.json()) as { role: string }[];
      membership = rows[0] ?? null;
    } catch {
      return new Response('Forbidden: membership check failed', { status: 403 });
    }
    if (!membership) return new Response('Forbidden: not a member of this campaign', { status: 403 });

    const pair = new WebSocketPair();
    const [clientWs, server] = Object.values(pair) as [WebSocket, WebSocket];
    this.state.acceptWebSocket(server);

    const client: Client = {
      ws: server,
      userId: user.id,
      name: user.user_metadata?.display_name || user.email?.split('@')[0] || 'Adventurer',
      isGM: membership.role === 'gm',
      joinedAt: Date.now(),
      msgCount: 0,
      msgWindowStart: Date.now(),
    };
    this.clients.set(server, client);
    server.serializeAttachment({ userId: user.id });

    this.broadcast({ type: 'presence', payload: { event: 'join', userId: user.id, name: client.name } }, server);
    // Send history + current state to the new joiner (reconnection support).
    await this.sendWelcome(server);

    return new Response(null, { status: 101, webSocket: clientWs });
  }

  // Hibernation API handlers ----------------------------------------------
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const client = this.clients.get(ws);
    if (!client) return;

    // Per-client rate limiting.
    const now = Date.now();
    if (now - client.msgWindowStart > RATE_LIMIT.windowMs) {
      client.msgWindowStart = now;
      client.msgCount = 0;
    }
    client.msgCount += 1;
    if (client.msgCount > RATE_LIMIT.maxMsgs) {
      ws.close(4429, 'Rate limit exceeded');
      return;
    }

    let msg: { type?: string; payload?: unknown };
    try {
      msg = JSON.parse(typeof message === 'string' ? message : new TextDecoder().decode(message));
    } catch {
      ws.send(JSON.stringify({ type: 'error', payload: { message: 'Invalid JSON' } }));
      return;
    }

    switch (msg.type) {
      case 'ping':
        // Liveness probe from the client heartbeat: answering keeps the
        // client's stale-connection detector happy and proves the DO is us.
        ws.send(JSON.stringify({ type: 'pong', payload: { ts: Date.now() } }));
        break;
      case 'chat.send':
        await this.handleChat(client, msg.payload as { text?: string; to?: string | null });
        break;
      case 'dice.roll':
        await this.handleRoll(client, msg.payload as { expression?: string });
        break;
      case 'token.move':
        await this.handleStateUpdate(client, 'token', msg.payload);
        break;
      case 'fog.reveal':
        if (!client.isGM) { this.sendTo(ws, { type: 'error', payload: { message: 'GM only' } }); return; }
        await this.handleStateUpdate(client, 'fog', msg.payload);
        break;
      case 'combat.update':
        if (!client.isGM) { this.sendTo(ws, { type: 'error', payload: { message: 'GM only' } }); return; }
        await this.handleStateUpdate(client, 'combat', msg.payload);
        break;
      case 'voice.signal':
        // Relay WebRTC SDP/ICE to a specific peer (or everyone for offers).
        this.relayVoice(client, msg.payload as { to?: string; data: unknown });
        break;
      case 'voice.state':
        this.broadcast({ type: 'voice.state', payload: { userId: client.userId, ...(msg.payload as Record<string, unknown>) } }, ws);
        break;
      default:
        this.sendTo(ws, { type: 'error', payload: { message: `Unknown message type: ${msg.type}` } });
    }
  }

  async webSocketClose(ws: WebSocket) {
    const client = this.clients.get(ws);
    this.clients.delete(ws);
    if (client) {
      this.broadcast({ type: 'presence', payload: { event: 'leave', userId: client.userId, name: client.name } });
    }
  }

  async webSocketError(ws: WebSocket) {
    this.webSocketClose(ws);
  }

  // Message handlers --------------------------------------------------------
  private async handleChat(client: Client, payload: { text?: string; to?: string | null }) {
    const text = String(payload?.text ?? '').slice(0, 2000).trim();
    if (!text) return;
    const stored: StoredMessage = {
      id: crypto.randomUUID(),
      type: payload.to ? 'chat.private' : 'chat.public',
      from: client.userId,
      fromName: client.name,
      payload: { text, to: payload.to ?? null },
      ts: Date.now(),
    };
    this.state.storage.sql.exec(
      'INSERT INTO messages (id, type, from_id, from_name, payload, ts) VALUES (?, ?, ?, ?, ?, ?)',
      stored.id, stored.type, stored.from, stored.fromName, JSON.stringify(stored.payload), stored.ts,
    );
    if (stored.type === 'chat.private' && payload.to) {
      const target = [...this.clients.values()].find((c) => c.userId === payload.to);
      if (target) this.sendTo(target.ws, { type: stored.type, payload: { ...stored.payload, from: client.userId, fromName: client.name, id: stored.id, ts: stored.ts } });
      this.sendTo(client.ws, { type: stored.type, payload: { ...stored.payload, from: client.userId, fromName: client.name, id: stored.id, ts: stored.ts } });
    } else {
      this.broadcast({ type: stored.type, payload: { ...stored.payload, from: client.userId, fromName: client.name, id: stored.id, ts: stored.ts } });
    }
  }

  private async handleRoll(client: Client, payload: { expression?: string; ability?: string; abilityMod?: number }) {
    let result: DiceRollResult;
    try {
      if (payload?.ability === 'normal' || payload?.ability === 'advantage' || payload?.ability === 'disadvantage') {
        // Ability check via quick-action buttons: server computes the roll.
        const mod = Math.max(-20, Math.min(20, Math.trunc(Number(payload.abilityMod) || 0)));
        result = rollAbility(mod, payload.ability, client.userId, client.name);
        const label = payload.ability === 'advantage' ? 'Advantage d20' : payload.ability === 'disadvantage' ? 'Disadvantage d20' : 'd20';
        result.expression = `${label}${mod > 0 ? `+${mod}` : mod < 0 ? `${mod}` : ''}`;
      } else {
        result = rollDice(String(payload?.expression ?? '1d20'), client.userId, client.name);
      }
    } catch (e) {
      this.sendTo(client.ws, { type: 'error', payload: { message: e instanceof Error ? e.message : 'Roll failed' } });
      return;
    }
    const stored: StoredMessage = {
      id: crypto.randomUUID(), type: 'dice.roll', from: client.userId, fromName: client.name,
      payload: { ...result }, ts: result.timestamp,
    };
    this.state.storage.sql.exec(
      'INSERT INTO messages (id, type, from_id, from_name, payload, ts) VALUES (?, ?, ?, ?, ?, ?)',
      stored.id, stored.type, stored.from, stored.fromName, JSON.stringify(stored.payload), stored.ts,
    );
    this.broadcast({ type: 'dice.roll', payload: { id: stored.id, ts: stored.ts, result } });
  }

  private async handleStateUpdate(client: Client, key: string, payload: unknown) {
    // Persist authoritative state slice + broadcast to everyone.
    this.state.storage.sql.exec(
      'INSERT INTO game_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
      key, JSON.stringify(payload), Date.now(),
    );
    this.broadcast({ type: `state.${key}`, payload: { by: client.userId, data: payload } });
  }

  private relayVoice(from: Client, payload: { to?: string; data: unknown }) {
    if (!payload?.to) {
      // Broadcast offer/answer to all others (mesh signaling).
      for (const [ws, c] of this.clients) {
        if (c.userId !== from.userId) this.sendTo(ws, { type: 'voice.signal', payload: { from: from.userId, fromName: from.name, data: payload.data } });
      }
      return;
    }
    const target = [...this.clients.values()].find((c) => c.userId === payload.to);
    if (target) this.sendTo(target.ws, { type: 'voice.signal', payload: { from: from.userId, fromName: from.name, data: payload.data } });
  }

  private async sendWelcome(ws: WebSocket) {
    const recent = this.state.storage.sql.exec<MessageRow>(
      'SELECT id, type, from_id, from_name, payload, ts FROM messages ORDER BY ts DESC LIMIT ?', HISTORY_LIMIT,
    ).toArray().reverse();
    const states = this.state.storage.sql.exec<{ key: string; value: string }>('SELECT key, value FROM game_state').toArray();
    const presence = [...this.clients.values()].map((c) => ({ userId: c.userId, name: c.name, isGM: c.isGM }));
    this.sendTo(ws, {
      type: 'welcome',
      payload: {
        history: recent.map((m) => ({ id: m.id, type: m.type, from: m.from_id, fromName: m.from_name, payload: JSON.parse(m.payload), ts: m.ts })),
        state: Object.fromEntries(states.map((s) => [s.key, JSON.parse(s.value)])),
        presence,
        you: { userId: [...this.clients.values()].find((c) => c.ws === ws)?.userId },
      },
    });
  }

  private sendTo(ws: WebSocket, msg: unknown) {
    try { ws.send(JSON.stringify(msg)); } catch { /* peer gone */ }
  }

  private broadcast(msg: unknown, except?: WebSocket) {
    const data = JSON.stringify(msg);
    for (const [ws] of this.clients) {
      if (ws === except) continue;
      try { ws.send(data); } catch { /* peer gone */ }
    }
  }
}
