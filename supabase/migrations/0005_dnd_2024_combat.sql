-- D&D 5e (2024) combat state stored with the character sheet.
-- Token data remains the source for NPC/monster combat metadata.
alter table public.characters
  add column if not exists conditions jsonb not null default '[]'::jsonb,
  add column if not exists spell_slots jsonb not null default '[]'::jsonb,
  add column if not exists concentration jsonb,
  add column if not exists damage_resistances jsonb not null default '[]'::jsonb,
  add column if not exists damage_vulnerabilities jsonb not null default '[]'::jsonb,
  add column if not exists damage_immunities jsonb not null default '[]'::jsonb;

comment on column public.characters.conditions is 'Active D&D 2024 conditions with source and optional duration';
comment on column public.characters.spell_slots is 'Spell slot counts by spell level: [{level,max,used}]';
comment on column public.characters.concentration is 'Current concentration effect and its target/duration metadata';
