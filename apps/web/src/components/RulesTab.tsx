const sections = [
  { title: 'The basic roll', body: 'When an action is uncertain, roll a d20 + the relevant ability modifier. The GM sets a Difficulty Class (DC): 5 very easy, 10 easy, 15 moderate, 20 hard, 25 very hard, 30 nearly impossible. Meet or beat the DC to succeed.' },
  { title: 'Ability modifiers', body: 'Strength handles force, Dexterity agility, Constitution endurance, Intelligence reasoning, Wisdom awareness and Charisma influence. Modifier = floor((score − 10) ÷ 2).' },
  { title: 'Proficiency', body: 'At level 1–4 the proficiency bonus is +2; it rises to +3 at levels 5–8, +4 at 9–12, +5 at 13–16 and +6 at 17–20. Add it only when proficient in the relevant skill, tool, weapon or saving throw.' },
  { title: 'Advantage & disadvantage', body: 'Roll two d20s. Advantage keeps the higher; disadvantage keeps the lower. Multiple sources do not stack. If both apply, they cancel and you roll one d20.' },
  { title: 'Combat round', body: 'Combat proceeds in initiative order. On your turn you normally have movement and one action; some features grant a bonus action. You can usually use your reaction outside your turn when a rule allows it.' },
  { title: 'Attacks & Armor Class', body: 'An attack roll is d20 + the appropriate attack modifier. It hits when the total equals or exceeds the target’s Armor Class (AC). A natural 20 is a critical hit; a natural 1 misses on attack rolls.' },
  { title: 'Damage & hit points', body: 'Roll the weapon or effect’s damage dice and add the relevant modifier when the rule says so. Damage reduces current HP; healing restores HP up to the maximum. Temporary HP is tracked separately.' },
  { title: 'Saving throws', body: 'A saving throw is a d20 plus the modifier for the ability named by the effect, adding proficiency only if the character is proficient in that save. The effect provides the DC and describes success or failure.' },
  { title: 'Movement & the grid', body: 'On this tabletop, one square represents 5 feet by default. A token’s speed determines how far it can move on its turn. The GM controls NPC and monster tokens; players move only their own character tokens.' },
  { title: 'Short & long rests', body: 'During a short rest, eligible characters can spend Hit Dice to regain HP. A long rest normally restores all lost HP and up to half of the character’s total Hit Dice; class features and campaign rules may add details.' },
  { title: 'Death saves', body: 'At 0 HP, a character who is not killed outright starts making death saving throws at the start of their turns: 10 or higher is a success, 9 or lower is a failure. Three successes stabilize; three failures mean the character dies. A natural 20 restores 1 HP; a natural 1 counts as two failures.' },
];

export default function RulesTab() {
  return (
    <div className="p-3 sm:p-5 max-w-4xl mx-auto w-full space-y-3">
      <div>
        <h2 className="font-display text-gold text-lg">Rules at the Table</h2>
        <p className="text-xs text-parchment-dim mt-1">A quick reference for the core D&D 5e-style rules used during play. The GM resolves edge cases and campaign-specific rulings.</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {sections.map((section, index) => (
          <article key={section.title} className="panel-inset p-3">
            <div className="flex items-center gap-2 mb-1">
              <span className="text-[10px] text-ember font-display">{String(index + 1).padStart(2, '0')}</span>
              <h3 className="font-display text-gold text-sm">{section.title}</h3>
            </div>
            <p className="text-xs text-parchment-dim leading-relaxed">{section.body}</p>
          </article>
        ))}
      </div>
      <div className="panel p-3">
        <h3 className="font-display text-gold text-sm mb-2">Who controls what?</h3>
        <div className="grid gap-3 sm:grid-cols-2 text-xs">
          <div><p className="text-gold-bright font-display mb-1">Game Master</p><p className="text-parchment-dim leading-relaxed">Controls NPCs and monsters, updates combat and initiative, reveals the map, and makes rulings on DCs and special situations.</p></div>
          <div><p className="text-gold-bright font-display mb-1">Players</p><p className="text-parchment-dim leading-relaxed">Edit their own character sheets, roll checks for characters they own, and move only their own player-character tokens.</p></div>
        </div>
        <p className="text-[10px] text-parchment-dim/70 mt-2">The campaign server checks these permissions; hiding a button in the interface is not the security boundary.</p>
      </div>
      <div className="panel p-3">
        <h3 className="font-display text-gold text-sm mb-1">Common dice notation</h3>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          <div><code className="text-gold-bright">1d20+3</code><p className="text-parchment-dim">One d20, +3</p></div>
          <div><code className="text-gold-bright">2d6+2</code><p className="text-parchment-dim">Two d6, +2</p></div>
          <div><code className="text-gold-bright">4d6kh3</code><p className="text-parchment-dim">Keep highest 3</p></div>
          <div><code className="text-gold-bright">2d20kl1</code><p className="text-parchment-dim">Keep lowest 1</p></div>
        </div>
      </div>
    </div>
  );
}
