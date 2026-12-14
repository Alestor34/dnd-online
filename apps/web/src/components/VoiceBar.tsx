import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getVoiceManager } from '../lib/voice';

/**
 * Voice control bar: join/leave, mic + speaker selection, mute,
 * push-to-talk, per-peer volume, and live activity indicators.
 */
export default function VoiceBar({ myId, myName }: { myId: string; myName: string }) {
  const manager = getVoiceManager(myId, myName);
  const version = useSyncExternalStore(manager.subscribe, manager.getVersion);
  void version; // re-render on any voice state change

  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [speakers, setSpeakers] = useState<MediaDeviceInfo[]>([]);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [pttKey, setPttKey] = useState<string>(' ');
  const [open, setOpen] = useState(false); // expand details
  const pttKeyDown = useRef(false);

  const running = manager.running;
  const peers = manager.peersList;

  // Enumerate devices (labels appear only after mic permission is granted).
  useEffect(() => {
    navigator.mediaDevices.enumerateDevices().then((devices) => {
      setMics(devices.filter((d) => d.kind === 'audioinput'));
      setSpeakers(devices.filter((d) => d.kind === 'audiooutput'));
    }).catch(() => { /* devices unavailable */ });
  }, [running]);

  // Push-to-talk keyboard handling.
  useEffect(() => {
    if (!running) return;
    function norm(e: KeyboardEvent): string {
      return e.key === ' ' ? ' ' : e.key.length === 1 ? e.key.toLowerCase() : e.key;
    }
    function down(e: KeyboardEvent) {
      if (norm(e) !== pttKey || e.repeat || pttKeyDown.current) return;
      pttKeyDown.current = true;
      manager.setPttActive(true);
    }
    function up(e: KeyboardEvent) {
      if (norm(e) !== pttKey) return;
      pttKeyDown.current = false;
      manager.setPttActive(false);
    }
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, [running, pttKey, manager]);

  async function join() {
    setJoinError(null);
    try {
      await manager.start();
    } catch (e) {
      setJoinError(e instanceof Error ? e.message : 'Could not access microphone');
    }
  }

  const selfTalking = manager.selfTalking;
  const connectedCount = peers.filter((p) => p.connection === 'connected').length;

  return (
    <div className="border-b border-gold/20 bg-wood/70 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        {!running ? (
          <button className="btn-ghost text-xs px-3 py-1" onClick={join}>
            🎙 Join Voice
          </button>
        ) : (
          <>
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 transition-colors ${
                selfTalking ? 'bg-ember shadow-[0_0_8px_#d97b29]' : manager.muted ? 'bg-red-800' : 'bg-green-700'
              }`}
              title={manager.muted ? 'Muted' : selfTalking ? 'Speaking' : 'Voice active'}
            />
            <button
              className={`btn-ghost text-xs px-3 py-1 ${manager.muted ? 'text-red-400 border-red-900' : ''}`}
              onClick={() => manager.setMuted(!manager.muted)}
              title="Toggle mute"
            >
              {manager.muted ? '🔇 Unmute' : '🎙 Mute'}
            </button>

            <label className="flex items-center gap-1 text-xs text-parchment-dim">
              <input
                type="checkbox"
                checked={manager.pttEnabled}
                onChange={(e) => { manager.setPttEnabled(e.target.checked); if (!e.target.checked) manager.setPttActive(false); }}
              />
              Push-to-talk
            </label>
            {manager.pttEnabled && (
              <>
                <button
                  className={`btn-ghost text-xs px-3 py-1 select-none ${manager.pttActive ? '!bg-ember/30 !border-ember' : ''}`}
                  onPointerDown={() => manager.setPttActive(true)}
                  onPointerUp={() => manager.setPttActive(false)}
                  onPointerLeave={() => manager.setPttActive(false)}
                >
                  {manager.pttActive ? '🔊 Talking…' : 'Hold to Talk'}
                </button>
                <input
                  className="input-rune !w-16 !py-0.5 text-xs"
                  value={pttKey === ' ' ? 'Space' : pttKey}
                  onChange={(e) => {
                    const v = e.target.value;
                    setPttKey(v === 'Space' ? ' ' : v.slice(0, 1).toLowerCase());
                  }}
                  title="Push-to-talk key"
                />
              </>
            )}

            <button className="btn-ghost text-xs px-3 py-1 text-red-300" onClick={() => manager.stop()}>
              Leave
            </button>

            <span className="text-xs text-parchment-dim ml-auto">
              {peers.length === 0 ? 'Alone in the dark…' : `${connectedCount}/${peers.length} connected`}
            </span>
            <button className="btn-ghost text-xs px-2 py-1" onClick={() => setOpen(!open)} title="Voice settings">
              ⚙
            </button>
          </>
        )}
      </div>

      {joinError && <p className="text-xs text-red-400 mt-1">⚠ {joinError}</p>}

      {running && open && (
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <div className="panel-inset p-2 space-y-2">
            <label className="block text-xs text-parchment-dim">
              Microphone
              <select
                className="input-rune mt-1 text-xs"
                value={manager.selectedMicId}
                onChange={(e) => { manager.setMicDevice(e.target.value).catch(() => setJoinError('Mic switch failed')); }}
              >
                {mics.length === 0 && <option value="">(default)</option>}
                {mics.map((m, i) => <option key={m.deviceId} value={m.deviceId}>{m.label || `Microphone ${i + 1}`}</option>)}
              </select>
            </label>
            <label className="block text-xs text-parchment-dim">
              Speaker
              <select
                className="input-rune mt-1 text-xs"
                value={manager.selectedSpeakerId}
                onChange={(e) => { manager.setSpeakerDevice(e.target.value).catch(() => setJoinError('Speaker switch failed')); }}
              >
                <option value="">(default)</option>
                {speakers.map((s, i) => <option key={s.deviceId} value={s.deviceId}>{s.label || `Speaker ${i + 1}`}</option>)}
              </select>
            </label>
            <p className="text-[10px] text-parchment-dim/60 leading-snug">
              Voice is peer-to-peer (STUN). If a peer cannot connect, your networks may require a TURN relay —
              the Game Master can enable one later without changing anything else.
            </p>
          </div>

          <div className="panel-inset p-2 space-y-2">
            <p className="text-xs text-parchment-dim uppercase tracking-wider">At the table</p>
            {peers.length === 0 && <p className="text-xs text-parchment-dim/60 italic">No one else has joined voice yet.</p>}
            {peers.map((p) => (
              <div key={p.userId} className="flex items-center gap-2">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    p.remoteTalking ? 'bg-ember shadow-[0_0_6px_#d97b29]' :
                    p.connection === 'connected' ? 'bg-green-700' :
                    p.connection === 'failed' ? 'bg-red-700' : 'bg-gray-600'
                  }`}
                  title={p.connection}
                />
                <span className={`text-xs truncate w-24 ${p.remoteTalking ? 'text-ember' : 'text-parchment'}`}>{p.name}</span>
                <span className="text-[10px] text-parchment-dim w-14">
                  {p.remoteMuted ? '🔇 muted' : p.connection === 'connected' ? '🔊 live' : p.connection}
                </span>
                <input
                  type="range" min={0} max={1} step={0.05}
                  value={p.volume}
                  onChange={(e) => manager.setVolume(p.userId, Number(e.target.value))}
                  className="flex-1 accent-[#c9a227]"
                  title={`Volume for ${p.name}`}
                />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
