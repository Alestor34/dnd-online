-- ============================================================================
-- D&D Online - initial schema (0001_init.sql)
-- Apply via Supabase SQL editor or `supabase db push`.
-- Security model: Row Level Security on every table.
--   * Users may only see/modify rows for campaigns they belong to.
--   * GM-only data (private notes, GM rolls) is filtered via role checks.
--   * Service-role writes from the Cloudflare Worker bypass RLS by design
--     (the Worker verifies membership before any write).
-- ============================================================================

create extension if not exists "pgcrypto";

-- ---------- profiles (mirrors auth.users) ----------
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Adventurer',
  avatar_url text,
  bio text default '',
  online boolean not null default false,
  last_seen timestamptz not null default now(),
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1)));
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- campaigns ----------
create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,               -- used in invite links / access codes
  name text not null,
  description text default '',
  gm_id uuid not null references public.profiles(id),
  settings jsonb not null default '{}'::jsonb,   -- ambient audio, default map, etc.
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.campaigns enable row level security;

-- ---------- campaign members ----------
create table public.campaign_members (
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null check (role in ('gm', 'player')),
  character_id uuid,                        -- FK added after characters table
  joined_at timestamptz not null default now(),
  primary key (campaign_id, user_id)
);
alter table public.campaign_members enable row level security;

-- Helper: is the current user a member of this campaign?
create or replace function public.is_campaign_member(cid uuid)
returns boolean language sql security definer stable set search_path = public as $$
  select exists (
    select 1 from public.campaign_members
    where campaign_id = cid and user_id = auth.uid()
  );
$$;

create or replace function public.is_campaign_gm(cid uuid)
returns boolean language sql security definer stable set search_path = public as $$
  select exists (
    select 1 from public.campaign_members
    where campaign_id = cid and user_id = auth.uid() and role = 'gm'
  );
$$;

-- ---------- invitations ----------
create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  code text unique not null default encode(gen_random_bytes(6), 'hex'),  -- short access code
  invited_email text,
  created_by uuid not null references public.profiles(id),
  expires_at timestamptz not null default now() + interval '7 days',
  max_uses int not null default 10,
  uses int not null default 0,
  created_at timestamptz not null default now()
);
alter table public.invitations enable row level security;

-- ---------- characters ----------
create table public.characters (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  owner_id uuid not null references public.profiles(id) on delete cascade,
  name text not null,
  portrait_url text,
  race text default '',
  cls text default '',
  background text default '',
  alignment text default '',
  level int not null default 1 check (level between 1 and 20),
  stats jsonb not null default '{"str":10,"dex":10,"con":10,"int":10,"wis":10,"cha":10}'::jsonb,
  hit_points jsonb not null default '{"current":10,"max":10,"temp":0}'::jsonb,
  armor_class int not null default 10,
  speed int not null default 30,
  skills jsonb not null default '[]'::jsonb,
  spells jsonb not null default '[]'::jsonb,
  equipment jsonb not null default '[]'::jsonb,   -- weapons/armor/gear w/ quantities
  biography text default '',
  history jsonb not null default '[]'::jsonb,     -- progression log entries
  is_private boolean not null default false,      -- private to owner unless shared
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.characters enable row level security;

alter table public.campaign_members
  add constraint fk_member_character foreign key (character_id)
  references public.characters(id) on delete set null;

-- ---------- maps ----------
create table public.maps (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  name text not null default 'Battle Map',
  image_path text not null,               -- storage object path
  grid_size int not null default 5,       -- pixels per square reference
  cells_wide int not null default 30,
  cells_high int not null default 20,
  is_active boolean not null default false,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now()
);
alter table public.maps enable row level security;

-- ---------- tokens (persistent character/npc markers on maps) ----------
create table public.tokens (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  map_id uuid not null references public.maps(id) on delete cascade,
  character_id uuid references public.characters(id) on delete set null,
  name text not null,
  kind text not null default 'pc' check (kind in ('pc', 'npc', 'monster')),
  x numeric not null default 0,
  y numeric not null default 0,
  size int not null default 1,
  color text not null default '#c9a227',
  image_path text,
  data jsonb not null default '{}'::jsonb,   -- hp, ac, conditions snapshot
  created_at timestamptz not null default now()
);
alter table public.tokens enable row level security;

-- ---------- fog of war (revealed cells, GM-controlled) ----------
create table public.fog_reveals (
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  map_id uuid not null references public.maps(id) on delete cascade,
  revealed jsonb not null default '[]'::jsonb,  -- run-length encoded cell list
  updated_at timestamptz not null default now(),
  primary key (campaign_id, map_id)
);
alter table public.fog_reveals enable row level security;

-- ---------- chat messages (durable history; DO holds recent cache) ----------
create table public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  from_id uuid not null references public.profiles(id),
  type text not null check (type in ('chat.public', 'chat.private', 'dice.roll', 'system', 'gm.announcement')),
  to_id uuid,                                   -- for private messages
  payload jsonb not null,
  created_at timestamptz not null default now()
);
create index on public.chat_messages (campaign_id, created_at desc);
alter table public.chat_messages enable row level security;

-- ---------- dice roll history ----------
create table public.dice_rolls (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  roller_id uuid not null references public.profiles(id),
  expression text not null,
  result jsonb not null,        -- full DiceRollResult
  created_at timestamptz not null default now()
);
create index on public.dice_rolls (campaign_id, created_at desc);
alter table public.dice_rolls enable row level security;

-- ---------- combat encounters ----------
create table public.encounters (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  name text not null default 'Encounter',
  round int not null default 0,
  active boolean not null default false,
  initiative_order jsonb not null default '[]'::jsonb,  -- [{tokenId, groupRoll, bonus}]
  current_turn int not null default 0,
  history jsonb not null default '[]'::jsonb,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now()
);
alter table public.encounters enable row level security;

-- ---------- GM private notes (never visible to players) ----------
create table public.gm_notes (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  author_id uuid not null references public.profiles(id),
  title text not null default 'Note',
  body text not null default '',
  pinned boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.gm_notes enable row level security;

-- ---------- reference content (spells/items/bestiary - original or CC content) ----------
create table public.spells_ref (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid,                        -- null = global library
  name text not null,
  level int not null default 0,
  school text not null default '',
  casting_time text not null default '1 action',
  range_text text not null default '',
  components text not null default '',
  duration text not null default '',
  description text not null default '',
  is_custom boolean not null default false,
  created_by uuid references public.profiles(id)
);
alter table public.spells_ref enable row level security;

create table public.items_ref (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid,
  name text not null,
  kind text not null check (kind in ('weapon','armor','tool','consumable','magic','gear')),
  data jsonb not null default '{}'::jsonb,  -- dmg, ac bonus, weight, price, effects
  description text not null default '',
  is_custom boolean not null default false,
  created_by uuid references public.profiles(id)
);
alter table public.items_ref enable row level security;

create table public.creatures_ref (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid,
  name text not null,
  size text not null default 'Medium',
  creature_type text not null default 'beast',
  challenge text not null default '0',
  stats jsonb not null default '{}'::jsonb,  -- str/dex/con/int/wis/cha, hp, ac, speed
  actions jsonb not null default '[]'::jsonb,
  senses text not null default '',
  languages text not null default '',
  description text not null default '',
  is_custom boolean not null default false,
  created_by uuid references public.profiles(id)
);
alter table public.creatures_ref enable row level security;

-- ============================================================================
-- ROW LEVEL SECURITY POLICIES
-- ============================================================================

-- profiles: everyone authenticated can see basic profiles; only you edit yours.
create policy "profiles readable" on public.profiles for select to authenticated using (true);
create policy "profiles update own" on public.profiles for update to authenticated using (auth.uid() = id);

-- campaigns: members can read; GM can update; creator can insert.
create policy "campaigns select" on public.campaigns for select to authenticated
  using (public.is_campaign_member(id) or gm_id = auth.uid());
create policy "campaigns insert" on public.campaigns for insert to authenticated
  with check (gm_id = auth.uid());
create policy "campaigns update" on public.campaigns for update to authenticated
  using (gm_id = auth.uid());

-- members: you see your own membership rows and rows of campaigns you're in.
create policy "members select" on public.campaign_members for select to authenticated
  using (user_id = auth.uid() or public.is_campaign_member(campaign_id));
create policy "members insert self" on public.campaign_members for insert to authenticated
  with check (user_id = auth.uid());
create policy "members gm manage" on public.campaign_members for all to authenticated
  using (public.is_campaign_gm(campaign_id));

-- invitations: GM manages; any authenticated user can read a code to join
-- (join flow goes through an RPC that validates the code server-side).
create policy "invitations gm" on public.invitations for all to authenticated
  using (created_by = auth.uid() or public.is_campaign_gm(campaign_id));

-- characters: owner full control; campaign members can read non-private ones.
create policy "characters select" on public.characters for select to authenticated
  using (owner_id = auth.uid() or (public.is_campaign_member(campaign_id) and not is_private));
create policy "characters insert" on public.characters for insert to authenticated
  with check (owner_id = auth.uid() and public.is_campaign_member(campaign_id));
create policy "characters update" on public.characters for update to authenticated
  using (owner_id = auth.uid() or public.is_campaign_gm(campaign_id));
create policy "characters delete" on public.characters for delete to authenticated
  using (owner_id = auth.uid());

-- maps/tokens/fog: members read; GM full control (players write only their own token positions through the Worker).
create policy "maps select" on public.maps for select to authenticated using (public.is_campaign_member(campaign_id));
create policy "maps gm" on public.maps for all to authenticated using (public.is_campaign_gm(campaign_id));
create policy "tokens select" on public.tokens for select to authenticated using (public.is_campaign_member(campaign_id));
create policy "tokens gm" on public.tokens for all to authenticated using (public.is_campaign_gm(campaign_id));
create policy "fog select" on public.fog_reveals for select to authenticated using (public.is_campaign_member(campaign_id));
create policy "fog gm" on public.fog_reveals for all to authenticated using (public.is_campaign_gm(campaign_id));

-- chat & dice: members read; members insert their own messages.
create policy "chat select" on public.chat_messages for select to authenticated
  using (public.is_campaign_member(campaign_id)
         and (type <> 'chat.private' or from_id = auth.uid() or to_id = auth.uid()));
create policy "chat insert" on public.chat_messages for insert to authenticated
  with check (from_id = auth.uid() and public.is_campaign_member(campaign_id));

create policy "dice select" on public.dice_rolls for select to authenticated using (public.is_campaign_member(campaign_id));
create policy "dice insert" on public.dice_rolls for insert to authenticated
  with check (roller_id = auth.uid() and public.is_campaign_member(campaign_id));

-- encounters: GM full; members read.
create policy "encounters select" on public.encounters for select to authenticated using (public.is_campaign_member(campaign_id));
create policy "encounters gm" on public.encounters for all to authenticated using (public.is_campaign_gm(campaign_id));

-- gm_notes: GM ONLY. Players never see these rows (no select policy for them).
create policy "gm_notes gm only" on public.gm_notes for all to authenticated
  using (public.is_campaign_gm(campaign_id)) with check (public.is_campaign_gm(campaign_id));

-- reference libraries: global rows readable by all authenticated; custom rows per campaign.
create policy "spells read" on public.spells_ref for select to authenticated
  using (campaign_id is null or public.is_campaign_member(campaign_id));
create policy "spells write" on public.spells_ref for insert to authenticated
  with check ((campaign_id is null and created_by = auth.uid()) or (public.is_campaign_gm(campaign_id)));
create policy "spells gm" on public.spells_ref for update to authenticated
  using (public.is_campaign_gm(campaign_id));
create policy "spells gm delete" on public.spells_ref for delete to authenticated
  using (public.is_campaign_gm(campaign_id));

create policy "items read" on public.items_ref for select to authenticated
  using (campaign_id is null or public.is_campaign_member(campaign_id));
create policy "items write" on public.items_ref for insert to authenticated
  with check ((campaign_id is null and created_by = auth.uid()) or public.is_campaign_gm(campaign_id));
create policy "items gm" on public.items_ref for update to authenticated using (public.is_campaign_gm(campaign_id));
create policy "items gm delete" on public.items_ref for delete to authenticated using (public.is_campaign_gm(campaign_id));

create policy "creatures read" on public.creatures_ref for select to authenticated
  using (campaign_id is null or public.is_campaign_member(campaign_id));
create policy "creatures write" on public.creatures_ref for insert to authenticated
  with check ((campaign_id is null and created_by = auth.uid()) or public.is_campaign_gm(campaign_id));
create policy "creatures gm" on public.creatures_ref for update to authenticated using (public.is_campaign_gm(campaign_id));
create policy "creatures gm delete" on public.creatures_ref for delete to authenticated using (public.is_campaign_gm(campaign_id));

-- ---------- join-by-code RPC (validates code + expiry without exposing all codes) ----------
create or replace function public.join_campaign_by_code(p_code text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_campaign uuid;
  v_exp timestamptz;
  v_uses int;
  v_max int;
begin
  select campaign_id, expires_at, uses, max_uses into v_campaign, v_exp, v_uses, v_max
  from public.invitations where code = p_code for update;

  if v_campaign is null then raise exception 'Invalid invitation code'; end if;
  if v_exp < now() then raise exception 'Invitation has expired'; end if;
  if v_uses >= v_max then raise exception 'Invitation usage limit reached'; end if;

  insert into public.campaign_members (campaign_id, user_id, role)
  values (v_campaign, auth.uid(), 'player')
  on conflict (campaign_id, user_id) do nothing;

  update public.invitations set uses = uses + 1 where code = p_code;
  return v_campaign;
end $$;
