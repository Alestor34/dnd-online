/**
 * WebRTC mesh voice for small groups (4-6 players).
 *
 * Topology: every participant has a direct RTCPeerConnection to every other
 * (mesh). Signaling (SDP/ICE) is relayed through the CampaignRoom Durable
 * Object via `voice.signal` socket messages - the relay is generic, so adding
 * a TURN server later only requires changing ICE_CONFIG below.
 *
 * Connectivity plan:
 *  - STUN only (Google public STUN) on the free tier. Symmetric-NAT peers may
 *    fail to connect; VoiceBar surfaces the connection state honestly and the
 *    DO relay means no media ever passes through us.
 *  - Offer collision is avoided with a tie-break: on receiving a hello, the
 *    peer with the lexicographically smaller user id creates the offer.
 *  - Failed connections are torn down and re-established on the next hello
 *    (which presence events regenerate after a socket reconnect).
 *
 * Audio pipeline per remote peer: MediaStream -> <audio> element (playback,
 * supports setSinkId for speaker selection) + parallel AnalyserNode tap for
 * talk-state detection. Local mic: getUserMedia -> AnalyserNode tap; gating
 * (mute / push-to-talk) is done via track.enabled.
 */
import { useRoom } from './roomStore';
import type { SocketEvent } from './socket';

const ICE_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

const TALK_THRESHOLD = 0.018; // RMS above this counts as talking

type Signal =
  | { kind: 'hello' }
  | { kind: 'offer'; sdp: RTCSessionDescriptionInit }
  | { kind: 'answer'; sdp: RTCSessionDescriptionInit }
  | { kind: 'ice'; candidate: RTCIceCandidateInit }
  | { kind: 'state'; muted?: boolean; talking?: boolean; ptt?: boolean };

export interface PeerVoiceState {
  userId: string;
  name: string;
  connection: RTCPeerConnectionState | 'connecting';
  volume: number;
  talking: boolean;
  remoteMuted: boolean;
  remoteTalking: boolean;
}

interface PeerEntry {
  pc: RTCPeerConnection;
  audio: HTMLAudioElement;
  pendingIce: RTCIceCandidateInit[];
  state: PeerVoiceState;
  analyser: AnalyserNode | null;
  buf: Uint8Array;
}

export class VoiceManager {
  private peers = new Map<string, PeerEntry>();
  private localStream: MediaStream | null = null;
  private micTrack: MediaStreamTrack | null = null;
  private audioCtx: AudioContext | null = null;
  private micAnalyser: AnalyserNode | null = null;
  private micBuf: Uint8Array | null = null;
  private activityTimer: ReturnType<typeof setInterval> | null = null;
  private listeners = new Set<() => void>();
  private version = 0;

  running = false;
  muted = false;
  pttEnabled = false;
  pttActive = false;
  selfTalking = false;
  lastError: string | null = null;
  selectedMicId = '';
  selectedSpeakerId = '';

  constructor(private myId: string, readonly myName: string) {}

  // ---- React binding ------------------------------------------------------
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  getVersion = () => this.version;
  private notify() {
    this.version++;
    for (const fn of this.listeners) fn();
  }

  get peersList(): PeerVoiceState[] {
    return [...this.peers.values()].map((p) => p.state);
  }

  get micGateOpen(): boolean {
    return this.running && !this.muted && (!this.pttEnabled || this.pttActive);
  }

  // ---- Lifecycle ----------------------------------------------------------
  async start(micDeviceId?: string) {
    if (this.running) return;
    this.lastError = null;
    try {
      this.localStream = await navigator.mediaDevices.getUserMedia({
        audio: micDeviceId ? { deviceId: { exact: micDeviceId } } : true,
        video: false,
      });
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : 'Microphone access denied';
      this.notify();
      throw new Error(this.lastError);
    }
    this.micTrack = this.localStream.getAudioTracks()[0] ?? null;
    this.selectedMicId = micDeviceId ?? '';

    this.audioCtx = new AudioContext();
    if (this.audioCtx.state === 'suspended') await this.audioCtx.resume();
    const src = this.audioCtx.createMediaStreamSource(this.localStream);
    this.micAnalyser = this.audioCtx.createAnalyser();
    this.micAnalyser.fftSize = 512;
    src.connect(this.micAnalyser);
    this.micBuf = new Uint8Array(this.micAnalyser.fftSize);

    this.running = true;
    useRoom.getState().setVoiceListener((ev) => {
      if (ev.type === 'voice.signal') void this.onSignal(ev);
    });
    this.sendSignal(null, { kind: 'hello' });
    this.pushVoiceState();

    this.activityTimer = setInterval(() => this.pollActivity(), 150);
    this.notify();
  }

  stop() {
    if (!this.running) return;
    this.pushVoiceState({ muted: true });
    for (const id of [...this.peers.keys()]) this.closePeer(id);
    this.localStream?.getTracks().forEach((t) => t.stop());
    this.localStream = null;
    this.micTrack = null;
    void this.audioCtx?.close();
    this.audioCtx = null;
    this.micAnalyser = null;
    if (this.activityTimer) clearInterval(this.activityTimer);
    this.activityTimer = null;
    this.running = false;
    this.muted = false;
    this.pttActive = false;
    this.selfTalking = false;
    useRoom.getState().setVoiceListener(null);
    this.notify();
  }

  // ---- Signaling -----------------------------------------------------------
  private sendSignal(to: string | null, data: Signal) {
    useRoom.getState().sendVoiceSignal(to, data);
  }

  private pushVoiceState(extra: Record<string, unknown> = {}) {
    if (!this.running) return;
    useRoom.getState().sendVoiceSignal(null, {
      kind: 'state',
      muted: this.muted,
      ptt: this.pttEnabled ? this.pttActive : undefined,
      talking: this.selfTalking,
      ...extra,
    } as Signal);
  }

  private async onSignal(ev: Extract<SocketEvent, { type: 'voice.signal' }>) {
    if (!this.running) return;
    const { from, fromName, data } = ev.payload as { from: string; fromName?: string; data: Signal };
    if (!data || from === this.myId) return;

    switch (data.kind) {
      case 'hello': {
        // Tie-break: smaller id initiates the offer, preventing glare.
        if (this.myId < from) {
          const entry = await this.ensurePeer(from, fromName ?? 'Adventurer');
          try {
            const offer = await entry.pc.createOffer();
            await entry.pc.setLocalDescription(offer);
            this.sendSignal(from, { kind: 'offer', sdp: offer });
          } catch { /* peer vanished */ }
        }
        break;
      }
      case 'offer': {
        const entry = await this.ensurePeer(from, fromName ?? 'Adventurer');
        try {
          await entry.pc.setRemoteDescription(data.sdp);
          this.flushIce(entry);
          // Answerer attaches its own tracks before answering.
          this.addLocalTracks(entry.pc);
          const answer = await entry.pc.createAnswer();
          await entry.pc.setLocalDescription(answer);
          this.sendSignal(from, { kind: 'answer', sdp: answer });
        } catch { /* malformed offer */ }
        break;
      }
      case 'answer': {
        const entry = this.peers.get(from);
        if (entry) {
          try { await entry.pc.setRemoteDescription(data.sdp); this.flushIce(entry); } catch { /* ignore */ }
        }
        break;
      }
      case 'ice': {
        const entry = this.peers.get(from);
        if (entry) {
          if (entry.pc.remoteDescription) {
            try { await entry.pc.addIceCandidate(data.candidate); } catch { /* ignore */ }
          } else {
            entry.pendingIce.push(data.candidate);
          }
        }
        break;
      }
      case 'state': {
        // Remote mic/PTT/talk state, relayed by the DO with the sender's id.
        const entry = this.peers.get(from);
        if (entry) {
          if (typeof data.muted === 'boolean') entry.state.remoteMuted = data.muted;
          if (typeof data.talking === 'boolean') entry.state.remoteTalking = data.talking && !entry.state.remoteMuted;
          this.notify();
        }
        break;
      }
      default:
        break;
    }
  }

  // ---- Peer connections ----------------------------------------------------
  private async ensurePeer(userId: string, name: string): Promise<PeerEntry> {
    const existing = this.peers.get(userId);
    if (existing && existing.pc.connectionState !== 'failed' && existing.pc.connectionState !== 'closed') {
      return existing;
    }
    if (existing) this.closePeer(userId);

    const pc = new RTCPeerConnection(ICE_CONFIG);
    const state: PeerVoiceState = {
      userId, name,
      connection: 'connecting',
      volume: this.savedVolume(userId),
      talking: false, remoteMuted: false, remoteTalking: false,
    };

    const audio = new HTMLAudioElement();
    audio.autoplay = true;
    audio.volume = Math.min(1, Math.max(0, this.savedVolume(userId)));
    if (this.selectedSpeakerId) {
      (audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> })
        .setSinkId?.(this.selectedSpeakerId).catch(() => { /* unsupported */ });
    }

    pc.onicecandidate = (e) => {
      if (e.candidate) this.sendSignal(userId, { kind: 'ice', candidate: e.candidate.toJSON() });
    };
    pc.ontrack = (e) => {
      audio.srcObject = e.streams[0] ?? new MediaStream([e.track]);
      void audio.play().catch(() => { /* needs gesture; Join Voice is one */ });
      if (this.audioCtx) {
        try {
          const src = this.audioCtx.createMediaStreamSource(audio.srcObject as MediaStream);
          const analyser = this.audioCtx.createAnalyser();
          analyser.fftSize = 512;
          src.connect(analyser); // tap only; playback stays on the element
          const entry = this.peers.get(userId);
          if (entry) {
            entry.analyser = analyser;
            entry.buf = new Uint8Array(analyser.fftSize);
          }
        } catch { /* tap is best-effort */ }
      }
    };
    pc.onconnectionstatechange = () => {
      state.connection = pc.connectionState;
      if (pc.connectionState === 'failed') {
        // Tear down; a later hello (e.g. after reconnect) rebuilds it.
        this.closePeer(userId);
      }
      this.notify();
    };

    this.addLocalTracks(pc);

    const entry: PeerEntry = { pc, audio, pendingIce: [], state, analyser: null, buf: new Uint8Array(0) };
    this.peers.set(userId, entry);
    this.notify();
    return entry;
  }

  private addLocalTracks(pc: RTCPeerConnection) {
    if (!this.localStream) return;
    for (const track of this.localStream.getTracks()) {
      const senders = pc.getSenders().filter((s) => s.track?.kind === track.kind);
      if (senders.length === 0) pc.addTrack(track, this.localStream);
      else senders[0].replaceTrack(track);
    }
  }

  private flushIce(entry: PeerEntry) {
    for (const c of entry.pendingIce) {
      entry.pc.addIceCandidate(c).catch(() => { /* ignore */ });
    }
    entry.pendingIce = [];
  }

  private closePeer(userId: string) {
    const entry = this.peers.get(userId);
    if (!entry) return;
    this.saveVolume(userId, entry.state.volume);
    entry.pc.close();
    entry.audio.srcObject = null;
    this.peers.delete(userId);
    this.notify();
  }

  // ---- Presence reconciliation ---------------------------------------------
  /** Call when the presence map changes: hello new peers, drop gone ones. */
  handlePresence(onlineUsers: Array<{ userId: string; name: string }>) {
    if (!this.running) return;
    const online = new Set(onlineUsers.filter((u) => u.userId !== this.myId).map((u) => u.userId));
    for (const [id, entry] of this.peers) {
      if (!online.has(id) && entry.pc.connectionState !== 'connecting') this.closePeer(id);
    }
    for (const u of onlineUsers) {
      if (u.userId === this.myId || this.peers.has(u.userId)) continue;
      // New peer online: send hello; tie-break decides who offers.
      this.sendSignal(null, { kind: 'hello' });
    }
  }

  // ---- Activity detection ----------------------------------------------------
  private rms(analyser: AnalyserNode, buf: Uint8Array): number {
    analyser.getByteTimeDomainData(buf as Uint8Array<ArrayBuffer>);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) {
      const v = (buf[i] - 128) / 128;
      sum += v * v;
    }
    return Math.sqrt(sum / buf.length);
  }

  private pollActivity() {
    let changed = false;
    if (this.micAnalyser && this.micBuf && this.localStream) {
      const gateOpen = this.micGateOpen;
      const talking = gateOpen && this.rms(this.micAnalyser, this.micBuf) > TALK_THRESHOLD;
      if (talking !== this.selfTalking) {
        this.selfTalking = talking;
        changed = true;
      }
    }
    for (const entry of this.peers.values()) {
      if (entry.analyser && entry.buf.length) {
        const talking = !entry.state.remoteMuted && this.rms(entry.analyser, entry.buf) > TALK_THRESHOLD;
        if (talking !== entry.state.remoteTalking) {
          entry.state.remoteTalking = talking;
          changed = true;
        }
      }
    }
    if (changed) this.notify();
  }

  // ---- Controls ----------------------------------------------------------------
  setMuted(muted: boolean) {
    this.muted = muted;
    if (this.micTrack) this.micTrack.enabled = !muted && (!this.pttEnabled || this.pttActive);
    this.pushVoiceState();
    this.notify();
  }

  setPttEnabled(enabled: boolean) {
    this.pttEnabled = enabled;
    if (!enabled) this.pttActive = false;
    if (this.micTrack) this.micTrack.enabled = !this.muted && (!this.pttEnabled || this.pttActive);
    this.pushVoiceState();
    this.notify();
  }

  setPttActive(active: boolean) {
    if (this.pttActive === active) return;
    this.pttActive = active;
    if (this.micTrack) this.micTrack.enabled = !this.muted && (!this.pttEnabled || this.pttActive);
    this.pushVoiceState();
    this.notify();
  }

  setVolume(userId: string, volume: number) {
    const entry = this.peers.get(userId);
    if (entry) {
      entry.state.volume = volume;
      entry.audio.volume = Math.min(1, Math.max(0, volume));
      this.saveVolume(userId, volume);
      this.notify();
    }
  }

  /** Select a microphone and hot-swap it into every peer connection. */
  async setMicDevice(deviceId: string) {
    this.selectedMicId = deviceId;
    await this.switchMicrophone(deviceId);
  }

  /** Select an output device (applies to all peer audio elements). */
  async setSpeakerDevice(deviceId: string) {
    this.selectedSpeakerId = deviceId;
    this.setSpeaker(deviceId);
    this.notify();
  }

  async switchMicrophone(deviceId: string) {
    if (!this.running) return;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: deviceId } } });
    const newTrack = stream.getAudioTracks()[0];
    if (!newTrack) return;
    this.localStream?.getTracks().forEach((t) => { t.stop(); });
    this.localStream = stream;
    this.micTrack = newTrack;
    newTrack.enabled = this.micGateOpen;
    for (const entry of this.peers.values()) {
      const sender = entry.pc.getSenders().find((s) => s.track?.kind === 'audio');
      await sender?.replaceTrack(newTrack);
    }
    if (this.audioCtx) {
      const src = this.audioCtx.createMediaStreamSource(stream);
      this.micAnalyser = this.audioCtx.createAnalyser();
      this.micAnalyser.fftSize = 512;
      src.connect(this.micAnalyser);
      this.micBuf = new Uint8Array(this.micAnalyser.fftSize);
    }
    this.notify();
  }

  setSpeaker(deviceId: string) {
    for (const entry of this.peers.values()) {
      const el = entry.audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
      el.setSinkId?.(deviceId).catch(() => { /* unsupported browser */ });
    }
  }

  // Per-user volume persistence across peer reconnects (module-level map).
  private static volumes = new Map<string, number>();
  private savedVolume(userId: string): number { return VoiceManager.volumes.get(userId) ?? 1; }
  private saveVolume(userId: string, v: number) { VoiceManager.volumes.set(userId, v); }
}

let instance: VoiceManager | null = null;
export function getVoiceManager(myId: string, myName: string): VoiceManager {
  if (!instance || instance['myId' as keyof VoiceManager] !== myId) {
    instance?.stop();
    instance = new VoiceManager(myId, myName);
  }
  return instance;
}
