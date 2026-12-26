# Enemy AI data and Hoolay behavior model

## Source data

The enemy skill database is generated from the pinned Dimbreath game-data revision recorded in
`packages/data/src/generated/enemySkills.json`. The build preserves 64-bit `Hash` integers as
decimal strings before resolving `TextMapCHS` / `TextMapCHT`; parsing them through JavaScript
`Number` would silently round some keys and break localized skill-name/description lookups.

The current generated snapshot contains 2,791 enemy records, 666 template records, 386 linked AI
profiles, and 13,625 skill records. `coverage.aiSkillCycleCount` counts extracted simple AIFlag
cycles, not the number of enemies with a fully simulated AI.

## AIFlag cycle extraction

`tools/build-data/enemy-skills.ts` extracts only simple transitions where a decision:
- assigns a constant `AIFlag` using `DefineDynamicValue`;
- checks a constant `AIFlag` value using `ByCompareDynamicValue`;
- chooses a single `UseSkill.SkillName`.

For multi-phase profiles, explicit `PhaseFlag` comparisons take precedence over the
`DecisionName` prefix. This matters for full Hoolay: its second- and third-phase decisions reuse
`Decision2-*` names but are separated by `PhaseFlag == 1` and `PhaseFlag >= 2`.

Extracted cycles are exposed in the enemy inspector for review. Only Hoolay's profiles are
currently executed from those cycles. Other extracted cycles are metadata until their decision
conditions, skill links, target selectors, and phase transitions are independently validated.

## Hoolay runtime model

The following configurations are linked by `SkillName` ↔ `SkillTriggerKey` and replay their
phase-specific AIFlag loops:

- Normal Hoolay (`203401003` family), phase 1:
  `Skill01 → Skill02 → Skill01 → Skill03`.
- Normal Hoolay, phase 2:
  `Skill04 → Skill02 → Skill01 → Skill02 → Skill01 → Skill03`.
- Full Hoolay (`2034012` family), phase 1:
  `Skill01 → Skill03 → Skill01 → Skill02`.
- Full Hoolay, phase 2:
  `Skill01 → Skill03 → Skill02 → Skill03`.
- Full Hoolay, phase 3:
  `Skill04 → Skill03 → Skill01 → Skill03 → Skill02 → Skill03`.

The runtime model currently includes:
- Skill02 main-target / adjacent-target ratios from the two explicit `ParamList` entries.
- Damage to all opposing units for the all-target Skill03 / Skill04 descriptions.
- Full Hoolay's third-phase immediate Moon Rage, with +30% SPD.
- Moon Rage removal when Full Hoolay is weakness-broken.
- Full Hoolay's `SkillP05` / Red Moon Power: each Skill03 use adds +5% outgoing damage.

## Known limitations

This is not a complete game-client AI interpreter. The following mechanics remain explicitly
unmodeled or approximate:
- Summon Pack action-bar scheduling, wolf summon timing and summon selection.
- Irate stack thresholds / action queue effects.
- Fear Around control and its resistance / duration rules.
- Skill04 action delay. Its multiple parameters are retained, but no delay fraction is guessed.
- Dynamic target selectors, random/conditional branches and other special AI task nodes outside
  the extracted constant AIFlag transition subset.
- Multi-parameter damage fields other than the explicit Skill02 main/adjacent ratio. For Hoolay
  Skill03 / Skill04, the first parameter is currently used as a damage candidate and is logged as
  requiring in-game calibration.

The generated inspector data retains identity warnings such as a path/internal `AIName` mismatch.
Those warnings are not treated as automatic proof that a profile is unusable: the enemy's
`SkillName` set is independently checked against its own `SkillTriggerKey` values.
