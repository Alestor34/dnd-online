# Architecture

## Principles

1. **Zero mandatory cost.** Everything runs on Cloudflare Workers Free
   (100k req/day; Durable Objects now included on the free plan with SQLite
   storage), Cloudflare Pages, and Supabase Free (2 projects, 500 MB DB,
   50k MAU, 1 GB storage, 5 GB egress; free projects pause after ~1 week of
   inactivity — the app includes a keep-alive ping strategy note below).
2. **Server authority.** Dice results are computed only inside the Durable
   Object using WebCrypto. Clients animate visually and reconcile to the
   authoritative value. Membership is re-verified against Supabase on every
   WebSocket connect; GM-only actions are role-checked server-side.
3. **Bandwidth frugality.** 3D rendering is 100% client-side. The socket
   carries small JSON deltas (token moves, fog reveals, chat, dice). Heavy
   assets (map images, portraits) go to Supabase Storage, not through the Worker.
4. **TURN-ready voice.** WebRTC mesh with STUN (Google public STUN). The
   signaling channel (`voice.signal` messages) is generic, so adding TURN
   later only changes the ICE server config in one place (`src/lib/voice.ts`).

## Components

### Frontend (`apps/web`)
- React 18 + TypeScript + Vite + Tailwind CSS v4.
- Three.js via @react-three/fiber; @react-three/rapier for dice physics.
- zustand for client state; supabase-js for auth + database (RLS-protected).
- `GameSocket` (src/lib/socket.ts): WebSocket client with exponential-backoff
  reconnection and message queuing while offline.

### Backend (`apps/server`)
- **Worker** (`src/index.ts`): CORS, health check, routing `/room/:id`
  upgrades into the Durable Object, `/api/roll` HTTP fallback with per-IP
  rate limiting.
- **CampaignRoom DO** (`src/campaign-room.ts`): one instance per campaign.
  - Hibernation-API WebSocket handling (scales to free-tier duration limits).
  - JWT verification via Supabase `/auth/v1/user`, membership check via
    `campaign_members` (service role) before accept.
  - SQLite tables: `messages` (recent chat/roll history, 200 kept),
    `game_state` (token/fog/combat snapshots), `rate_limits`.
  - Message types: `chat.send`, `dice.roll`, `token.move`, `fog.reveal`
    (GM-only), `combat.update` (GM-only), `voice.signal`, `voice.state`.
  - Per-client token-bucket rate limit: 40 msgs / 5 s.

### Database (`supabase/migrations/`)\nApply migrations 0001 through 0004 in numerical order. Migration 0004 adds a\nsmall security-definer RPC so players can select their own active character\nwithout gaining permission to edit their campaign role.
Tables: profiles, campaigns, campaign_members, invitations, characters,
maps, tokens, fog_reveals, chat_messages, dice_rolls, encounters, gm_notes,
spells_ref, items_ref, creatures_ref. RLS enabled everywhere; helper functions
`is_campaign_member` / `is_campaign_gm` (security definer) back the policies.
`gm_notes` has GM-only policies — players receive zero rows. `join_campaign_by_code`
RPC validates invite codes/expiry/usage without exposing them.

### Voice
Mesh topology (N-1 upload per peer) is right-sized for 4–6 players:
- Offers/answers/ICE relayed through `voice.signal` via the DO.
- Per-peer volume, mic selection, push-to-talk, activity detection via
  `AnalyserNode` RMS, all client-side.
- STUN: `stun:stun.l.google.com:19302` (public, free). Limitation: symmetric-NAT
  peers may fail; TURN can be added later via `iceServers` config only.

## Dice synchronization model

1. Client sends `{type:'dice.roll', payload:{expression}}`.
2. DO parses/validates, rolls with `crypto.getRandomValues`, broadcasts
   `dice.roll` with the authoritative `DiceRollResult` to everyone (including roller).
3. Each client spawns 3D dice (Rapier physics) and throws them; when bodies
   sleep, the top faces are reconciled to the authoritative values with a
   short visual settle so animation matches the announced result.
4. Roll is persisted to `dice_rolls` and appears in the activity log with the roller's name.

## Free-tier risk notes

- Supabase free projects pause after 7 days inactivity → document/automate a
  weekly keep-alive (e.g., GitHub Action cron ping or scheduled Worker fetch).
- DO free compute 13k GB-s/day is ample for 4–6 player rooms with hibernation.
- Workers Free 100k req/day: WebSocket messages to a DO count as requests —
  token moves are batched/throttled client-side (≤10/s per token).

## Phase plan

1. **Architecture** (this commit): monorepo, schema+RLS, Worker+DO skeleton, themed frontend shell.
2. **Auth & campaigns**: profiles, campaign CRUD, invite codes/join flow, dashboard.
3. **Multiplayer**: lobby, presence, shared state sync, reconnection.
4. **Characters**: creation wizard, sheets, inventory, autosave.
5. **Voice**: WebRTC mesh UI, mic controls, PTT, activity indicators.
6. **3D dice**: geometry (d4–d100), Rapier throw, reconciliation, skins/sounds.
7. **Tabletop**: map upload, grid, tokens, pan/zoom, fog of war, drawing, pings, rulers.
8. **GM tools**: combat manager, initiative, HP/conditions, private notes, NPCs, bestiary UI.
9. **Polish & deploy**: responsive pass, security review, testing, Pages/Worker/Supabase deploy.
