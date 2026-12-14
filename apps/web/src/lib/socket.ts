/**
 * Real-time game socket client.
 * Connects to the CampaignRoom Durable Object over WebSocket with the
 * user's Supabase JWT, auto-reconnects with exponential backoff, and
 * dispatches typed messages to subscribers.
 */
import { supabase, API_URL } from './supabase';

export type SocketEvent =
  | { type: 'welcome'; payload: { history: unknown[]; state: Record<string, unknown>; presence: unknown[]; you: { userId?: string } } }
  | { type: 'chat.public' | 'chat.private'; payload: Record<string, unknown> }
  | { type: 'dice.roll'; payload: { id: string; ts: number; result: import('./types').DiceRollResult } }
  | { type: 'presence'; payload: { event: 'join' | 'leave'; userId: string; name: string } }
  | { type: 'state.token' | 'state.fog' | 'state.combat'; payload: { by: string; data: unknown } }
  | { type: 'voice.signal'; payload: { from: string; fromName: string; data: unknown } }
  | { type: 'voice.state'; payload: { userId: string; muted?: boolean; talking?: boolean; ptt?: boolean } }
  | { type: 'error'; payload: { message: string } };

type Handler = (ev: SocketEvent) => void;

export class GameSocket {
  private ws: WebSocket | null = null;
  private handlers = new Set<Handler>();
  private campaignId: string;
  private reconnectDelay = 500;
  private closed = false;
  private queued: string[] = [];

  constructor(campaignId: string) {
    this.campaignId = campaignId;
  }

  async connect(): Promise<void> {
    this.closed = false;
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new Error('Not authenticated');

    const wsUrl = `${API_URL.replace(/^http/, 'ws')}/room/${this.campaignId}`;
    await this.openWithToken(wsUrl, token);
  }

  private async openWithToken(wsUrl: string, token: string) {
    return new Promise<void>((resolve, reject) => {
      // Browsers cannot set headers on WebSocket handshakes; the token is
      // passed as a query parameter over WSS and validated server-side
      // against Supabase Auth + campaign membership before accepting.
      const url = `${wsUrl}?token=${encodeURIComponent(token)}`;
      const ws = new WebSocket(url);
      this.ws = ws;
      const timer = setTimeout(() => { ws.close(); reject(new Error('Connection timeout')); }, 10_000);

      ws.onopen = () => {
        clearTimeout(timer);
        this.reconnectDelay = 500;
        for (const q of this.queued) ws.send(q);
        this.queued = [];
        resolve();
      };
      ws.onmessage = (e) => {
        try {
          const ev = JSON.parse(e.data) as SocketEvent;
          for (const h of this.handlers) h(ev);
        } catch { /* ignore malformed frames */ }
      };
      ws.onerror = () => { clearTimeout(timer); };
      ws.onclose = () => {
        clearTimeout(timer);
        if (this.ws === ws) this.ws = null;
        if (!this.closed) this.scheduleReconnect();
      };
    });
  }

  private scheduleReconnect() {
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, 15_000);
    setTimeout(() => {
      if (this.closed) return;
      this.connect().catch(() => { /* onclose will reschedule */ });
    }, delay);
  }

  send(msg: { type: string; payload?: unknown }) {
    const data = JSON.stringify(msg);
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(data);
    else this.queued.push(data);
  }

  on(handler: Handler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  close() {
    this.closed = true;
    this.ws?.close();
    this.ws = null;
    this.handlers.clear();
  }
}
