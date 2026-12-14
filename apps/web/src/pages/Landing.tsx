import { Link } from 'react-router-dom';

const FEATURES = [
  { icon: '⚔️', title: 'Shared Tabletop', text: 'Interactive maps, tokens, fog of war and drawing — synchronized in real time for the whole party.' },
  { icon: '🎲', title: '3D Physics Dice', text: 'Real d4–d100 dice with Rapier physics, thrown on the table. Every result validated server-side.' },
  { icon: '🎙️', title: 'Voice Around the Table', text: 'Peer-to-peer WebRTC voice chat with push-to-talk and voice activity — no middleman servers.' },
  { icon: '📜', title: 'Characters & Spells', text: 'Full character sheets, inventories, spell lists and a searchable bestiary for your Game Master.' },
];

export default function Landing() {
  return (
    <div className="min-h-full flex flex-col">
      <header className="flex items-center justify-between px-6 py-4 max-w-6xl mx-auto w-full">
        <span className="font-display text-gold text-xl">D&D Online</span>
        <nav className="flex gap-3">
          <Link to="/auth" className="btn-ghost text-sm">Sign In</Link>
          <Link to="/auth?mode=register" className="btn-gold text-sm">Join the Party</Link>
        </nav>
      </header>

      <main className="flex-1 flex flex-col items-center justify-center text-center px-6 py-16 fade-in-up">
        <p className="font-fell text-parchment-dim italic mb-4">Gather round the table…</p>
        <h1 className="candle-title text-5xl md:text-7xl font-bold mb-6">D&D Online</h1>
        <p className="max-w-2xl text-lg text-parchment-dim mb-10 font-body">
          A free multiplayer virtual tabletop. Build characters, roll physics-driven 3D dice,
          explore shared maps and talk to your party — all in your browser.
        </p>
        <div className="flex gap-4">
          <Link to="/auth?mode=register" className="btn-gold text-lg px-8 py-3">Begin Your Adventure</Link>
          <Link to="/auth" className="btn-ghost text-lg px-8 py-3">Sign In</Link>
        </div>
      </main>

      <section className="max-w-6xl mx-auto w-full px-6 pb-20 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
        {FEATURES.map((f) => (
          <div key={f.title} className="panel p-6 text-left">
            <div className="text-3xl mb-3">{f.icon}</div>
            <h3 className="text-gold font-display text-lg mb-2">{f.title}</h3>
            <p className="text-parchment-dim text-sm leading-relaxed">{f.text}</p>
          </div>
        ))}
      </section>

      <footer className="text-center py-6 text-parchment-dim/60 text-sm font-fell">
        Built for adventurers, on free infrastructure. Original content only — not affiliated with Wizards of the Coast.
      </footer>
    </div>
  );
}
