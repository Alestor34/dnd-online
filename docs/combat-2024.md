# D&D 5e (2024) Combat

The encounter engine runs combat mutations on the CampaignRoom server. The browser sends intent commands; it does not submit authoritative HP, attack totals, initiative order, or combat state.

## Included mechanics

- Initiative order and turn/round progression.
- Action and Bonus Action usage, movement budget, and per-round reactions; Dash, Disengage, and Dodge actions.
- Grid pathfinding around GM-placed blocked cells; occupied squares and blocked corners prevent movement.
- Opportunity attacks when a hostile combatant leaves a creature's reach, subject to reaction availability and incapacitating conditions.
- Weapon attacks with the supported tabletop weapon set, attack rolls, critical hits, AC, temporary HP, and damage type defenses.
- Conditions with duration, turn-end saving throws, action restrictions, and movement/attack modifiers. Exhaustion uses levels 1-6, reduces Speed by 5 feet per level, and applies a -2 per level penalty to d20 tests; a Long Rest reduces exhaustion by one level.
- Spell-slot tracking, a small server-defined spell set, concentration replacement, and concentration checks after damage.
- 3D projectile and impact animations driven by server combat events.

## Supported weapon and spell subset

Weapons: Longsword, Battleaxe, Dagger, Shortsword.

Cantrips: Fire Bolt, Ray of Frost, Eldritch Blast.

Leveled spells: Magic Missile, Guiding Bolt, Cure Wounds, Hold Person, Shield of Faith.

This is an intentionally bounded implementation, not the complete 2024 Player's Handbook spell, weapon mastery, condition, monster, or class feature catalog. Spell slots are configured on the character sheet and are not auto-derived from class progression yet. Shield of Faith is currently self-targeted. Magic Missile currently resolves its darts against one selected target. Opportunity attacks use a simple default weapon profile for NPC/monster tokens unless their metadata is extended.

## Database migration

Apply `supabase/migrations/0005_dnd_2024_combat.sql` before deploying this branch. It adds character condition, spell-slot, concentration, and damage-defense columns. The worker uses the existing Supabase service-role access pattern after rechecking campaign membership and role.

## Verification

From the repository root:

```sh
npm ci
npm run build:web
npm run check --workspace=apps/server
npm run test --workspace=apps/server
```

The unit tests cover the pure rules helpers. Live multi-user combat, Supabase migration application, and 3D browser interaction still need an end-to-end staging campaign test.
