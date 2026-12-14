import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/authStore';
import { listMyCampaigns, createCampaign, joinByCode, type CampaignWithRole } from '../lib/campaigns';

export default function Dashboard() {
  const { session, signOut } = useAuth();
  const navigate = useNavigate();
  const [campaigns, setCampaigns] = useState<CampaignWithRole[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!session) return;
    listMyCampaigns(session.user.id)
      .then(setCampaigns)
      .catch((e) => setError(e instanceof Error ? e.message : 'Failed to load campaigns'))
      .finally(() => setLoading(false));
  }, [session]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !newName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await createCampaign(newName.trim(), newDesc.trim(), session.user.id);
      const list = await listMyCampaigns(session.user.id);
      setCampaigns(list);
      setShowCreate(false);
      setNewName('');
      setNewDesc('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create campaign');
    } finally {
      setBusy(false);
    }
  }

  async function handleJoin(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !joinCode.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await joinByCode(joinCode);
      const list = await listMyCampaigns(session.user.id);
      setCampaigns(list);
      setJoinCode('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to join campaign');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-full max-w-5xl mx-auto px-6 py-8">
      <header className="flex items-center justify-between mb-10">
        <h1 className="font-display text-gold text-3xl">D&D Online</h1>
        <div className="flex items-center gap-4">
          <span className="text-parchment-dim text-sm font-fell italic">
            {session?.user.user_metadata?.display_name || session?.user.email}
          </span>
          <button className="btn-ghost text-sm" onClick={() => { signOut(); navigate('/'); }}>Sign Out</button>
        </div>
      </header>

      <div className="flex items-center justify-between mb-6">
        <h2 className="font-display text-parchment text-xl">Your Campaigns</h2>
        <button className="btn-gold text-sm" onClick={() => setShowCreate((v) => !v)}>
          {showCreate ? 'Cancel' : '+ New Campaign'}
        </button>
      </div>

      {error && <div className="panel p-3 mb-4 text-burgundy-bright text-sm">{error}</div>}

      {showCreate && (
        <form onSubmit={handleCreate} className="panel p-5 mb-6 space-y-3 fade-in-up">
          <h3 className="font-display text-gold">Found a New Campaign</h3>
          <input className="input-rune" placeholder="Campaign name" value={newName} onChange={(e) => setNewName(e.target.value)} required maxLength={80} />
          <input className="input-rune" placeholder="Short description (optional)" value={newDesc} onChange={(e) => setNewDesc(e.target.value)} maxLength={300} />
          <button className="btn-gold" disabled={busy}>{busy ? '…' : 'Create Campaign'}</button>
        </form>
      )}

      <form onSubmit={handleJoin} className="panel p-5 mb-8 flex gap-3 items-center">
        <input
          className="input-rune flex-1"
          placeholder="Enter an access code to join a campaign…"
          value={joinCode}
          onChange={(e) => setJoinCode(e.target.value)}
          maxLength={32}
        />
        <button className="btn-ghost shrink-0" disabled={busy || !joinCode.trim()}>Join</button>
      </form>

      {loading ? (
        <p className="text-parchment-dim font-fell italic animate-pulse">Consulting the ledgers…</p>
      ) : campaigns.length === 0 ? (
        <div className="panel p-10 text-center">
          <p className="text-parchment-dim font-fell text-lg mb-2">No campaigns yet.</p>
          <p className="text-parchment-dim/70 text-sm">Create one to begin your adventure, or join with an access code from your Game Master.</p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {campaigns.map((c) => (
            <Link key={c.id} to={`/campaign/${c.id}`} className="panel p-5 block hover:border-gold transition-colors">
              <div className="flex items-start justify-between">
                <h3 className="font-display text-gold text-lg">{c.name}</h3>
                <span className={`text-xs px-2 py-0.5 rounded border ${c.my_role === 'gm' ? 'border-ember/50 text-ember' : 'border-arcane/50 text-arcane-bright'}`}>
                  {c.my_role === 'gm' ? 'Game Master' : 'Player'}
                </span>
              </div>
              {c.description && <p className="text-parchment-dim text-sm mt-2">{c.description}</p>}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
