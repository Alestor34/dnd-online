/**
 * CampaignRoom - one Durable Object per campaign.
 * Responsibilities:
 *  - Real-time WebSocket hub (chat, dice results, token moves, fog of war,
 *    combat updates, WebRTC voice signaling relay).
 *  - Physical browser dice with server-validated result storage and broadcast.
 *  - Presence (online/offline, mic state, push-to-talk).
 *  - Ephemeral game-state cache + recent chat history in SQLite storage
 *    (Durable Objects SQLite backend - available on the Workers Free plan).
 *  - Membership enforcement: every connection is verified against Supabase
 *    Auth (JWT) AND the campaign_members table before joining.
 */
import { rollDice, DiceRollResult } from './dice';
import { abilityModifier, applyHealing, addCondition, canTakeActions, CANTRIPS, COMBAT_SPELLS, conditionAttackMode, concentrationSaveDc, consumeSpellSlot, exhaustionPenalty, findGridPath, gridDistanceFeet, movementSpeed, opportunityAttackProvoked, proficiencyBonus, resolveDamage, type ConditionState, type DamageType } from './combat-rules';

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
  campaignId: string;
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
  private combatQueue: Promise<unknown> = Promise.resolve();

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
    let membership: { role: string; character_id: string | null } | null = null;
    try {
      const res = await fetch(
        `${this.env.SUPABASE_URL}/rest/v1/campaign_members?campaign_id=eq.${encodeURIComponent(campaignId ?? '')}&user_id=eq.${user.id}&select=role,character_id&limit=1`,
        {
          headers: {
            apikey: this.env.SUPABASE_SERVICE_ROLE_KEY,
            Authorization: `Bearer ${this.env.SUPABASE_SERVICE_ROLE_KEY}`,
          },
        },
      );
      const rows = (await res.json()) as { role: string; character_id: string | null }[];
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
      campaignId: campaignId ?? '',
    };
    this.clients.set(server, client);
    server.serializeAttachment({ userId: user.id, name: client.name, isGM: client.isGM, campaignId: client.campaignId, joinedAt: client.joinedAt, msgCount: 0, msgWindowStart: Date.now() });

    this.broadcast({ type: 'presence', payload: { event: 'join', userId: user.id, name: client.name } }, server);
    // Send history + current state to the new joiner (reconnection support).
    await this.sendWelcome(server);

    return new Response(null, { status: 101, webSocket: clientWs });
  }

  // Hibernation API handlers ----------------------------------------------
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const client = this.getClient(ws);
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

    if (msg.type !== 'ping') {
      try {
        const role = await this.currentRole(client);
        if (!role) { ws.close(4403, 'Campaign membership revoked'); return; }
        client.isGM = role === 'gm';
        ws.serializeAttachment({ userId: client.userId, name: client.name, isGM: client.isGM, campaignId: client.campaignId, joinedAt: client.joinedAt, msgCount: client.msgCount, msgWindowStart: client.msgWindowStart });
      } catch {
        this.sendTo(ws, { type: 'error', payload: { message: 'Could not verify campaign permissions' } });
        return;
      }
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
        await this.handleRoll(client, msg.payload as { expression?: string; ability?: string; abilityMod?: number });
        break;
      case 'dice.result':
        await this.handlePhysicalRoll(client, msg.payload as { expression?: string; label?: string; rolls?: Array<{ die: number; sides: number; value: number; kept?: boolean }>; modifier?: number });
        break;
      case 'token.move':
        await this.withCombatLock(() => this.handleTokenMove(client, msg.payload as { tokenId?: string; id?: string; x?: number; y?: number }));
        break;
      case 'game.check':
        await this.handleCharacterCheck(client, msg.payload as { characterId?: string; skill?: string; ability?: string; mode?: 'normal' | 'advantage' | 'disadvantage'; kind?: 'skill' | 'ability' | 'save' });
        break;
      case 'combat.start':
        await this.withCombatLock(() => this.handleCombatStart(client));
        break;
      case 'combat.next':
        await this.withCombatLock(() => this.handleCombatNext(client));
        break;
      case 'combat.attack':
        await this.withCombatLock(() => this.handleCombatAttack(client, msg.payload as { targetId?: string; weapon?: string }));
        break;
      case 'combat.cast':
        await this.withCombatLock(() => this.handleCombatCast(client, msg.payload as { targetId?: string; spell?: string }));
        break;
      case 'combat.action':
        await this.withCombatLock(() => this.handleCombatTacticalAction(client, msg.payload as { action?: string }));
        break;
      case 'combat.condition':
        await this.withCombatLock(() => this.handleCombatCondition(client, msg.payload as { targetId?: string; condition?: string; remove?: boolean; rounds?: number; level?: number }));
        break;
      case 'combat.terrain':
        await this.withCombatLock(() => this.handleCombatTerrain(client, msg.payload as { x?: number; y?: number; blocked?: boolean }));
        break;
      case 'combat.long-rest':
        await this.withCombatLock(() => this.handleCombatLongRest(client));
        break;
      case 'fog.reveal': {
        if (!await this.hasCurrentGMRole(client)) { this.sendTo(ws, { type: 'error', payload: { message: 'GM permission required' } }); return; }
        await this.handleStateUpdate(client, 'fog', msg.payload);
        break;
      }
      case 'combat.update':
        this.sendTo(ws, { type: 'error', payload: { message: 'Combat state is server-authoritative; use combat commands instead' } });
        break;
      case 'voice.signal':
        // Relay WebRTC SDP/ICE to a specific peer (or everyone for offers).
        this.relayVoice(client, msg.payload as { to?: string; data: unknown });
        break;
      case 'voice.state': {
        const state = msg.payload as { muted?: boolean; talking?: boolean; ptt?: boolean };
        this.broadcast({ type: 'voice.state', payload: { userId: client.userId, muted: !!state?.muted, talking: !!state?.talking, ptt: !!state?.ptt } }, ws);
        break;
      }
      default:
        this.sendTo(ws, { type: 'error', payload: { message: `Unknown message type: ${msg.type}` } });
    }
  }

  async webSocketClose(ws: WebSocket) {
    const client = this.getClient(ws);
    this.clients.delete(ws);
    if (client) {
      this.broadcast({ type: 'presence', payload: { event: 'leave', userId: client.userId, name: client.name } });
    }
  }

  async webSocketError(ws: WebSocket) {
    this.webSocketClose(ws);
  }

  // Rebuild client metadata after Durable Object hibernation.
  private getClient(ws: WebSocket): Client | undefined {
    const cached = this.clients.get(ws);
    if (cached) return cached;
    try {
      const a = ws.deserializeAttachment() as Partial<Client> | null;
      if (!a?.userId || !a.name || typeof a.isGM !== 'boolean' || !a.campaignId) return undefined;
      const client: Client = {
        ws, userId: a.userId, name: a.name, isGM: a.isGM, campaignId: a.campaignId,
        joinedAt: Number(a.joinedAt) || Date.now(), msgCount: Number(a.msgCount) || 0,
        msgWindowStart: Number(a.msgWindowStart) || Date.now(),
      };
      this.clients.set(ws, client);
      return client;
    } catch { return undefined; }
  }

  private allClients(): Client[] {
    for (const ws of this.state.getWebSockets()) this.getClient(ws);
    return [...this.clients.values()];
  }

  private async currentRole(client: Client): Promise<string | null> {
    const rows = await this.supabaseRows<{ role: string }>('campaign_members', `campaign_id=eq.${encodeURIComponent(client.campaignId)}&user_id=eq.${encodeURIComponent(client.userId)}&select=role&limit=1`);
    return rows[0]?.role ?? null;
  }

  private async hasCurrentGMRole(client: Client): Promise<boolean> {
    return (await this.currentRole(client)) === 'gm';
  }

  private async supabaseRows<T>(table: string, query: string): Promise<T[]> {
    const res = await fetch(`${this.env.SUPABASE_URL}/rest/v1/${table}?${query}`, {
      headers: { apikey: this.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${this.env.SUPABASE_SERVICE_ROLE_KEY}` },
    });
    if (!res.ok) throw new Error('Could not verify campaign data');
    return await res.json() as T[];
  }

  /** Serialize state-changing encounter commands to prevent double actions and turn races. */
  private withCombatLock<T>(task: () => Promise<T>): Promise<T> {
    const next = this.combatQueue.then(task, task);
    this.combatQueue = next.then(() => undefined, () => undefined);
    return next;
  }

  private async readCombatState(): Promise<Record<string, any> | null> {
    const rows = this.state.storage.sql.exec<{ value: string }>('SELECT value FROM game_state WHERE key = ?', 'combat').toArray();
    return rows[0] ? JSON.parse(rows[0].value) as Record<string, any> : null;
  }

  private async writeCombatState(data: Record<string, any>, by: string) {
    this.state.storage.sql.exec('INSERT INTO game_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at', 'combat', JSON.stringify(data), Date.now());
    this.broadcast({ type: 'state.combat', payload: { by, data } });
  }

  private async handleCombatStart(client: Client) {
    if (!await this.hasCurrentGMRole(client)) { this.sendTo(client.ws, { type: 'error', payload: { message: 'Only the GM can start combat' } }); return; }
    try {
      const maps = await this.supabaseRows<{ id: string }>('maps', `campaign_id=eq.${encodeURIComponent(client.campaignId)}&is_active=eq.true&select=id&limit=1`);
      if (!maps[0]) throw new Error('Activate an encounter map first');
      const tokens = await this.supabaseRows<{ id: string; name: string; character_id: string | null; data: Record<string, unknown> }>('tokens', `campaign_id=eq.${encodeURIComponent(client.campaignId)}&map_id=eq.${encodeURIComponent(maps[0].id)}&select=id,name,character_id,data`);
      if (!tokens.length) throw new Error('Add at least one miniature before starting combat');
      const combatants = [];
      for (const token of tokens) {
        let dexMod = Number(token.data?.dexMod ?? 0);
        if (token.character_id) {
          const chars = await this.supabaseRows<{ stats: Record<string, number> }>('characters', `id=eq.${encodeURIComponent(token.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=stats&limit=1`);
          const dex = Number(chars[0]?.stats?.dex);
          if (Number.isFinite(dex)) dexMod = Math.floor((dex - 10) / 2);
        }
        const init = rollDice(`1d20${dexMod >= 0 ? '+' : ''}${dexMod}`, client.userId, client.name).total;
        combatants.push({ id: token.id, name: token.name, init, dexMod, movementUsed: 0, actionUsed: false, bonusActionUsed: false, reactionUsed: false });
      }
      combatants.sort((a, b) => b.init - a.init || b.dexMod - a.dexMod || a.name.localeCompare(b.name));
      await this.writeCombatState({ edition: '2024', mapId: maps[0].id, terrain: { blocked: [] }, active: true, round: 1, turn: 0, combatants, log: [{ id: crypto.randomUUID(), text: 'Combat started. Initiative rolled.', ts: Date.now() }] }, client.userId);
    } catch (e) { this.sendTo(client.ws, { type: 'error', payload: { message: e instanceof Error ? e.message : 'Could not start combat' } }); }
  }

  private async getActingCombatant(client: Client) {
    const combat = await this.readCombatState();
    if (!combat?.active || !Array.isArray(combat.combatants) || !combat.combatants.length) throw new Error('No active encounter');
    const actor = combat.combatants[combat.turn ?? 0];
    if (!actor) throw new Error('Invalid initiative turn');
    const tokens = await this.supabaseRows<{ id: string; map_id: string; character_id: string | null; kind: string; name: string; x: number; y: number; data: Record<string, unknown> }>('tokens', `id=eq.${encodeURIComponent(actor.id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=id,map_id,character_id,kind,name,x,y,data&limit=1`);
    const token = tokens[0];
    if (!token) throw new Error('Active combatant no longer exists');
    if (!await this.hasCurrentGMRole(client)) {
      if (token.kind !== 'pc' || !token.character_id) throw new Error('Only the GM can control NPCs and monsters');
      const owners = await this.supabaseRows<{ owner_id: string }>('characters', `id=eq.${encodeURIComponent(token.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=owner_id&limit=1`);
      if (owners[0]?.owner_id !== client.userId) throw new Error('It is not your character turn');
    }
    let conditions: ConditionState[] = Array.isArray(token.data?.conditions) ? token.data.conditions as ConditionState[] : [];
    if (token.character_id && token.kind === 'pc') {
      const rows = await this.supabaseRows<{ conditions: ConditionState[] }>('characters', `id=eq.${encodeURIComponent(token.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=conditions&limit=1`);
      conditions = rows[0]?.conditions ?? [];
    }
    if (!canTakeActions(conditions)) throw new Error('This creature cannot take actions while incapacitated');
    return { combat, actor, token, conditions };
  }

  private async persistTargetHp(campaignId: string, target: { id: string; kind: string; character_id: string | null; data: Record<string, unknown> }, hp: { current: number; max: number; temp: number }) {
    if (target.kind === 'pc' && target.character_id) {
      const rows = await this.supabaseRows<{ hit_points: { current: number; max: number; temp: number } }>('characters', `id=eq.${encodeURIComponent(target.character_id)}&campaign_id=eq.${encodeURIComponent(campaignId)}&select=hit_points&limit=1`);
      if (!rows[0]) throw new Error('Target character not found');
      const updated = hp;
      const res = await fetch(`${this.env.SUPABASE_URL}/rest/v1/characters?id=eq.${encodeURIComponent(target.character_id)}&campaign_id=eq.${encodeURIComponent(campaignId)}`, {
        method: 'PATCH', headers: { apikey: this.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${this.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify({ hit_points: updated }),
      });
      if (!res.ok) throw new Error('Could not update character HP');
      return;
    }
    const nextData = { ...target.data, hp: hp.current, maxHp: hp.max, tempHp: hp.temp };
    const res = await fetch(`${this.env.SUPABASE_URL}/rest/v1/tokens?id=eq.${encodeURIComponent(target.id)}&campaign_id=eq.${encodeURIComponent(campaignId)}`, {
      method: 'PATCH', headers: { apikey: this.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${this.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ data: nextData }),
    });
    if (!res.ok) throw new Error('Could not update creature HP');
  }

  private async checkConcentrationAfterDamage(client: Client, target: { character_id: string | null }, damage: number) {
    if (!target.character_id || damage <= 0) return;
    const rows = await this.supabaseRows<{ concentration: { spell?: string; targetId?: string } | null; stats: Record<string, number> }>('characters',
      `id=eq.${encodeURIComponent(target.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=concentration,stats&limit=1`);
    const character = rows[0];
    if (!character?.concentration) return;
    const dc = concentrationSaveDc(damage);
    const conMod = abilityModifier(Number(character.stats.con));
    const targetConditions = (await this.supabaseRows<{ conditions: ConditionState[] }>('characters', `id=eq.${encodeURIComponent(target.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=conditions&limit=1`))[0]?.conditions ?? [];
    const roll = rollDice(`1d20${conMod >= 0 ? '+' : ''}${conMod - exhaustionPenalty(targetConditions)}`, client.userId, client.name);
    const kept = roll.rolls[0]?.value ?? 0;
    const success = roll.total >= dc;
    if (!success) {
      const res = await fetch(`${this.env.SUPABASE_URL}/rest/v1/characters?id=eq.${encodeURIComponent(target.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}`, {
        method: 'PATCH', headers: { apikey: this.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${this.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify({ concentration: null }),
      });
      if (!res.ok) throw new Error('Could not clear broken concentration');
      if (character.concentration.targetId) {
        const sourceTokens = await this.supabaseRows<{ id: string }>('tokens', `character_id=eq.${encodeURIComponent(target.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=id&limit=1`);
        const sourceId = sourceTokens[0]?.id;
        const affected = await this.supabaseRows<{ id: string; character_id: string | null; kind: string; data: Record<string, unknown> }>('tokens',
          `id=eq.${encodeURIComponent(character.concentration.targetId)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=id,character_id,kind,data&limit=1`);
        const affectedToken = affected[0];
        if (affectedToken && sourceId) {
          if (affectedToken.character_id && affectedToken.kind === 'pc') {
            const c = (await this.supabaseRows<{ conditions: ConditionState[] }>('characters', `id=eq.${encodeURIComponent(affectedToken.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=conditions&limit=1`))[0];
            const conditions = (c?.conditions ?? []).filter((condition) => condition.sourceId !== sourceId);
            await fetch(`${this.env.SUPABASE_URL}/rest/v1/characters?id=eq.${encodeURIComponent(affectedToken.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}`, {
              method: 'PATCH', headers: { apikey: this.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${this.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
              body: JSON.stringify({ conditions }),
            });
          } else {
            const data = { ...affectedToken.data, conditions: ((affectedToken.data.conditions ?? []) as ConditionState[]).filter((condition) => condition.sourceId !== sourceId) };
            await fetch(`${this.env.SUPABASE_URL}/rest/v1/tokens?id=eq.${encodeURIComponent(affectedToken.id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}`, {
              method: 'PATCH', headers: { apikey: this.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${this.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
              body: JSON.stringify({ data }),
            });
          }
        }
      }
    }
    const combat = await this.readCombatState();
    if (combat) await this.writeCombatState({ ...combat, log: [...(combat.log ?? []), { id: crypto.randomUUID(), text: `Concentration check DC ${dc}: ${success ? 'success' : 'failed'} (${roll.total}).${success ? '' : ' Concentration ends.'}`, ts: Date.now() }].slice(-100) }, client.userId);
  }

  private async handleCombatAttack(client: Client, payload: { targetId?: string; weapon?: string }) {
    try {
      const { combat, actor, token, conditions } = await this.getActingCombatant(client);
      if (actor.actionUsed) throw new Error('Your Action has already been used this turn');
      const targetId = String(payload?.targetId ?? '');
      if (!/^[0-9a-f-]{36}$/i.test(targetId) || targetId === token.id) throw new Error('Choose a valid target');
      const targets = await this.supabaseRows<{ id: string; map_id: string; character_id: string | null; kind: string; name: string; x: number; y: number; data: Record<string, unknown> }>('tokens', `id=eq.${encodeURIComponent(targetId)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=id,map_id,character_id,kind,name,x,y,data&limit=1`);
      const target = targets[0];
      if (!target || target.map_id !== token.map_id) throw new Error('Target is not on this encounter map');
      const distance = gridDistanceFeet(Number(token.x), Number(token.y), Number(target.x), Number(target.y), 5);
      if (distance > 5) throw new Error('Target is outside melee reach (5 ft)');
      let str = 10, dex = 10, level = 1, ac = Number(target.data?.ac ?? 10);
      if (token.character_id) {
        const chars = await this.supabaseRows<{ stats: Record<string, number>; level: number; owner_id: string }>('characters', `id=eq.${encodeURIComponent(token.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=stats,level,owner_id&limit=1`);
        if (!chars[0]) throw new Error('Attacking character not found');
        str = Number(chars[0].stats.str); dex = Number(chars[0].stats.dex); level = Number(chars[0].level);
      } else {
        str = Number(token.data?.str ?? 12); dex = Number(token.data?.dex ?? 10);
      }
      if (target.character_id) {
        const chars = await this.supabaseRows<{ armor_class: number; concentration: { acBonus?: number; targetId?: string } | null }>('characters', `id=eq.${encodeURIComponent(target.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=armor_class,concentration&limit=1`);
        if (chars[0]) ac = Number(chars[0].armor_class) + (chars[0].concentration?.targetId === target.id ? Number(chars[0].concentration.acBonus ?? 0) : 0);
      }
      const weapon = String(payload?.weapon ?? 'longsword').toLowerCase();
      const weapons: Record<string, { damage: string; finesse: boolean; damageType: DamageType }> = {
        longsword: { damage: '1d8', finesse: false, damageType: 'slashing' }, battleaxe: { damage: '1d8', finesse: false, damageType: 'slashing' },
        dagger: { damage: '1d4', finesse: true, damageType: 'piercing' }, shortsword: { damage: '1d6', finesse: true, damageType: 'piercing' },
      };
      const chosen = weapons[weapon];
      if (!chosen) throw new Error('Choose a supported weapon');
      const ability = chosen.finesse ? Math.max(abilityModifier(str), abilityModifier(dex)) : abilityModifier(str);
      const bonus = ability + (token.character_id ? proficiencyBonus(level) : Number(token.data?.proficiency ?? 2)) - exhaustionPenalty(conditions);
      let hp = { current: Number(target.data?.hp ?? 1), max: Number(target.data?.maxHp ?? target.data?.hp ?? 1), temp: Number(target.data?.tempHp ?? 0) };
      let targetConditions: ConditionState[] = Array.isArray(target.data?.conditions) ? target.data.conditions as ConditionState[] : [];
      let defenses = {
        resistances: (target.data?.resistances ?? []) as DamageType[],
        vulnerabilities: (target.data?.vulnerabilities ?? []) as DamageType[],
        immunities: (target.data?.immunities ?? []) as DamageType[],
      };
      if (target.character_id) {
        const chars = await this.supabaseRows<{ hit_points: { current: number; max: number; temp: number }; conditions: ConditionState[]; damage_resistances: DamageType[]; damage_vulnerabilities: DamageType[]; damage_immunities: DamageType[] }>('characters',
          `id=eq.${encodeURIComponent(target.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=hit_points,conditions,damage_resistances,damage_vulnerabilities,damage_immunities&limit=1`);
        if (chars[0]) {
          hp = chars[0].hit_points;
          targetConditions = chars[0].conditions ?? [];
          defenses = { resistances: chars[0].damage_resistances ?? [], vulnerabilities: chars[0].damage_vulnerabilities ?? [], immunities: chars[0].damage_immunities ?? [] };
        }
      }
      if (targetConditions.some((c) => c.name === 'charmed' && c.sourceId === token.id)) throw new Error('You cannot attack a creature that has charmed you');
      let mode = conditionAttackMode(conditions, targetConditions);
      const targetCombatant = combat.combatants.find((c: Record<string, any>) => c.id === target.id);
      if (targetCombatant?.dodging) mode = mode === 'advantage' ? 'normal' : 'disadvantage';
      const expression = mode === 'normal' ? `1d20${bonus >= 0 ? '+' : ''}${bonus}`
        : `2d20k${mode === 'advantage' ? 'h' : 'l'}1${bonus >= 0 ? '+' : ''}${bonus}`;
      const attack = rollDice(expression, client.userId, client.name);
      const natural = attack.rolls.find((r) => r.kept !== false)?.value ?? 0;
      const critical = natural === 20 || (distance <= 5 && targetConditions.some((c) => c.name === 'paralyzed' || c.name === 'unconscious'));
      const hit = critical || (natural !== 1 && attack.total >= ac);
      let damage = 0, finalDamage = 0;
      if (hit) {
        const dmg = rollDice(`${critical ? '2' : '1'}${chosen.damage.slice(1)}${ability >= 0 ? '+' : ''}${ability}`, client.userId, client.name);
        damage = Math.max(0, dmg.total);
        const resolved = resolveDamage(hp, damage, chosen.damageType, defenses);
        finalDamage = resolved.finalDamage;
        hp = resolved.hitPoints;
        await this.persistTargetHp(client.campaignId, target, hp);
        await this.checkConcentrationAfterDamage(client, target, finalDamage);
      }
      const nextCombatants = combat.combatants.map((c: Record<string, any>) => c.id === actor.id ? { ...c, actionUsed: true } : c);
      const event = { id: crypto.randomUUID(), kind: 'attack', actorId: token.id, targetId, weapon, hit, critical, attackTotal: attack.total, natural, advantage: mode, damage, finalDamage, damageType: chosen.damageType, targetHp: hp, ts: Date.now() };
      await this.writeCombatState({ ...combat, combatants: nextCombatants, events: [...(combat.events ?? []).slice(-49), event], log: [...(combat.log ?? []), { id: event.id, text: `${token.name} ${hit ? 'hits' : 'misses'} ${target.name}${hit ? ` for ${damage} damage` : ''}.`, ts: event.ts }].slice(-100) }, client.userId);
    } catch (e) { this.sendTo(client.ws, { type: 'error', payload: { message: e instanceof Error ? e.message : 'Attack failed' } }); }
  }

  private async handleCombatCast(client: Client, payload: { targetId?: string; spell?: string }) {
    try {
      const { combat, actor, token, conditions } = await this.getActingCombatant(client);
      if (!token.character_id) throw new Error('Spell casting is currently available to player characters');
      const spellName = String(payload?.spell ?? '').trim().toLowerCase();
      const cantrip = CANTRIPS[spellName];
      const spell = COMBAT_SPELLS[spellName];
      if (!cantrip && !spell) throw new Error('Choose a supported spell from your character sheet');
      if (spell?.name === 'Shield of Faith' ? actor.bonusActionUsed : actor.actionUsed) throw new Error(spell?.name === 'Shield of Faith' ? 'Your Bonus Action has already been used this turn' : 'Your Action has already been used this turn');
      const chars = await this.supabaseRows<{
        owner_id: string; level: number; stats: Record<string, number>; spells: unknown[]; cls: string;
        spell_slots: Array<{ level: number; max: number; used: number }>; concentration: { spell?: string; acBonus?: number; targetId?: string } | null;
        saving_throws?: string[];
      }>('characters', `id=eq.${encodeURIComponent(token.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=owner_id,level,stats,spells,cls,spell_slots,concentration,saving_throws&limit=1`);
      const character = chars[0];
      if (!character || (!await this.hasCurrentGMRole(client) && character.owner_id !== client.userId)) throw new Error('You cannot cast for this character');
      const known = (character.spells ?? []).some((entry) => (typeof entry === 'string' ? entry : String((entry as { name?: string })?.name ?? '')).trim().toLowerCase() === spellName);
      if (!known) throw new Error('This spell is not in your character spell list');
      const targetId = String(payload?.targetId || token.id);
      const targets = await this.supabaseRows<{ id: string; map_id: string; name: string; x: number; y: number; kind: string; character_id: string | null; data: Record<string, unknown> }>('tokens',
        `id=eq.${encodeURIComponent(targetId)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=id,map_id,name,x,y,kind,character_id,data&limit=1`);
      const target = targets[0];
      if (!target || target.map_id !== token.map_id) throw new Error('Choose a valid target on this map');
      const range = cantrip?.rangeFeet ?? spell!.rangeFeet;
      const distance = gridDistanceFeet(Number(token.x), Number(token.y), Number(target.x), Number(target.y), 5);
      if (distance > range) throw new Error('Target is outside spell range');
      if (spell?.name === 'Hold Person') {
        const creatureName = String(target.data?.creature ?? '').toLowerCase();
        const inferredType = ['goblin', 'orc'].includes(creatureName) ? 'humanoid' : creatureName === 'skeleton' ? 'undead' : creatureName === 'wolf' ? 'beast' : creatureName === 'ogre' ? 'giant' : '';
        const creatureType = String(target.data?.creatureType ?? (target.kind === 'pc' || target.kind === 'npc' ? 'humanoid' : inferredType)).toLowerCase();
        if (creatureType !== 'humanoid') throw new Error('Hold Person can only target a humanoid creature');
      }
      const className = String(character.cls ?? '').toLowerCase();
      const spellAbility: 'int' | 'wis' | 'cha' = ['wizard', 'artificer'].includes(className) ? 'int'
        : ['cleric', 'druid', 'ranger'].includes(className) ? 'wis'
        : ['bard', 'paladin', 'sorcerer', 'warlock'].includes(className) ? 'cha' : (cantrip?.attackAbility ?? 'int');
      const abilityMod = abilityModifier(Number(character.stats[spellAbility]));
      const prof = proficiencyBonus(character.level);
      const slotLevel = spell?.level ?? 0;
      const slots = character.spell_slots ?? [];
      const nextSlots = slotLevel ? consumeSpellSlot(slots, slotLevel) : slots;
      let targetHp = target.character_id
        ? (await this.supabaseRows<{ hit_points: { current: number; max: number; temp: number } }>('characters',
          `id=eq.${encodeURIComponent(target.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=hit_points&limit=1`))[0]?.hit_points
        : { current: Number(target.data.hp ?? 1), max: Number(target.data.maxHp ?? target.data.hp ?? 1), temp: Number(target.data.tempHp ?? 0) };
      if (!targetHp) throw new Error('Target hit points not found');
      let hit = true, natural = 0, attackTotal = 0, damage = 0, finalDamage = 0, healed = 0, critical = false;
      let eventKind = cantrip ? 'spell' : spell!.kind;
      if (cantrip || spell?.kind === 'attack') {
        const attackBonus = abilityMod + prof - exhaustionPenalty(conditions);
        const attackExpr = `1d20${attackBonus >= 0 ? '+' : ''}${attackBonus}`;
        const attack = rollDice(attackExpr, client.userId, client.name);
        natural = attack.rolls[0]?.value ?? 0; attackTotal = attack.total;
        let ac = Number(target.data.ac ?? 10);
        let targetConditions: ConditionState[] = Array.isArray(target.data.conditions) ? target.data.conditions as ConditionState[] : [];
        let defenses = { resistances: (target.data.resistances ?? []) as DamageType[], vulnerabilities: (target.data.vulnerabilities ?? []) as DamageType[], immunities: (target.data.immunities ?? []) as DamageType[] };
        if (target.character_id) {
          const t = (await this.supabaseRows<{ armor_class: number; concentration: { acBonus?: number; targetId?: string } | null; conditions: ConditionState[]; damage_resistances: DamageType[]; damage_vulnerabilities: DamageType[]; damage_immunities: DamageType[] }>('characters',
            `id=eq.${encodeURIComponent(target.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=armor_class,concentration,conditions,damage_resistances,damage_vulnerabilities,damage_immunities&limit=1`))[0];
          if (t) { ac = t.armor_class + (t.concentration?.targetId === target.id ? Number(t.concentration.acBonus ?? 0) : 0); targetConditions = t.conditions ?? []; defenses = { resistances: t.damage_resistances ?? [], vulnerabilities: t.damage_vulnerabilities ?? [], immunities: t.damage_immunities ?? [] }; }
        }
        let mode = conditionAttackMode(conditions, targetConditions, distance <= 5);
        const targetCombatant = combat.combatants.find((c: Record<string, any>) => c.id === target.id);
        if (targetCombatant?.dodging) mode = mode === 'advantage' ? 'normal' : 'disadvantage';
        const adjustedAttack = mode === 'normal' ? attack : rollDice(`2d20k${mode === 'advantage' ? 'h' : 'l'}1${attackBonus >= 0 ? '+' : ''}${attackBonus}`, client.userId, client.name);
        natural = adjustedAttack.rolls.find((r) => r.kept !== false)?.value ?? natural;
        attackTotal = adjustedAttack.total;
        critical = natural === 20 || (distance <= 5 && targetConditions.some((c) => c.name === 'paralyzed' || c.name === 'unconscious'));
        hit = critical || (natural !== 1 && attackTotal >= ac);
        if (hit) {
          const dice = cantrip?.damage ?? spell!.damage!;
          const scaled = cantrip ? (character.level >= 17 ? 4 : character.level >= 11 ? 3 : character.level >= 5 ? 2 : 1) : 1;
          const dmg = rollDice(`${critical ? scaled * 2 : scaled}${dice.slice(1)}`, client.userId, client.name);
          damage = dmg.total;
          const damageType = cantrip?.damageType ?? spell!.damageType ?? 'force';
          const resolved = resolveDamage(targetHp, damage, damageType, defenses);
          finalDamage = resolved.finalDamage; targetHp = resolved.hitPoints;
          await this.persistTargetHp(client.campaignId, target, targetHp);
          await this.checkConcentrationAfterDamage(client, target, finalDamage);
        }
      } else if (spell?.kind === 'save') {
        const saveAbility = spell.saveAbility ?? 'wis';
        const targetStats = target.character_id
          ? (await this.supabaseRows<{ stats: Record<string, number>; saving_throws?: string[]; level: number; conditions: ConditionState[] }>('characters',
            `id=eq.${encodeURIComponent(target.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=stats,saving_throws,level,conditions&limit=1`))[0]
          : null;
        const targetScore = Number(targetStats?.stats?.[saveAbility] ?? target.data[saveAbility] ?? 10);
        const saveBonus = abilityModifier(targetScore) + (targetStats?.saving_throws?.includes(saveAbility) ? proficiencyBonus(targetStats.level) : 0) - exhaustionPenalty(targetStats?.conditions ?? []);
        const save = rollDice(`1d20${saveBonus >= 0 ? '+' : ''}${saveBonus}`, client.userId, client.name);
        natural = save.rolls[0]?.value ?? 0; attackTotal = save.total;
        const dc = 8 + prof + abilityMod;
        hit = save.total < dc;
        if (hit) {
          const existing = target.character_id
            ? (await this.supabaseRows<{ conditions: ConditionState[] }>('characters', `id=eq.${encodeURIComponent(target.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=conditions&limit=1`))[0]?.conditions ?? []
            : (Array.isArray(target.data.conditions) ? target.data.conditions as ConditionState[] : []);
          const nextConditions = addCondition(existing, { name: 'paralyzed', sourceId: token.id, remainingRounds: 10, saveAtEnd: { ability: 'wis', dc: 8 + prof + abilityMod } });
          if (target.character_id) {
            const res = await fetch(`${this.env.SUPABASE_URL}/rest/v1/characters?id=eq.${encodeURIComponent(target.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}`, { method: 'PATCH', headers: { apikey: this.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${this.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify({ conditions: nextConditions }) });
            if (!res.ok) throw new Error('Could not apply spell condition');
          } else {
            const res = await fetch(`${this.env.SUPABASE_URL}/rest/v1/tokens?id=eq.${encodeURIComponent(target.id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}`, { method: 'PATCH', headers: { apikey: this.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${this.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify({ data: { ...target.data, conditions: nextConditions } }) });
            if (!res.ok) throw new Error('Could not apply creature condition');
          }
        }
      } else if (spell?.kind === 'auto' && spell.damage) {
        const dmg = rollDice(spell.damage, client.userId, client.name);
        damage = dmg.total;
        let defenses = { resistances: (target.data.resistances ?? []) as DamageType[], vulnerabilities: (target.data.vulnerabilities ?? []) as DamageType[], immunities: (target.data.immunities ?? []) as DamageType[] };
        if (target.character_id) {
          const t = (await this.supabaseRows<{ damage_resistances: DamageType[]; damage_vulnerabilities: DamageType[]; damage_immunities: DamageType[] }>('characters',
            `id=eq.${encodeURIComponent(target.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=damage_resistances,damage_vulnerabilities,damage_immunities&limit=1`))[0];
          if (t) defenses = { resistances: t.damage_resistances ?? [], vulnerabilities: t.damage_vulnerabilities ?? [], immunities: t.damage_immunities ?? [] };
        }
        const resolved = resolveDamage(targetHp, damage, spell.damageType ?? 'force', defenses);
        finalDamage = resolved.finalDamage; targetHp = resolved.hitPoints;
        await this.persistTargetHp(client.campaignId, target, targetHp);
        await this.checkConcentrationAfterDamage(client, target, finalDamage);
      } else if (spell?.kind === 'heal') {
        const healRoll = rollDice(`1d8${abilityMod >= 0 ? '+' : ''}${abilityMod}`, client.userId, client.name);
        healed = Math.max(0, healRoll.total);
        targetHp = applyHealing(targetHp, healed);
        await this.persistTargetHp(client.campaignId, target, targetHp);
      } else if (spell?.acBonus) {
        if (target.id !== token.id) throw new Error('Shield of Faith is currently self-targeted so its concentration and AC bonus stay synchronized');
        const concentration = { spell: spell.name, acBonus: spell.acBonus, targetId: target.id, startedAt: Date.now() };
        const res = await fetch(`${this.env.SUPABASE_URL}/rest/v1/characters?id=eq.${encodeURIComponent(token.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}`, {
          method: 'PATCH', headers: { apikey: this.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${this.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
          body: JSON.stringify({ concentration, spell_slots: nextSlots }),
        });
        if (!res.ok) throw new Error('Could not save concentration');
      }
      if (slotLevel && !spell?.acBonus) {
        const res = await fetch(`${this.env.SUPABASE_URL}/rest/v1/characters?id=eq.${encodeURIComponent(token.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}`, {
          method: 'PATCH', headers: { apikey: this.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${this.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
          body: JSON.stringify({ spell_slots: nextSlots, ...(spell?.concentration ? { concentration: { spell: spell.name, targetId: target.id, startedAt: Date.now() } } : {}) }),
        });
        if (!res.ok) throw new Error('Could not consume spell slot');
      }
      const nextCombatants = combat.combatants.map((c: Record<string, any>) => c.id === actor.id
        ? (spell?.name === 'Shield of Faith' ? { ...c, bonusActionUsed: true } : { ...c, actionUsed: true }) : c);
      const event = { id: crypto.randomUUID(), kind: cantrip ? 'spell' : eventKind, actorId: token.id, targetId: target.id, spell: cantrip?.name ?? spell!.name, hit, critical, natural, attackTotal, damage, finalDamage, healed, targetHp, ts: Date.now() };
      await this.writeCombatState({ ...combat, combatants: nextCombatants, events: [...(combat.events ?? []).slice(-49), event], log: [...(combat.log ?? []), { id: event.id, text: `${token.name} casts ${cantrip?.name ?? spell!.name}: ${spell?.kind === 'heal' ? `heals ${target.name} for ${healed} HP` : hit ? 'succeeds' : 'fails'}.`, ts: event.ts }].slice(-100) }, client.userId);
    } catch (e) { this.sendTo(client.ws, { type: 'error', payload: { message: e instanceof Error ? e.message : 'Spell failed' } }); }
  }

  private async handleCombatTacticalAction(client: Client, payload: { action?: string }) {
    try {
      const { combat, actor, token } = await this.getActingCombatant(client);
      if (actor.actionUsed) throw new Error('Your Action has already been used this turn');
      const action = String(payload?.action ?? '').toLowerCase();
      if (!['dash', 'disengage', 'dodge'].includes(action)) throw new Error('Choose Dash, Disengage or Dodge');
      const nextCombatants = combat.combatants.map((c: Record<string, any>) => c.id === actor.id
        ? { ...c, actionUsed: true, ...(action === 'disengage' ? { disengaged: true } : action === 'dash' ? { dash: true } : { dodging: true }) }
        : c);
      const event = { id: crypto.randomUUID(), kind: 'action', actorId: token.id, action, ts: Date.now() };
      await this.writeCombatState({ ...combat, combatants: nextCombatants, events: [...(combat.events ?? []).slice(-49), event], log: [...(combat.log ?? []), { id: event.id, text: `${token.name} takes the ${action} action.`, ts: event.ts }].slice(-100) }, client.userId);
    } catch (e) { this.sendTo(client.ws, { type: 'error', payload: { message: e instanceof Error ? e.message : 'Combat action failed' } }); }
  }

  private async handleCombatCondition(client: Client, payload: { targetId?: string; condition?: string; remove?: boolean; rounds?: number; level?: number }) {
    try {
      if (!await this.hasCurrentGMRole(client)) throw new Error('Only the GM can change conditions');
      const targetId = String(payload?.targetId ?? '');
      const condition = String(payload?.condition ?? '').toLowerCase() as ConditionState['name'];
      if (!/^[0-9a-f-]{36}$/i.test(targetId)) throw new Error('Choose a valid target');
      const rows = await this.supabaseRows<{ id: string; character_id: string | null; kind: string; data: Record<string, unknown>; name: string }>('tokens',
        `id=eq.${encodeURIComponent(targetId)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=id,character_id,kind,data,name&limit=1`);
      const token = rows[0];
      if (!token) throw new Error('Target token not found');
      let conditions: ConditionState[] = [];
      if (token.character_id && token.kind === 'pc') {
        const chars = await this.supabaseRows<{ conditions: ConditionState[] }>('characters',
          `id=eq.${encodeURIComponent(token.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=conditions&limit=1`);
        conditions = chars[0]?.conditions ?? [];
      } else conditions = Array.isArray(token.data?.conditions) ? token.data.conditions as ConditionState[] : [];
      if (payload?.remove) conditions = conditions.filter((c) => c.name !== condition);
      else conditions = addCondition(conditions, { name: condition, sourceId: client.userId, ...(condition === 'exhaustion' ? { level: Number(payload.level ?? 1) } : payload?.rounds ? { remainingRounds: Number(payload.rounds) } : {}) });
      const breaksConcentration = conditions.some((c) => ['incapacitated','paralyzed','petrified','stunned','unconscious'].includes(c.name));
      if (token.character_id && token.kind === 'pc') {
        const res = await fetch(`${this.env.SUPABASE_URL}/rest/v1/characters?id=eq.${encodeURIComponent(token.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}`, {
          method: 'PATCH', headers: { apikey: this.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${this.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
          body: JSON.stringify({ conditions, ...(breaksConcentration ? { concentration: null } : {}) }),
        });
        if (!res.ok) throw new Error('Could not save character conditions');
      } else {
        const data = { ...token.data, conditions, ...(breaksConcentration ? { concentration: null } : {}) };
        const res = await fetch(`${this.env.SUPABASE_URL}/rest/v1/tokens?id=eq.${encodeURIComponent(token.id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}`, {
          method: 'PATCH', headers: { apikey: this.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${this.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
          body: JSON.stringify({ data }),
        });
        if (!res.ok) throw new Error('Could not save creature conditions');
      }
      const combat = await this.readCombatState();
      if (combat) await this.writeCombatState({ ...combat, log: [...(combat.log ?? []), { id: crypto.randomUUID(), text: `${token.name}: ${payload?.remove ? 'removed' : 'applied'} ${condition}.`, ts: Date.now() }].slice(-100) }, client.userId);
    } catch (e) { this.sendTo(client.ws, { type: 'error', payload: { message: e instanceof Error ? e.message : 'Condition update failed' } }); }
  }

  private async handleCombatTerrain(client: Client, payload: { x?: number; y?: number; blocked?: boolean }) {
    try {
      if (!await this.hasCurrentGMRole(client)) throw new Error('Only the GM can edit encounter terrain');
      const x = Number(payload?.x), y = Number(payload?.y);
      if (!Number.isInteger(x) || !Number.isInteger(y)) throw new Error('Invalid terrain cell');
      const maps = await this.supabaseRows<{ id: string; cells_wide: number; cells_high: number }>('maps',
        `campaign_id=eq.${encodeURIComponent(client.campaignId)}&is_active=eq.true&select=id,cells_wide,cells_high&limit=1`);
      const map = maps[0];
      if (!map || x < 0 || y < 0 || x >= map.cells_wide || y >= map.cells_high) throw new Error('Terrain cell is outside the active map');
      const combat = await this.readCombatState();
      if (!combat?.active || combat.mapId !== map.id) throw new Error('Start combat on the active map before editing tactical terrain');
      const blocked = new Set<string>((combat.mapId === map.id ? combat.terrain?.blocked ?? [] : []) as string[]);
      const key = `${x},${y}`;
      if (payload?.blocked === false || (payload?.blocked === undefined && blocked.has(key))) blocked.delete(key);
      else blocked.add(key);
      if (blocked.size > 300) throw new Error('Terrain obstacle limit reached');
      await this.writeCombatState({ ...combat, terrain: { blocked: [...blocked] } }, client.userId);
    } catch (e) { this.sendTo(client.ws, { type: 'error', payload: { message: e instanceof Error ? e.message : 'Terrain update failed' } }); }
  }

  private async handleCombatNext(client: Client) {
    try {
      const combat = await this.readCombatState();
      if (!combat?.active || !Array.isArray(combat.combatants) || !combat.combatants.length) throw new Error('No active encounter');
      const current = combat.combatants[combat.turn ?? 0];
      if (!current) throw new Error('Invalid initiative turn');
      if (!await this.hasCurrentGMRole(client)) {
        const rows = await this.supabaseRows<{ character_id: string | null }>('tokens', `id=eq.${encodeURIComponent(current.id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=character_id&limit=1`);
        if (!rows[0]?.character_id) throw new Error('Only the GM can end this creature turn');
        const owners = await this.supabaseRows<{ owner_id: string }>('characters', `id=eq.${encodeURIComponent(rows[0].character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=owner_id&limit=1`);
        if (owners[0]?.owner_id !== client.userId) throw new Error('You can only end your own character turn');
      }
      const currentToken = (await this.supabaseRows<{ id: string; character_id: string | null; kind: string; data: Record<string, unknown> }>('tokens',
        `id=eq.${encodeURIComponent(current.id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=id,character_id,kind,data&limit=1`))[0];
      if (currentToken) {
        let conditions: ConditionState[] = Array.isArray(currentToken.data?.conditions) ? currentToken.data.conditions as ConditionState[] : [];
        if (currentToken.character_id && currentToken.kind === 'pc') {
          const chars = await this.supabaseRows<{ conditions: ConditionState[] }>('characters',
            `id=eq.${encodeURIComponent(currentToken.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=conditions&limit=1`);
          conditions = chars[0]?.conditions ?? [];
        }
        const remaining: ConditionState[] = [];
        const endedConditions: ConditionState[] = [];
        for (const condition of conditions) {
          if (condition.saveAtEnd) {
            let stats: Record<string, number> = currentToken.data as Record<string, number>;
            let proficient = false, saveProficiency = 0;
            if (currentToken.character_id) {
              const c = (await this.supabaseRows<{ stats: Record<string, number>; saving_throws: string[]; level: number }>('characters',
                `id=eq.${encodeURIComponent(currentToken.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=stats,saving_throws,level&limit=1`))[0];
              if (c) { stats = c.stats; proficient = (c.saving_throws ?? []).includes(condition.saveAtEnd.ability); saveProficiency = proficient ? proficiencyBonus(c.level) : 0; }
            }
            const modifier = abilityModifier(Number(stats[condition.saveAtEnd.ability] ?? 10));
            const roll = rollDice(`1d20${modifier + saveProficiency - exhaustionPenalty(conditions) >= 0 ? '+' : ''}${modifier + saveProficiency - exhaustionPenalty(conditions)}`, client.userId, client.name);
            if (roll.total >= condition.saveAtEnd.dc) {
              combat.log = [...(combat.log ?? []), { id: crypto.randomUUID(), text: `${currentToken.id} succeeds on its ${condition.name} saving throw and the condition ends.`, ts: Date.now() }].slice(-100);
              endedConditions.push(condition);
              continue;
            }
          }
          if (condition.remainingRounds !== undefined) {
            if (condition.remainingRounds <= 1) { endedConditions.push(condition); continue; }
            remaining.push({ ...condition, remainingRounds: condition.remainingRounds - 1 });
          } else remaining.push(condition);
        }
        for (const ended of endedConditions) {
          if (!ended.sourceId) continue;
          const sourceToken = (await this.supabaseRows<{ character_id: string | null }>('tokens',
            `id=eq.${encodeURIComponent(ended.sourceId)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=character_id&limit=1`))[0];
          if (!sourceToken?.character_id) continue;
          const sourceCharacter = (await this.supabaseRows<{ concentration: { targetId?: string } | null }>('characters',
            `id=eq.${encodeURIComponent(sourceToken.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=concentration&limit=1`))[0];
          if (sourceCharacter?.concentration?.targetId === currentToken.id) {
            await fetch(`${this.env.SUPABASE_URL}/rest/v1/characters?id=eq.${encodeURIComponent(sourceToken.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}`, {
              method: 'PATCH', headers: { apikey: this.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${this.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
              body: JSON.stringify({ concentration: null }),
            });
          }
        }
        if (currentToken.character_id && currentToken.kind === 'pc') {
          const incapacitated = remaining.some((c) => ['incapacitated','paralyzed','petrified','stunned','unconscious'].includes(c.name));
          const res = await fetch(`${this.env.SUPABASE_URL}/rest/v1/characters?id=eq.${encodeURIComponent(currentToken.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}`, {
            method: 'PATCH', headers: { apikey: this.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${this.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
            body: JSON.stringify({ conditions: remaining, ...(incapacitated ? { concentration: null } : {}) }),
          });
          if (!res.ok) throw new Error('Could not update turn conditions');
        } else {
          const data = { ...currentToken.data, conditions: remaining, ...(remaining.some((c) => ['incapacitated','paralyzed','petrified','stunned','unconscious'].includes(c.name)) ? { concentration: null } : {}) };
          const res = await fetch(`${this.env.SUPABASE_URL}/rest/v1/tokens?id=eq.${encodeURIComponent(currentToken.id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}`, {
            method: 'PATCH', headers: { apikey: this.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${this.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
            body: JSON.stringify({ data }),
          });
          if (!res.ok) throw new Error('Could not update creature turn conditions');
        }
      }
      const next = ((combat.turn ?? 0) + 1) % combat.combatants.length;
      const round = (next === 0) ? (combat.round ?? 1) + 1 : (combat.round ?? 1);
      const combatants = combat.combatants.map((c: Record<string, any>, i: number) => i === next ? { ...c, movementUsed: 0, actionUsed: false, bonusActionUsed: false, reactionUsed: false, disengaged: false, dash: false, dodging: false } : c);
      const log = [...(combat.log ?? []), { id: crypto.randomUUID(), text: `Round ${round}: ${combatants[next].name}'s turn.`, ts: Date.now() }].slice(-100);
      await this.writeCombatState({ ...combat, combatants, turn: next, round, log }, client.userId);
    } catch (e) { this.sendTo(client.ws, { type: 'error', payload: { message: e instanceof Error ? e.message : 'Could not advance turn' } }); }
  }

  private async handleCombatLongRest(client: Client) {
    try {
      if (!await this.hasCurrentGMRole(client)) throw new Error('Only the GM can grant a long rest');
      const members = await this.supabaseRows<{ id: string; hit_points: { current: number; max: number; temp: number }; spell_slots: Array<{ level: number; max: number; used: number }>; conditions: ConditionState[] }>('characters',
        `campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=id,hit_points,spell_slots,conditions`);
      for (const character of members) {
        const hp = character.hit_points ?? { current: 1, max: 1, temp: 0 };
        const res = await fetch(`${this.env.SUPABASE_URL}/rest/v1/characters?id=eq.${encodeURIComponent(character.id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}`, {
          method: 'PATCH', headers: { apikey: this.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${this.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
          body: JSON.stringify({ hit_points: { ...hp, current: hp.max }, spell_slots: (character.spell_slots ?? []).map((slot) => ({ ...slot, used: 0 })), conditions: (character.conditions ?? []).flatMap((c) => c.name === 'exhaustion' ? ((c.level ?? 1) > 1 ? [{ ...c, level: (c.level ?? 1) - 1 }] : []) : [c]), concentration: null }),
        });
        if (!res.ok) throw new Error('Could not restore a character after long rest');
      }
      const creatures = await this.supabaseRows<{ id: string; data: Record<string, unknown> }>('tokens', `campaign_id=eq.${encodeURIComponent(client.campaignId)}&kind=neq.pc&select=id,data`);
      for (const creature of creatures) {
        const conditions = Array.isArray(creature.data.conditions) ? creature.data.conditions as ConditionState[] : [];
        const nextConditions = conditions.flatMap((c) => c.name === 'exhaustion' ? ((c.level ?? 1) > 1 ? [{ ...c, level: (c.level ?? 1) - 1 }] : []) : [c]);
        await fetch(`${this.env.SUPABASE_URL}/rest/v1/tokens?id=eq.${encodeURIComponent(creature.id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}`, { method: 'PATCH', headers: { apikey: this.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${this.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify({ data: { ...creature.data, conditions: nextConditions, concentration: null } }) });
      }
      const combat = await this.readCombatState();
      if (combat) await this.writeCombatState({ ...combat, active: false, log: [...(combat.log ?? []), { id: crypto.randomUUID(), text: 'The GM granted a long rest. Hit points and spell slots are restored; concentration ends.', ts: Date.now() }].slice(-100) }, client.userId);
    } catch (e) { this.sendTo(client.ws, { type: 'error', payload: { message: e instanceof Error ? e.message : 'Long rest failed' } }); }
  }
  private async handleTokenMove(client: Client, payload: { tokenId?: string; id?: string; x?: number; y?: number }) {
    const tokenId = String(payload?.tokenId ?? payload?.id ?? '');
    const x = Number(payload?.x), y = Number(payload?.y);
    if (!/^[0-9a-f-]{36}$/i.test(tokenId) || !Number.isInteger(x) || !Number.isInteger(y)) {
      this.sendTo(client.ws, { type: 'error', payload: { message: 'Invalid token move' } }); return;
    }
    try {
      const rows = await this.supabaseRows<{ id: string; character_id: string | null; kind: string; map_id: string; x: number; y: number; name: string; data: Record<string, unknown> }>(
        'tokens', `id=eq.${encodeURIComponent(tokenId)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=id,character_id,kind,map_id,x,y,data&limit=1`,
      );
      const token = rows[0];
      if (!token) { this.sendTo(client.ws, { type: 'error', payload: { message: 'Token not found in this campaign' } }); return; }
      const isGM = await this.hasCurrentGMRole(client);
      if (!isGM) {
        if (token.kind !== 'pc' || !token.character_id) { this.sendTo(client.ws, { type: 'error', payload: { message: 'Only the GM can move NPC and monster tokens' } }); return; }
        const owners = await this.supabaseRows<{ owner_id: string }>(
          'characters', `id=eq.${encodeURIComponent(token.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=owner_id&limit=1`,
        );
        if (owners[0]?.owner_id !== client.userId) { this.sendTo(client.ws, { type: 'error', payload: { message: 'You can only move your own character token' } }); return; }
      }
      const maps = await this.supabaseRows<{ cells_wide: number; cells_high: number; is_active: boolean }>(
        'maps', `id=eq.${encodeURIComponent(token.map_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=cells_wide,cells_high,is_active&limit=1`,
      );
      const map = maps[0];
      if (!map || !map.is_active || x < 0 || y < 0 || x >= map.cells_wide || y >= map.cells_high) {
        this.sendTo(client.ws, { type: 'error', payload: { message: 'Token position is outside the active map' } }); return;
      }
      let combat = await this.readCombatState();
      if (combat?.active) {
        const actor = combat.combatants?.[combat.turn ?? 0];
        if (!actor || actor.id !== tokenId) { this.sendTo(client.ws, { type: 'error', payload: { message: 'It is not this creature’s turn' } }); return; }
        let speed = Number(token.data?.speed ?? 30);
        let conditions: ConditionState[] = Array.isArray(token.data?.conditions) ? token.data.conditions as ConditionState[] : [];
        if (token.character_id) {
          const chars = await this.supabaseRows<{ speed: number; conditions: ConditionState[] }>('characters',
            `id=eq.${encodeURIComponent(token.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=speed,conditions&limit=1`);
          if (chars[0]) { speed = Number(chars[0].speed); conditions = chars[0].conditions ?? []; }
        }
        speed = movementSpeed(speed, conditions);
        const used = Number(actor.movementUsed ?? 0);
        const allTokens = await this.supabaseRows<{ id: string; x: number; y: number; kind: string; character_id: string | null; name: string; data: Record<string, unknown> }>('tokens',
          `campaign_id=eq.${encodeURIComponent(client.campaignId)}&map_id=eq.${encodeURIComponent(token.map_id)}&select=id,x,y,kind,character_id,name,data`);
        const occupied = new Set(allTokens.filter((t) => t.id !== tokenId).map((t) => `${Number(t.x)},${Number(t.y)}`));
        const blocked = new Set<string>((combat.mapId === token.map_id ? combat.terrain?.blocked ?? [] : []) as string[]);
        const movementAllowance = speed + (actor.dash ? speed : 0);
        const path = findGridPath({ x: Number(token.x), y: Number(token.y) }, { x, y }, map.cells_wide, map.cells_high, blocked, occupied, Math.max(0, movementAllowance - used), 5);
        if (!path) { this.sendTo(client.ws, { type: 'error', payload: { message: 'No legal path within remaining movement. Obstacles and occupied squares block movement.' } }); return; }
        actor.movementUsed = used + path.costFeet;
        combat.combatants[combat.turn ?? 0] = actor;

        // Disengage suppresses opportunity attacks until the end of this turn.
        if (!actor.disengaged) {
        // Leaving an enemy's reach provokes one reaction attack per enemy.
        const moverTeam = String(token.data?.team ?? (token.kind === 'pc' ? 'party' : 'hostile'));
        for (const enemy of allTokens) {
          if (enemy.id === tokenId) continue;
          const enemyTeam = String(enemy.data?.team ?? (enemy.kind === 'pc' ? 'party' : 'hostile'));
          if (enemyTeam === moverTeam) continue;
          const enemyCombatant = combat.combatants.find((c: Record<string, any>) => c.id === enemy.id);
          if (!enemyCombatant || enemyCombatant.reactionUsed) continue;
          let enemyConditions: ConditionState[] = Array.isArray(enemy.data?.conditions) ? enemy.data.conditions as ConditionState[] : [];
          if (enemy.character_id) {
            const c = (await this.supabaseRows<{ conditions: ConditionState[] }>('characters',
              `id=eq.${encodeURIComponent(enemy.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=conditions&limit=1`))[0];
            enemyConditions = c?.conditions ?? [];
          }
          if (!canTakeActions(enemyConditions) || enemyConditions.some((c) => c.name === 'charmed' && c.sourceId === tokenId)) continue;
          if (!opportunityAttackProvoked({ x: Number(token.x), y: Number(token.y) }, { x, y }, { x: Number(enemy.x), y: Number(enemy.y) }, Number(enemy.data?.reach ?? 5), 5)) continue;
          enemyCombatant.reactionUsed = true;
          let attackBonus = abilityModifier(Number(enemy.data?.str ?? 12)) + Number(enemy.data?.proficiency ?? 2) - exhaustionPenalty(enemyConditions);
          let targetAC = Number(token.data?.ac ?? 10);
          let targetHp = { current: Number(token.data?.hp ?? 1), max: Number(token.data?.maxHp ?? token.data?.hp ?? 1), temp: Number(token.data?.tempHp ?? 0) };
          let targetDefenses = { resistances: (token.data?.resistances ?? []) as DamageType[], vulnerabilities: (token.data?.vulnerabilities ?? []) as DamageType[], immunities: (token.data?.immunities ?? []) as DamageType[] };
          if (token.character_id) {
            const c = (await this.supabaseRows<{ stats: Record<string, number>; level: number; armor_class: number; concentration: { acBonus?: number; targetId?: string } | null; hit_points: { current: number; max: number; temp: number }; damage_resistances: DamageType[]; damage_vulnerabilities: DamageType[]; damage_immunities: DamageType[] }>('characters',
              `id=eq.${encodeURIComponent(token.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=stats,level,armor_class,concentration,hit_points,damage_resistances,damage_vulnerabilities,damage_immunities&limit=1`))[0];
            if (c) { targetAC = c.armor_class + (c.concentration?.targetId === tokenId ? Number(c.concentration.acBonus ?? 0) : 0); targetHp = c.hit_points; targetDefenses = { resistances: c.damage_resistances ?? [], vulnerabilities: c.damage_vulnerabilities ?? [], immunities: c.damage_immunities ?? [] }; }
          }
          if (enemy.character_id) {
            const c = (await this.supabaseRows<{ stats: Record<string, number>; level: number }>('characters',
              `id=eq.${encodeURIComponent(enemy.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=stats,level&limit=1`))[0];
            if (c) attackBonus = abilityModifier(Number(c.stats.str)) + proficiencyBonus(c.level) - exhaustionPenalty(enemyConditions);
          }
          let moverConditions: ConditionState[] = Array.isArray(token.data?.conditions) ? token.data.conditions as ConditionState[] : [];
          if (token.character_id) {
            const c = (await this.supabaseRows<{ conditions: ConditionState[] }>('characters',
              `id=eq.${encodeURIComponent(token.character_id)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=conditions&limit=1`))[0];
            moverConditions = c?.conditions ?? [];
          }
          let mode = conditionAttackMode(enemyConditions, moverConditions);
          if (actor.dodging) mode = mode === 'advantage' ? 'normal' : 'disadvantage';
          const expression = mode === 'normal' ? `1d20${attackBonus >= 0 ? '+' : ''}${attackBonus}`
            : `2d20k${mode === 'advantage' ? 'h' : 'l'}1${attackBonus >= 0 ? '+' : ''}${attackBonus}`;
          const attack = rollDice(expression, client.userId, client.name);
          const natural = attack.rolls.find((r) => r.kept !== false)?.value ?? 0;
          let damage = 0;
          const targetDistance = gridDistanceFeet(Number(enemy.x), Number(enemy.y), x, y, 5);
          const critical = natural === 20 || (targetDistance <= 5 && moverConditions.some((c) => c.name === 'paralyzed' || c.name === 'unconscious'));
          const reactionHit = critical || (natural !== 1 && attack.total >= targetAC);
          if (reactionHit) {
            const dmg = rollDice(critical ? '2d6' : '1d6', client.userId, client.name);
            damage = dmg.total;
            const resolved = resolveDamage(targetHp, damage, 'slashing', targetDefenses);
            targetHp = resolved.hitPoints;
            await this.persistTargetHp(client.campaignId, token, targetHp);
            await this.checkConcentrationAfterDamage(client, token, resolved.finalDamage);
          }
          const reactionEvent = { id: crypto.randomUUID(), kind: 'opportunity-attack', actorId: enemy.id, targetId: tokenId, hit: reactionHit, damage, ts: Date.now() };
          combat.events = [...(combat.events ?? []).slice(-49), reactionEvent];
          combat.log = [...(combat.log ?? []), { id: reactionEvent.id, text: `${enemy.name} makes an opportunity attack against ${token.name}${damage ? ` for ${damage} damage` : ' and misses'}.`, ts: reactionEvent.ts }].slice(-100);
        }
        }
      }
      const res = await fetch(`${this.env.SUPABASE_URL}/rest/v1/tokens?id=eq.${encodeURIComponent(tokenId)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}`, {
        method: 'PATCH', headers: { apikey: this.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${this.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify({ x, y }),
      });
      if (!res.ok) throw new Error('Could not save token position');
      if (combat?.active) await this.writeCombatState(combat, client.userId);
      const data = { tokenId, x, y };
      this.state.storage.sql.exec('INSERT INTO game_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at', 'token', JSON.stringify(data), Date.now());
      this.broadcast({ type: 'state.token', payload: { by: client.userId, data } });
    } catch (e) {
      this.sendTo(client.ws, { type: 'error', payload: { message: e instanceof Error ? e.message : 'Token move failed' } });
    }
  }

  private async handleCharacterCheck(client: Client, payload: { characterId?: string; skill?: string; ability?: string; mode?: 'normal' | 'advantage' | 'disadvantage'; kind?: 'skill' | 'ability' | 'save' }) {
    const characterId = String(payload?.characterId ?? '');
    const skill = String(payload?.skill ?? '');
    const ability = String(payload?.ability ?? '');
    const kind = payload?.kind === 'save' ? 'save' : payload?.kind === 'ability' ? 'ability' : 'skill';
    const mode = payload?.mode === 'advantage' || payload?.mode === 'disadvantage' ? payload.mode : 'normal';
    const skillStats: Record<string, string> = {
      acrobatics: 'dex', 'animal-handling': 'wis', arcana: 'int', athletics: 'str', deception: 'cha',
      history: 'int', insight: 'wis', intimidation: 'cha', investigation: 'int', medicine: 'wis',
      nature: 'int', perception: 'wis', performance: 'cha', persuasion: 'cha', religion: 'wis',
      'sleight-of-hand': 'dex', stealth: 'dex', survival: 'wis',
    };
    const stat = kind === 'skill' ? skillStats[skill] : ability;
    if (!/^[0-9a-f-]{36}$/i.test(characterId) || !stat || !['str','dex','con','int','wis','cha'].includes(stat) || (kind === 'skill' && !skillStats[skill])) {
      this.sendTo(client.ws, { type: 'error', payload: { message: 'Choose a valid character and skill' } }); return;
    }
    try {
      const rows = await this.supabaseRows<{ owner_id: string; level: number; stats: Record<string, number>; skills: Array<{ key: string; proficient: boolean }>; saving_throws: string[]; conditions: ConditionState[]; name: string }>(
        'characters', `id=eq.${encodeURIComponent(characterId)}&campaign_id=eq.${encodeURIComponent(client.campaignId)}&select=owner_id,level,stats,skills,saving_throws,name&limit=1`,
      );
      const character = rows[0];
      const isGM = await this.hasCurrentGMRole(client);
      if (!character || (!isGM && character.owner_id !== client.userId)) {
        this.sendTo(client.ws, { type: 'error', payload: { message: 'You can only roll checks for your own character' } }); return;
      }
      const score = Number(character.stats?.[stat]);
      if (!Number.isFinite(score) || score < 1 || score > 30) throw new Error('Invalid character ability score');
      const abilityMod = Math.floor((score - 10) / 2);
      const proficiency = 2 + Math.floor((Math.max(1, Math.min(20, character.level)) - 1) / 4);
      const proficient = kind === 'save'
        ? Array.isArray(character.saving_throws) && character.saving_throws.includes(stat)
        : kind === 'skill' && !!skill && Array.isArray(character.skills) && character.skills.some((s) => s.key === skill && s.proficient);
      const bonus = abilityMod + (proficient ? proficiency : 0) - exhaustionPenalty(character.conditions ?? []);
      const expression = mode === 'normal'
        ? `1d20${bonus >= 0 ? '+' : ''}${bonus}`
        : `2d20k${mode === 'advantage' ? 'h' : 'l'}1${bonus >= 0 ? '+' : ''}${bonus}`;
      // Keep character ownership/proficiency calculation on the server, while
      // letting the player's actual physical dice determine the d20 face.
      rollDice(expression, client.userId, client.name);
      const label = `${character.name}: ${kind === 'save' ? stat.toUpperCase() + ' save' : skill || stat.toUpperCase() + ' check'} ${mode === 'normal' ? '' : mode + ' '} ${bonus >= 0 ? '+' : ''}${bonus}`;
      this.sendTo(client.ws, { type: 'dice.request', payload: { expression, label, requestId: crypto.randomUUID() } });
    } catch (e) {
      this.sendTo(client.ws, { type: 'error', payload: { message: e instanceof Error ? e.message : 'Check failed' } });
    }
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
      const target = this.allClients().find((c) => c.userId === payload.to);
      if (target) this.sendTo(target.ws, { type: stored.type, payload: { ...stored.payload, from: client.userId, fromName: client.name, id: stored.id, ts: stored.ts } });
      this.sendTo(client.ws, { type: stored.type, payload: { ...stored.payload, from: client.userId, fromName: client.name, id: stored.id, ts: stored.ts } });
    } else {
      this.broadcast({ type: stored.type, payload: { ...stored.payload, from: client.userId, fromName: client.name, id: stored.id, ts: stored.ts } });
    }
  }

  private async handleRoll(client: Client, payload: { expression?: string; ability?: string; abilityMod?: number }) {
    try {
      let expression = String(payload?.expression ?? '1d20');
      if (payload?.ability === 'normal' || payload?.ability === 'advantage' || payload?.ability === 'disadvantage') {
        const mod = Math.max(-20, Math.min(20, Math.trunc(Number(payload.abilityMod) || 0)));
        expression = payload.ability === 'normal' ? `1d20${mod >= 0 ? '+' : ''}${mod}` : `2d20k${payload.ability === 'advantage' ? 'h' : 'l'}1${mod >= 0 ? '+' : ''}${mod}`;
      }
      // Parse and keep unsupported shapes on the text-only server path.
      const template = rollDice(expression, client.userId, client.name);
      if (!template.rolls.length || template.rolls.length > 12 || !/^(?:\\d*)d(?:4|6|8|10|12|20|100)(?:(?:kh|kl)\\d+)?(?:[+-]\\d+)?$/i.test(expression) || template.rolls.some((die) => die.sides !== 100 && ![4, 6, 8, 10, 12, 20].includes(die.sides))) {
        const stored: StoredMessage = { id: crypto.randomUUID(), type: 'dice.roll', from: client.userId, fromName: client.name, payload: { ...template }, ts: template.timestamp };
        this.state.storage.sql.exec('INSERT INTO messages (id, type, from_id, from_name, payload, ts) VALUES (?, ?, ?, ?, ?, ?)', stored.id, stored.type, stored.from, stored.fromName, JSON.stringify(stored.payload), stored.ts);
        this.broadcast({ type: 'dice.roll', payload: { id: stored.id, ts: stored.ts, result: template } });
        return;
      }
      this.sendTo(client.ws, { type: 'dice.request', payload: { expression, requestId: crypto.randomUUID() } });
    } catch (e) {
      this.sendTo(client.ws, { type: 'error', payload: { message: e instanceof Error ? e.message : 'Roll failed' } });
    }
  }

  private async handlePhysicalRoll(client: Client, payload: { expression?: string; label?: string; rolls?: Array<{ die: number; sides: number; value: number; kept?: boolean }> }) {
    try {
      const expression = String(payload?.expression ?? '');
      const template = rollDice(expression, client.userId, client.name);
      const submitted = Array.isArray(payload?.rolls) ? payload.rolls : [];
      if (submitted.length !== template.rolls.length) throw new Error('Invalid physical dice result');
      const rolls = template.rolls.map((die, i) => {
        const face = submitted[i];
        if (!face || face.sides !== die.sides || face.die !== die.die || !Number.isInteger(face.value) || face.value < 1 || face.value > die.sides) {
          throw new Error('Invalid physical dice face');
        }
        return { die: die.die, sides: die.sides, value: face.value, kept: face.kept !== false };
      });
      const modifier = template.modifier;
      const total = rolls.reduce((sum, die) => sum + (die.kept === false ? 0 : die.value), 0) + modifier;
      const result: DiceRollResult = { expression: String(payload.label || expression).slice(0, 120), rolls, modifier, total, rollerId: client.userId, rollerName: client.name, timestamp: Date.now() };
      const stored: StoredMessage = { id: crypto.randomUUID(), type: 'dice.roll', from: client.userId, fromName: client.name, payload: { ...result }, ts: result.timestamp };
      this.state.storage.sql.exec('INSERT INTO messages (id, type, from_id, from_name, payload, ts) VALUES (?, ?, ?, ?, ?, ?)', stored.id, stored.type, stored.from, stored.fromName, JSON.stringify(stored.payload), stored.ts);
      this.broadcast({ type: 'dice.roll', payload: { id: stored.id, ts: stored.ts, result } });
    } catch (e) {
      this.sendTo(client.ws, { type: 'error', payload: { message: e instanceof Error ? e.message : 'Physical roll failed' } });
    }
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
      for (const c of this.allClients()) {
        const ws = c.ws;
        if (c.userId !== from.userId) this.sendTo(ws, { type: 'voice.signal', payload: { from: from.userId, fromName: from.name, data: payload.data } });
      }
      return;
    }
    const target = this.allClients().find((c) => c.userId === payload.to);
    if (target) this.sendTo(target.ws, { type: 'voice.signal', payload: { from: from.userId, fromName: from.name, data: payload.data } });
  }

  private async sendWelcome(ws: WebSocket) {
    const viewer = this.getClient(ws);
    const recent = this.state.storage.sql.exec<MessageRow>(
      'SELECT id, type, from_id, from_name, payload, ts FROM messages ORDER BY ts DESC LIMIT ?', HISTORY_LIMIT,
    ).toArray().reverse().filter((m) => {
      if (m.type !== 'chat.private') return true;
      const p = JSON.parse(m.payload) as { to?: string | null };
      return !!viewer && (m.from_id === viewer.userId || p.to === viewer.userId);
    });
    const states = this.state.storage.sql.exec<{ key: string; value: string }>('SELECT key, value FROM game_state').toArray();
    const presence = this.allClients().map((c) => ({ userId: c.userId, name: c.name, isGM: c.isGM }));
    this.sendTo(ws, {
      type: 'welcome',
      payload: {
        history: recent.map((m) => ({ id: m.id, type: m.type, from: m.from_id, fromName: m.from_name, payload: JSON.parse(m.payload), ts: m.ts })),
        state: Object.fromEntries(states.map((s) => [s.key, JSON.parse(s.value)])),
        presence,
        you: { userId: viewer?.userId },
      },
    });
  }

  private sendTo(ws: WebSocket, msg: unknown) {
    try { ws.send(JSON.stringify(msg)); } catch { /* peer gone */ }
  }

  private broadcast(msg: unknown, except?: WebSocket) {
    const data = JSON.stringify(msg);
    for (const c of this.allClients()) {
      const ws = c.ws;
      if (ws === except) continue;
      try { ws.send(data); } catch { /* peer gone */ }
    }
  }
}
