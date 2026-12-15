/**
 * Room store: owns the GameSocket connection for a campaign and exposes
 * reactive state (messages, presence, connection status) to React.
 */
import { create } from 'zustand';
import { GameSocket, type SocketEvent } from './socket';
import type { DiceRollResult } from './types';

export interface ChatMessage {
  id: string;
  kind: 'chat.public' | 'chat.private' | 'dice.roll' | 'system';
  from: string;
  fromName: string;
  text?: string;
  roll?: DiceRollResult;
  to?: string | null;
  ts: number;
}

export interface PresenceUser {
  userId: string;
  name: string;
  isGM: boolean;
  online: boolean;
}

type ConnState = 'connecting' | 'online' | 'offline';

interface RoomState {
  campaignId: string | null;
  myUserId: string | null;
  conn: ConnState;
  messages: ChatMessage[];
  presence: Map<string, PresenceUser>;
  gameState: Record<string, unknown>;
  socket: GameSocket | null;
  voiceListener: ((ev: Extract<SocketEvent, { type: 'voice.signal' | 'voice.state' }>) => void) | null;
  liveRoll: { id: string; result: DiceRollResult } | null;
  pendingPhysicalRoll: { expression: string; label?: string; requestId: string } | null;
  submitPhysicalRoll: (rolls: DiceRollResult['rolls']) => void;
  cancelPhysicalRoll: () => void;
  dismissLiveRoll: () => void;
  connect: (campaignId: string) => Promise<void>;
  disconnect: () => void;
  sendChat: (text: string, to?: string | null) => void;
  sendRoll: (expression: string) => void;
  sendAbility: (mode: 'normal' | 'advantage' | 'disadvantage', modifier: number) => void;
  sendCharacterCheck: (characterId: string, skill?: string, ability?: string, mode?: 'normal' | 'advantage' | 'disadvantage', kind?: 'skill' | 'ability' | 'save') => void;
  sendCombat: (data: unknown) => void;
  sendCombatCommand: (command: 'start' | 'next') => void;
  sendCombatAction: (action: 'attack' | 'cast', payload: { targetId?: string; weapon?: string; spell?: string }) => void;
  sendCombatCondition: (payload: { targetId: string; condition: string; remove?: boolean; rounds?: number; level?: number }) => void;
  sendCombatTerrain: (x: number, y: number) => void;
  sendCombatLongRest: () => void;
  sendCombatTacticalAction: (action: 'dash' | 'disengage' | 'dodge') => void;
  sendTokenMove: (tokenId: string, x: number, y: number) => void;
  sendVoiceSignal: (to: string | null, data: unknown) => void;
  setVoiceListener: (fn: ((ev: Extract<SocketEvent, { type: 'voice.signal' | 'voice.state' }>) => void) | null) => void;
  addSystem: (text: string) => void;
}

function toChatMessage(ev: Extract<SocketEvent, { type: 'chat.public' | 'chat.private' | 'dice.roll' }>): ChatMessage {
  const p = ev.payload as Record<string, unknown>;
  if (ev.type === 'dice.roll') {
    const wrapper = p as unknown as { id: string; ts: number; result: DiceRollResult };
    return {
      id: wrapper.id,
      kind: 'dice.roll',
      from: wrapper.result.rollerId,
      fromName: wrapper.result.rollerName,
      roll: wrapper.result,
      ts: wrapper.ts,
    };
  }
  return {
    id: String(p.id ?? crypto.randomUUID()),
    kind: ev.type,
    from: String(p.from ?? ''),
    fromName: String(p.fromName ?? '?'),
    text: String(p.text ?? ''),
    to: (p.to as string | null) ?? null,
    ts: Number(p.ts ?? Date.now()),
  };
}

export const useRoom = create<RoomState>((set, get) => ({
  campaignId: null,
  myUserId: null,
  conn: 'offline',
  messages: [],
  presence: new Map(),
  gameState: {},
  socket: null,
  voiceListener: null,
  liveRoll: null,
  pendingPhysicalRoll: null,
  cancelPhysicalRoll() { set({ pendingPhysicalRoll: null }); },
  submitPhysicalRoll(rolls) {
    const pending = get().pendingPhysicalRoll;
    if (!pending) return;
    get().socket?.send({ type: 'dice.result', payload: { expression: pending.expression, label: pending.label, rolls } });
    set({ pendingPhysicalRoll: null });
  },

  async connect(campaignId) {
    get().disconnect();
    set({ campaignId, conn: 'connecting', messages: [], presence: new Map(), gameState: {}, liveRoll: null, pendingPhysicalRoll: null });
    const socket = new GameSocket(campaignId);
    set({ socket });

    const unsub = socket.on((ev) => {
      switch (ev.type) {
        case 'welcome': {
          const p = ev.payload;
          const messages: ChatMessage[] = [];
          for (const h of p.history as Array<Record<string, unknown>>) {
            if (h.type === 'dice.roll') {
              messages.push({
                id: String(h.id), kind: 'dice.roll',
                from: String(h.from), fromName: String(h.fromName),
                roll: h.payload as DiceRollResult, ts: Number(h.ts),
              });
            } else if (h.type === 'chat.public' || h.type === 'chat.private') {
              messages.push({
                id: String(h.id), kind: h.type, from: String(h.from), fromName: String(h.fromName),
                text: String((h.payload as Record<string, unknown>).text ?? ''),
                to: ((h.payload as Record<string, unknown>).to as string | null) ?? null,
                ts: Number(h.ts),
              });
            }
          }
          const presence = new Map<string, PresenceUser>();
          for (const u of p.presence as Array<{ userId: string; name: string; isGM: boolean }>) {
            presence.set(u.userId, { ...u, online: true });
          }
          const myUserId = p.you?.userId ?? null;
          if (myUserId && presence.has(myUserId)) {
            // keep existing role info if welcome arrives late
          }
          set({ conn: 'online', messages, presence, gameState: p.state as Record<string, unknown>, myUserId });
          break;
        }
        case 'chat.public':
        case 'chat.private':
          set((s) => ({ messages: [...s.messages.slice(-499), toChatMessage(ev)] }));
          break;
        case 'dice.request':
          set({ pendingPhysicalRoll: { expression: ev.payload.expression, label: ev.payload.label, requestId: ev.payload.requestId ?? crypto.randomUUID() } });
          break;
        case 'dice.roll': {
          const m = toChatMessage(ev);
          // liveRoll drives the 3D dice tray; history replays stay text-only
          set((s) => ({
            messages: [...s.messages.slice(-499), m],
            liveRoll: m.roll ? { id: m.id, result: m.roll } : s.liveRoll,
          }));
          break;
        }
        case 'presence': {
          set((s) => {
            const presence = new Map(s.presence);
            const existing = presence.get(ev.payload.userId);
            if (ev.payload.event === 'join') {
              presence.set(ev.payload.userId, { userId: ev.payload.userId, name: ev.payload.name, isGM: existing?.isGM ?? false, online: true });
            } else if (existing) {
              presence.set(ev.payload.userId, { ...existing, online: false });
            }
            return { presence };
          });
          break;
        }
        case 'state.token':
        case 'state.fog':
        case 'state.combat':
          set((s) => ({ gameState: { ...s.gameState, [ev.type.replace('state.', '')]: ev.payload.data } }));
          break;
        case 'voice.signal':
        case 'voice.state':
          get().voiceListener?.(ev);
          break;
        case 'error':
          console.warn('[room] server error:', ev.payload.message);
          break;
        default:
          break;
      }
    });
    // Store unsubscribe on disconnect via closure
    (socket as unknown as { _unsub?: () => void })._unsub = unsub;

    try {
      await socket.connect();
    } catch {
      set({ conn: 'offline' }); // GameSocket will retry; UI shows status
    }
  },

  disconnect() {
    const s = get().socket;
    if (s) {
      (s as unknown as { _unsub?: () => void })._unsub?.();
      s.close();
    }
    set({ socket: null, conn: 'offline', campaignId: null, liveRoll: null, pendingPhysicalRoll: null });
  },

  dismissLiveRoll() {
    set({ liveRoll: null });
  },

  sendChat(text, to = null) {
    const t = text.trim();
    if (!t) return;
    get().socket?.send({ type: 'chat.send', payload: { text: t.slice(0, 2000), to } });
  },

  sendRoll(expression) {
    get().socket?.send({ type: 'dice.roll', payload: { expression } });
  },

  sendAbility(mode, modifier) {
    // Ability check: the server computes 1d20+mod, or 2d20 keeping one side.
    get().socket?.send({ type: 'dice.roll', payload: { ability: mode, abilityMod: modifier } });
  },

  sendCharacterCheck(characterId, skill, ability, mode = 'normal', kind = skill ? 'skill' : 'ability') {
    get().socket?.send({ type: 'game.check', payload: { characterId, skill, ability, mode, kind } });
  },

  sendTokenMove(tokenId, x, y) {
    get().socket?.send({ type: 'token.move', payload: { tokenId, x, y } });
  },

  sendCombatAction(action, payload) {
    get().socket?.send({ type: action === 'attack' ? 'combat.attack' : 'combat.cast', payload });
  },

  sendCombatCondition(payload) {
    get().socket?.send({ type: 'combat.condition', payload });
  },

  sendCombatTerrain(x, y) {
    get().socket?.send({ type: 'combat.terrain', payload: { x, y } });
  },

  sendCombatLongRest() {
    get().socket?.send({ type: 'combat.long-rest' });
  },

  sendCombatTacticalAction(action) {
    get().socket?.send({ type: 'combat.action', payload: { action } });
  },

  sendCombatCommand(command) {
    get().socket?.send({ type: command === 'start' ? 'combat.start' : 'combat.next' });
  },

  sendCombat(data) {
    // GM-only on the server: non-GM senders get an 'error' back and nothing is broadcast.
    get().socket?.send({ type: 'combat.update', payload: data });
  },

  sendVoiceSignal(to, data) {
    get().socket?.send({ type: 'voice.signal', payload: { to, data } });
  },

  setVoiceListener(fn) {
    set({ voiceListener: fn });
  },

  addSystem(text) {
    set((s) => ({
      messages: [...s.messages, { id: crypto.randomUUID(), kind: 'system', from: '', fromName: '', text, ts: Date.now() }],
    }));
  },
}));
