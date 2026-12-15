# D&D Online — Multiplayer Virtual Tabletop

A free, browser-based multiplayer Dungeons & Dragons virtual tabletop:
shared maps with fog of war, physics-driven 3D dice whose physical top faces determine
results, peer-to-peer voice chat, ready-to-play character archetypes, character sheets,
GM tools and real-time chat.

> Original content only. Not affiliated with or endorsed by Wizards of the Coast.

## Architecture (100% free tier)

| Layer | Technology | Free-tier basis |
|---|---|---|
| Frontend | React + TypeScript + Vite + Tailwind + Three.js/Rapier | Cloudflare Pages (free) |
| API + real-time | Cloudflare Worker + Durable Object (`CampaignRoom`, SQLite backend) | Workers Free: 100k req/day; DO on free plan |
| Auth + persistent DB | Supabase (PostgreSQL, Auth, Storage, RLS) | Free: 2 projects, 500 MB DB, 50k MAU |
| Voice | WebRTC mesh (STUN only initially) | Browser-native; TURN addable later |

Game-state flow: clients → Durable Object (membership checks, basic dice-result
validation, rate limits and persistence) → broadcast to all campaign members. Durable data lives in Supabase
with Row Level Security; GM-only tables (`gm_notes`) have no player-accessible policies.

See `docs/ARCHITECTURE.md` for the full design.

## Repository layout

```
apps/
  web/       React frontend (Vite + Tailwind v4 + R3F + Rapier)
  server/    Cloudflare Worker + CampaignRoom Durable Object
supabase/
  migrations/ 0001_init.sql — full schema + RLS policies
```

## Local development

```bash
npm install                 # installs both workspaces

# 1. Supabase: create a free project, run supabase/migrations/0001_init.sql
#    in the SQL editor. Enable Email auth. Copy the URL + anon key.

# 2. Frontend env
cp .env.example apps/web/.env.local   # fill in VITE_SUPABASE_URL etc.

# 3. Backend secrets
cd apps/server && cp .dev.vars.example .dev.vars   # fill in
npx wrangler dev              # http://localhost:8787

# 4. Frontend
npm run dev:web               # http://localhost:5173
```

## Deployment

1. **GitHub** — push this repository.
2. **Cloudflare Pages** — connect the repo; build command `npm run build:web`,
   output directory `apps/web/dist`; set the `VITE_*` environment variables.
3. **Cloudflare Worker** — `cd apps/server && npx wrangler deploy`, then set
   secrets: `wrangler secret put SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
   `ALLOWED_ORIGIN`.
4. **Supabase** — run the migration, set the site URL + redirect URLs for auth
   to the Pages domain.

## Status

Phase 1 (architecture) — in progress. See the commit history and
`docs/ARCHITECTURE.md` for the phase plan.
