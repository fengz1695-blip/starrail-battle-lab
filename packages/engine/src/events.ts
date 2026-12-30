/** Events the engine emits; kits and passive modules receive all of them and filter by type. */
export type GameEvent =
  /** After techniques, before the first turn. */
  | { type: 'battleStart' }
  /** A new enemy wave has been deployed. */
  | { type: 'waveStart'; wave: number }
  /**
   * A new cycle (轮) began: the turn whose action-value cost crossed the cycle boundary has fully
   * ended and every action bar is reconciled. Fired once per boundary crossed, before the next
   * actor is chosen. `cycle` is the 1-based number of the cycle that just started; the first cycle
   * opens with the battle itself and emits nothing.
   */
  | { type: 'cycleStart'; cycle: number }
  /** A reserve enemy entered the battlefield mid-wave to fill an open slot. */
  | { type: 'enemyEnter'; unit: number }
  /** A predeclared enemy-side summon entered the field. */
  | { type: 'enemySummon'; unit: number; source: number }
  /** Start of a unit's turn, after its DoTs have ticked. `extra` marks a granted extra turn. */
  | { type: 'turnStart'; unit: number; extra: boolean }
  /** End of a unit's turn, before its turn-based statuses tick down. */
  | { type: 'turnEnd'; unit: number; extra: boolean }
  /** The unit is about to use an ability on its turn. */
  | { type: 'beforeAction'; unit: number }
  /** The unit finished using an ability on its turn. */
  | { type: 'afterAction'; unit: number; kind: 'basic' | 'skill' | 'ult' | 'fua' }
  | { type: 'beforeAttack'; unit: number; targets: number[]; kind?: import('./types.ts').DamageKind }
  /**
   * After an attack resolved (basic, skill, ult, follow-up, technique, elation). `toughness` is the
   * effective toughness reduction this attack dealt to each target (already multiplied by Break
   * Efficiency and the weakness factor; counted even against already-broken enemies), keyed by target index.
   */
  | { type: 'afterAttack'; unit: number; kind: 'basic' | 'skill' | 'ult' | 'fua' | 'technique' | 'elation'; targets: number[]; toughness?: Record<string, number> }
  | { type: 'beforeHit'; source: number; target: number; kind: import('./types.ts').DamageKind }
  | {
      type: 'afterHit';
      source: number;
      target: number;
      kind: import('./types.ts').DamageKind;
      damage: number;
      crit: boolean;
    }
  /** A unit used its ultimate. */
  | { type: 'ult'; unit: number; targets: number[] }
  /** A unit used a skill on its turn. */
  | { type: 'skill'; unit: number; targets: number[] }
  | { type: 'damage'; source: number; target: number; amount: number; kind: import('./types.ts').DamageKind; element?: import('./types.ts').Element }
  /**
   * True damage dealt by the stage itself (記憶紊流, 爆裂, …): there is no attacker, so no
   * `beforeHit` / `afterHit` / `damage` event is emitted and no unit is credited with the hit.
   * A defeat it causes still emits `unitDown` with `source: -1`.
   */
  | { type: 'environmentDamage'; target: number; amount: number; kind: import('./types.ts').DamageKind; name: string }
  | { type: 'unitDown'; unit: number; source: number }
  /** A multi-phase enemy entered its next phase and is about to act immediately. */
  | { type: 'phaseChange'; unit: number; phase: number }
  /** A unit's toughness was broken (enemies only). `again: true` when the extra toughness pool ran out (Break DMG repeats, no new delay). */
  | { type: 'break'; target: number; source: number; element: import('./types.ts').Element; again?: boolean }
  | { type: 'heal'; source: number; target: number; amount: number }
  /** A unit was targeted by a notable effect: 'allySkill', 'allyUlt', ... */
  | { type: 'targeted'; target: number; source: number; tag: string }
  /** An ability began resolving (basic, skill, ultimate, follow-up or technique). */
  | { type: 'abilityStart'; unit: number; ability: string; kind: 'basic' | 'skill' | 'ult' | 'fua' | 'technique'; via: 'turn' | 'ult' | 'fua' | 'technique' }
  /** An ability finished resolving, including its queued follow-ups, skill points and energy. */
  | { type: 'abilityEnd'; unit: number; ability: string; kind: 'basic' | 'skill' | 'ult' | 'fua' | 'technique'; via: 'turn' | 'ult' | 'fua' | 'technique' }
  /** A status was applied to (or refreshed on) a unit. */
  | { type: 'statusApplied'; target: number; source: number; id: string; stacks: number }
  /** A status was removed from a unit (expired, cleansed, dispelled, replaced, or cleared). */
  | {
      type: 'statusRemoved';
      target: number;
      source: number;
      id: string;
      kind: import('./status.ts').StatusKind;
      reason: 'expire' | 'cleanse' | 'dispel' | 'clear' | 'replace';
      prevStacks: number;
    }
  /** A shield status was applied/refreshed on a unit (amount after SHIELD_BOOST). */
  | { type: 'shieldApplied'; target: number; source: number; amount: number }
  /** A unit gained Energy (`amount` is after the Max Energy cap, `attempted` before it). Not emitted when nothing was gained. */
  | { type: 'energy'; unit: number; amount: number; attempted?: number; reason: string }
  /**
   * Fired for every Energy restore attempt with a positive amount, including ones the Max Energy cap absorbed
   * completely (`gained` may be 0). Emitted before the matching `energy` event, when there is one.
   */
  | { type: 'energyRestore'; unit: number; attempted: number; gained: number; reason: string }
  /** Skill points changed; `unit` is the character whose action spent/generated them when known. */
  | { type: 'sp'; delta: number; unit?: number }
  /** A unit lost HP from damage or HP consumption (`consumed: true` when self/ally ability consumed HP). */
  | { type: 'hpLoss'; unit: number; amount: number; source: number; consumed: boolean }
  /** A Remembrance memosprite was summoned onto the field (`first: true` on its first summon in battle). */
  | { type: 'memospriteSummon'; unit: number; master: number; first: boolean }
  /** A Remembrance memosprite resolved a memosprite skill. */
  | { type: 'memospriteSkill'; unit: number; master: number; targets: number[]; allyTargeted: boolean }
  /** A Remembrance memosprite disappeared from the field. */
  | { type: 'memospriteDisappear'; unit: number; master: number }
  /** Team gained Punchlines (笑點 / 爽點). */
  | { type: 'punchlineGain'; amount: number; total: number; source: number }
  /** Aha Instant (阿哈時刻) began (`extra: true` when triggered as an extra turn such as Yao Guang Ult). */
  | { type: 'ahaInstantStart'; punchlines: number; extra: boolean }
  /** Aha Instant (阿哈時刻) ended. */
  | { type: 'ahaInstantEnd'; punchlines: number; extra: boolean }
  /** A unit gained Certified Banger (好活當賞 / 絕活共賞) points; `amount` is the points actually gained. */
  | { type: 'bangerGain'; unit: number; amount: number; source: number }
  /** An Elation character cast their Elation Skill (歡愉技). */
  | { type: 'elationSkill'; unit: number; ability: string; punchlines: number; targets: number[]; allyTargeted: boolean }
  /** An extra elemental weakness was implanted onto an enemy. */
  | { type: 'weaknessImplant'; target: number; source: number; element: import('./types.ts').Element }
  /** An Assist Skill (助戰技, e.g. Himeko • Nova's 拓星者) was used by `unit`. */
  | { type: 'assistSkill'; unit: number; owner: number; targets: number[] };
