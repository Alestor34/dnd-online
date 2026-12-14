import { Routes, Route, Navigate } from 'react-router-dom';
import Landing from './pages/Landing';
import AuthPage from './pages/AuthPage';
import Dashboard from './pages/Dashboard';
import CampaignPage from './pages/CampaignPage';
import { useAuth } from './lib/authStore';

export default function App() {
  const session = useAuth((s) => s.session);
  const ready = useAuth((s) => s.ready);

  if (!ready) {
    return (
      <div className="flex h-full items-center justify-center">
        <p className="font-display text-gold animate-pulse">Kindling the candles…</p>
      </div>
    );
  }

  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/auth" element={session ? <Navigate to="/dashboard" replace /> : <AuthPage />} />
      <Route path="/dashboard" element={session ? <Dashboard /> : <Navigate to="/auth" replace />} />
      <Route path="/campaign/:id" element={session ? <CampaignPage /> : <Navigate to="/auth" replace />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
