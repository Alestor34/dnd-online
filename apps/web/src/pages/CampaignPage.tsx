import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useAuth } from '../lib/authStore';
import { useRoom } from '../lib/roomStore';
import { listMembers, listMyCampaigns, createInvitation, listInvitations, type CampaignMember, type Invitation } from '../lib/campaigns';
import ChatPanel from '../components/ChatPanel';
import CharactersTab from '../components/CharactersTab';
import GMPanel from '../components/GMPanel';
import VoiceBar from '../components/VoiceBar';
import RollOverlay from '../components/dice/RollOverlay';
import TabletopTab from '../components/TabletopTab';
import RulesTab from '../components/RulesTab';
import { getVoiceManager } from '../lib/voice';

export default function CampaignPage() {
  const { id } = useParams<{ id: string }>();
  const { session } = useAuth();
  const { conn, connect, disconnect, presence, myUserId, messages } = useRoom();
  const [members, setMembers] = useState<CampaignMember[]>([]);
  const [campaignName, setCampaignName] = useState('Campaign');
  const [invites, setInvites] = useState<Invitation[]>([]);
  const [isGM, setIsGM] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [tab, setTab] = useState<'chat' | 'characters' | 'tabletop' | 'rules' | 'gm'>('chat');

  const campaignId = id!;

  useEffect(() => {
    if (!id || !session) return;
    connect(id);
    listMyCampaigns(session.user.id).then((items) => {
      setCampaignName(items.find((item) => item.id === id)?.name ?? 'Campaign');
    }).catch(() => {});
    // Static campaign data (members, role, invites) via Supabase/RLS.
    listMembers(id).then((m) => {
      setMembers(m);
      const me = m.find((x) => x.user_id === session.user.id);
      setIsGM(me?.role === 'gm');
      if (me?.role === 'gm') listInvitations(id).then(setInvites).catch(() => {});
    }).catch(() => {});
    return () => disconnect();
  }, [id, session]);

  // Reflect live presence into member rows.
  const onlineIds = new Set([...presence.entries()].filter(([, p]) => p.online).map(([uid]) => uid));

  // Voice mesh follows presence: connect/disconnect peers as people come and go.
  const myName = myUserId ? (presence.get(myUserId)?.name ?? session?.user.email?.split('@')[0] ?? 'Adventurer') : '';
  const voiceManager = myUserId ? getVoiceManager(myUserId, myName) : null;
  useEffect(() => {
    if (!voiceManager?.running) return;
    voiceManager.handlePresence(
      [...presence.values()].filter((p) => p.online).map(({ userId, name }) => ({ userId, name })),
    );
  }, [voiceManager, presence]);

  async function handleInvite() {
    if (!session) return;
    try {
      const inv = await createInvitation(campaignId, session.user.id);
      setInvites((prev) => [inv, ...prev]);
    } catch { /* surfaced by list error state in production */ }
  }

  function copyCode(code: string) {
    navigator.clipboard?.writeText(code).then(() => {
      setCopied(code);
      setTimeout(() => setCopied(null), 1500);
    });
  }

  return (
    <div className="h-full flex flex-col">
      <header className="flex items-center justify-between gap-3 px-3 sm:px-4 py-3 border-b border-gold/20 bg-wood/90 backdrop-blur shrink-0">
        <div className="flex items-center gap-2 sm:gap-4 min-w-0">
          <Link to="/dashboard" className="btn-ghost text-xs px-2 sm:px-3 py-1 shrink-0">← <span className="hidden sm:inline">Dashboard</span></Link>
          <h1 className="font-display text-gold text-base sm:text-lg truncate">{campaignName}</h1>
          <span className={`text-xs px-2 py-0.5 rounded-full border ${conn === 'online' ? 'border-green-600/50 text-green-400' : conn === 'connecting' ? 'border-ember/50 text-ember animate-pulse' : 'border-burgundy-bright/50 text-burgundy-bright'}`}>
            {conn === 'online' ? '● Connected' : conn === 'connecting' ? '◌ Connecting…' : '○ Offline — reconnecting'}
          </span>
        </div>
        <div className="hidden sm:block text-sm text-parchment-dim font-fell italic shrink-0">
          {onlineIds.size} here now · {messages.length} messages
        </div>
      </header>

      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Sidebar: members + GM invite management */}
        <aside className="w-56 lg:w-64 shrink-0 border-r border-gold/15 bg-wood/50 p-4 overflow-y-auto hidden lg:block">
          <h2 className="font-display text-gold text-sm mb-3">Party</h2>
          <ul className="space-y-2">
            {members.map((m) => (
              <li key={m.user_id} className="flex items-center gap-2 text-sm">
                <span className={`w-2 h-2 rounded-full ${onlineIds.has(m.user_id) ? 'bg-green-500' : 'bg-parchment-dim/30'}`} />
                <span className={m.user_id === myUserId ? 'text-gold' : 'text-parchment'}>
                  {m.profile?.display_name ?? 'Adventurer'}
                </span>
                {m.role === 'gm' && <span className="text-[10px] text-ember border border-ember/40 rounded px-1">GM</span>}
              </li>
            ))}
          </ul>

          {isGM && (
            <div className="mt-6">
              <div className="flex items-center justify-between mb-2">
                <h2 className="font-display text-gold text-sm">Invitations</h2>
                <button className="btn-gold text-xs px-2 py-1" onClick={handleInvite}>+ Create</button>
              </div>
              {invites.length === 0 && <p className="text-parchment-dim/60 text-xs font-fell italic">No access codes yet.</p>}
              <ul className="space-y-1">
                {invites.map((inv) => (
                  <li key={inv.id} className="panel-inset px-2 py-1.5 text-xs flex items-center justify-between gap-2">
                    <code className="text-gold-bright tracking-wider">{inv.code}</code>
                    <button className="text-parchment-dim hover:text-gold" onClick={() => copyCode(inv.code)}>
                      {copied === inv.code ? '✓' : 'copy'}
                    </button>
                  </li>
                ))}
              </ul>
              <p className="text-parchment-dim/50 text-[10px] mt-2">Share a code — players enter it on the dashboard. Expires in 7 days.</p>
            </div>
          )}
        </aside>

        {/* Main: guided campaign workspace */}
        <main className="flex-1 min-w-0 flex flex-col">
          {myUserId && <VoiceBar myId={myUserId} myName={myName} />}
          <div className="flex border-b border-gold/20 bg-wood/60 shrink-0 overflow-x-auto">
            {(['chat', 'characters', 'tabletop', 'rules', ...(isGM ? (['gm'] as const) : ([] as const))] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`px-3 sm:px-4 py-3 text-xs sm:text-sm whitespace-nowrap font-display transition-colors ${tab === t ? (t === 'gm' ? 'text-ember border-b-2 border-ember' : 'text-gold border-b-2 border-gold') : 'text-parchment-dim hover:text-parchment'}`}
              >
                {t === 'chat' ? '💬 Chat' : t === 'characters' ? '📜 Characters' : t === 'tabletop' ? '🗺 Tabletop' : t === 'rules' ? '📖 Rules' : '🛡️ DM Panel'}
              </button>
            ))}
          </div>
          <div className="lg:hidden flex items-center justify-between gap-2 px-3 py-2 bg-wood/35 border-b border-gold/10 text-[11px] text-parchment-dim">
            <span>Party: {members.length}</span>
            <span>{onlineIds.size} online</span>
            <span>{isGM ? 'Game Master' : 'Player'}</span>
          </div>
          <div className="flex-1 min-h-0 flex flex-col overflow-y-auto">
            {tab === 'chat' ? <ChatPanel /> : tab === 'tabletop' && session ? (
              <TabletopTab campaignId={campaignId} userId={session.user.id} isGM={isGM} />
            ) : tab === 'rules' ? (
              <RulesTab />
            ) : tab === 'gm' && isGM && session ? (
              <GMPanel campaignId={campaignId} userId={session.user.id} playerName={myName || 'DM'} />
            ) : session ? (
              <CharactersTab campaignId={campaignId} userId={session.user.id} isGM={isGM} />
            ) : null}
          </div>
          <nav className="lg:hidden grid border-t border-gold/20 bg-wood/95 shrink-0" style={{ gridTemplateColumns: `repeat(${isGM ? 5 : 4}, minmax(0, 1fr))` }}>
            {(['chat', 'characters', 'tabletop', 'rules', ...(isGM ? (['gm'] as const) : ([] as const))] as const).map((t) => (
              <button key={t} onClick={() => setTab(t)} className={`py-3 text-xs font-display ${tab === t ? 'text-gold bg-gold/10' : 'text-parchment-dim'}`}>
                {t === 'chat' ? '💬 Chat' : t === 'characters' ? '📜 Characters' : t === 'tabletop' ? '🗺 Table' : t === 'rules' ? '📖 Rules' : '🛡 DM'}
              </button>
            ))}
          </nav>
        </main>
      </div>

      {/* 3D dice tray: appears whenever a live roll lands */}
      <RollOverlay />
    </div>
  );
}
