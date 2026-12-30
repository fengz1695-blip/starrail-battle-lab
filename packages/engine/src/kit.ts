import type { GameEvent } from './events.ts';
import type { StatusInstance, StatusSpec } from './status.ts';
import type { BattleState, UnitState } from './state.ts';
import type { CoreStats } from './stats.ts';
import type { AbilityKind, DamageKind, Element, HitMods, HitResult, HitSpec, Json, Scaling, Side, Stats } from './types.ts';

/** A unit's choice on its turn: which ability, on whom. */
export interface ActionCommand {
  ability: string;
  targets: number[];
}

/** An Assist Skill command invoked in a decision window (`owner` provides the Assist domain, `unit` activates it). */
export interface AssistCommand extends ActionCommand {
  unit: number;
  owner: number;
}

/** Declarative specification for units whose Ultimate runs on a special meter instead of ordinary Energy. */
export interface SpecialGaugeSpec {
  label: string;
  ultThreshold: number | ((ctx: Ctx, self: number) => number);
  maxCap: number | ((ctx: Ctx, self: number) => number);
  acceptsExternalEnergy: false;
  /** Target meter value filled by 「激活終結技」 (defaults to `ultThreshold`). */
  activateFillAmount?: number | ((ctx: Ctx, self: number) => number);
}

export interface Ability {
  id: string;
  name?: string;
  kind: AbilityKind;
  /** Skill points produced (+1 basic) or consumed (-1 skill); applied after the ability resolves. */
  sp?: number;
  /**
   * Base energy regenerated after use, before Energy Regen Rate. A number, or a function of how
   * many enemies were hit (basic attacks regenerate more against three or more targets).
   */
  energy?: number | ((enemiesHit: number) => number);
  /**
   * Ultimate energy cost. Defaults to the unit's full max energy; kits with partial-cost ultimates
   * (Argenti 90/180, Yunli 120/240) set this and the module's `ultThreshold`.
   */
  energyCost?: number;
  /**
   * The turn does not end after this ability: the unit keeps acting and chooses another action
   * in the same turn (Blade's 地獄變, Qingque's 海底撈月). The engine offers another decision
   * for the same unit, and the turn ends when an ability without this flag resolves.
   */
  keepTurn?: boolean;
  /** When true, resolving this ability on a turn does not count as using a Skill (`skill` / `afterAction` suppressed). */
  notSkill?: boolean;
  /** When true, casting this technique does not consume a Technique Point. */
  noTechniquePoint?: boolean;
  use: (ctx: Ctx, self: number, targets: number[]) => void;
}

/**
 * A behavior attached to a unit: a character kit, a light cone passive, a relic set bonus, or an
 * external buff. Modules are stateless code; anything they remember lives in `mods` (JSON).
 */
export interface Module {
  id: string;
  name?: string;
  /** Team auras: kit id of the allied character providing this aura (used to attribute buffs, e.g. Ellen A2). */
  providerKitId?: string;
  /** Initial runtime state for this module. */
  createState?: () => unknown;
  /** Conditional stat contributions, evaluated whenever stats are computed. */
  stats?: (ctx: Ctx, self: number) => Stats | undefined;
  /**
   * Stat conversions that read the unit's finished additive pool: called after every `stats` hook,
   * with everything accumulated so far (traces, gear, statuses, other modules). Use it for effects
   * like "CRIT Rate +10% of Break Effect" that cannot call `ctx.stats` from inside a stats hook.
   */
  statsFrom?: (ctx: Ctx, self: number, pool: Readonly<Stats>) => Stats | undefined;
  /** Extra skill-point cap granted while this module's owner is alive (e.g. Sparkle's talent). */
  maxSp?: (ctx: Ctx, self: number) => number;
  /** Overrides the unit's Max Energy while alive (e.g. Evanescia's 隱藏分 cap under Aha Path Ascension). */
  maxEnergy?: (ctx: Ctx, self: number) => number;
  /**
   * Application interception: return true to prevent `spec` from being applied to `self`
   * (e.g. "immune to control effects while in Concerto").
   */
  immune?: (ctx: Ctx, self: number, spec: StatusSpec) => boolean;
  /**
   * Called at the start of an enemy's turn while it is weakness-broken, before it recovers.
   * Return true to keep it broken this turn (e.g. Ruan Mei's 殘梅綻 extends the break state).
   */
  onBreakRecover?: (ctx: Ctx, self: number, target: number) => boolean;
  /**
   * Damage sharing: `amount` is about to be dealt to `target` (an ally of `self`). Return the
   * fraction (0–1) to redirect from `target` to this module's owner (e.g. Fu Xuan's 窮觀陣 65%).
   */
  sharedDamage?: (ctx: Ctx, self: number, target: number, amount: number, hit: HitSpec) => number;
  /**
   * Called just before an ally (or self) would be defeated by damage. Return true to prevent the
   * defeat; the hook is responsible for restoring HP (e.g. Fu Xuan E2 heals 70% max HP).
   */
  preventDeath?: (ctx: Ctx, self: number, target: number) => boolean;
  /**
   * Intercepts HP loss / damage that would push `target` below 1 HP (e.g. Castorice's Netherwing
   * backup absorbing lethal damage at 500% drain). Return the remaining unabsorbed excess loss.
   */
  absorbExcessHpLoss?: (ctx: Ctx, self: number, target: number, excess: number) => number;
  /**
   * Return true to cancel an action advance `target` (an allied unit) would receive from `self`
   * (the acting unit), e.g. Robin Summeretto's 【特邀嘉賓】 holder cannot advance other allies.
   */
  preventActionAdvance?: (ctx: Ctx, self: number, target: number) => boolean;
  /**
   * Adjusts (or suppresses, by returning 0) energy gained through the normal Energy system
   * (abilities, being hit, defeating enemies) before Energy Regeneration Rate is applied.
   * Used by characters whose ultimate is not powered by ordinary Energy (Acheron).
   */
  energyGain?: (ctx: Ctx, self: number, base: number, reason: string) => number;
  /** Receives every engine event. */
  on?: (event: GameEvent, ctx: Ctx, self: number) => void;
  /** Adjusts modifiers when `self` is the attacker of `hit`. */
  modifyHit?: (ctx: Ctx, self: number, mods: HitMods, target: number, hit: HitSpec) => void;
  /** Adjusts modifiers when a memosprite owned by `self` is the attacker of `hit`. */
  modifyMemospriteHit?: (ctx: Ctx, self: number, memo: number, mods: HitMods, target: number, hit: HitSpec) => void;
  /** Adjusts modifiers when `self` is the target of `hit`. */
  modifyIncoming?: (ctx: Ctx, self: number, mods: HitMods, source: number, hit: HitSpec) => void;
  /**
   * Return true while the unit is off the field (e.g. Moze's 離場): enemies cannot target or hit it
   * with AoE, and its action value stays infinite until it returns.
   */
  offField?: (ctx: Ctx, self: number) => boolean;
  /**
   * Return true while the unit is off the field for targeting only: enemies cannot select it as a
   * target, but it stays on the action bar and can take turns (e.g. Aventurine's body during a gamble).
   */
  untargetable?: (ctx: Ctx, self: number) => boolean;
  /**
   * Lowest HP the unit can be reduced to by any damage, including true and environment damage
   * (e.g. Aventurine's "All or Nothing" dice at 1 HP).
   */
  minimumHp?: (ctx: Ctx, self: number) => number;
  /**
   * Return true while the unit cannot take a turn or receive extra turns / action advances
   * (e.g. Robin during Concerto). The unit stays targetable and on the field.
   */
  cannotAct?: (ctx: Ctx, self: number) => boolean;
  /**
   * Return true when `self`'s attack on `target` should treat `element` as a weakness for Toughness
   * reduction (e.g. March 7th (Hunt) can break enemies weak to her 師父's element).
   */
  toughnessWeakness?: (ctx: Ctx, self: number, target: number, element: Element) => boolean;
  /**
   * Return true while `self` (an enemy) cannot lose Toughness at all (a stage mechanic such as
   * 異相仲裁's 韌性鎖定): every point of Toughness damage dealt to it is ignored, so it never breaks.
   */
  toughnessImmune?: (ctx: Ctx, self: number) => boolean;
  /**
   * 「激活終結技」: make `self`'s ultimate ready at once by filling whatever it runs on (a stage
   * effect such as 末日幻影's break reward). Only kits whose ultimate does not run on the Energy
   * pool implement it — and return true; with no module handling it, the Energy pool is filled.
   */
  activateUltimate?: (ctx: Ctx, self: number) => boolean;
  /**
   * Team-wide adjustment for when `ally` (on `self`'s side) deals toughness damage to `target` with
   * `element` the target is NOT weak to: return the fraction of toughness still dealt (e.g. 0.5 for
   * "can reduce Toughness when attacking enemies without the corresponding Weakness, equal to 50% of
   * the original value"). The best offer among living allies applies. It replaces (never stacks with)
   * the attacker's own non-weakness factor and is ignored when the attack already ignores Weakness.
   */
  teamNonWeakToughness?: (ctx: Ctx, self: number, ally: number, target: number, element: Element) => number | undefined;
  /**
   * Minimum energy required before an ultimate command can be used. Defaults to max energy.
   * Kits with several ultimate tiers or partial costs (Argenti, Yunli) lower this.
   */
  ultThreshold?: (ctx: Ctx, self: number) => number;
  /** Return true while the unit forces enemies' single-target attacks onto itself (e.g. Yunli's 格擋). */
  taunt?: (ctx: Ctx, self: number) => boolean;
}

export interface Kit extends Module {
  abilities: Record<string, Ability>;
  /** Label of the unit's ultimate meter when it is not ordinary Energy (e.g. 殘夢, 飛黃). */
  meterLabel?: string;
  /** Unified declarative gauge contract for non-Energy Ultimate meters. */
  specialGauge?: SpecialGaugeSpec;
  /** Picks the turn action when the driver lets the unit decide. */
  decide?: (ctx: Ctx, self: number) => ActionCommand;
  /** Lists every legal turn action; the optimizer branches over these. */
  options?: (ctx: Ctx, self: number) => ActionCommand[];
  /** Lists legal ultimate usages right now; empty when the ultimate is not ready. */
  ultOptions?: (ctx: Ctx, self: number) => ActionCommand[];
  /** Lists legal Assist Skill commands granted by this unit right now (`assistMode: 'manual'` / window inspection). */
  assistOptions?: (ctx: Ctx, self: number) => AssistCommand[];
  /** Executes one Assist Skill command offered by `assistOptions`. */
  executeAssist?: (ctx: Ctx, self: number, cmd: AssistCommand) => void;
  /** Elation Skill (歡愉技) executed during Aha Instant or single-target Elation Skill triggers. */
  elationSkill?: (
    ctx: Ctx,
    self: number,
    punchlines: number,
    info: { inAhaInstant: boolean; extraAhaTurn: boolean;ahaDamageTally?: number },
  ) => { id?: string; name?: string; targets?: number[]; allyTargeted?: boolean } | void;
}

/**
 * Enemy-only data. The enemy's HP / ATK / DEF / SPD live in `UnitDef.base`, already scaled to
 * the scenario (mode, level, multipliers).
 */
export interface EnemyDef {
  maxToughness: number;
  /**
   * Multi-phase bosses: HP of each phase in order (phase 1 is `base.HP`). A boss whose current
   * phase bar is depleted advances to the next phase: statuses are cleared, toughness refills,
   * and it acts immediately (an extra turn). Only the final phase's depletion defeats it.
   */
  phases?: number[];
  weaknesses: Element[];
  /** Elemental resistances as fractions (0.2 = 20%). Default 0. */
  res?: Partial<Record<Element, number>>;
  /** Resistance to debuff application (fraction). */
  effectRes?: number;
  /** Built-in incoming damage reduction (fraction). */
  dmgReduction?: number;
  /** Immune to control effects (most bosses). */
  controlImmune?: boolean;
  /** Danger class, as the game labels it. */
  rank?: 'normal' | 'elite' | 'boss';
}

export interface UnitDef {
  /** Stable identifier used in logs and saved configurations. */
  key: string;
  name: string;
  side: Side;
  /** Lineup position. Breaks action-value ties: allies first, then by position. */
  order: number;
  element: Element;
  level: number;
  /** Out-of-combat core stats before traces and equipment (level 80 base for characters). */
  base: CoreStats;
  /** Stat bonuses from traces. */
  trace: Stats;
  /** Stat bonuses from relics and light cone. */
  equipment: Stats;
  maxEnergy: number;
  enemy?: EnemyDef;
  kit: Kit;
  /** Passives and external buffs. */
  modules?: Module[];
  /** Use the technique at battle start. */
  technique?: boolean;
  /**
   * Technique category: 'attack' (立即攻擊敵人，進入戰鬥後… — only the initiator triggers),
   * 'field' (領域／場地 — at most one field exists at a time), or 'buff' (default).
   */
  techniqueType?: 'attack' | 'field' | 'buff';
  /** Enemies deployed in later waves start off the field. Default 0 (present from the start). */
  wave?: number;
  /** Predeclared enemy-side summon that only enters the battle when its owner's kit calls it. */
  enemySummon?: boolean;
  /** Starts dead/off-field until summonEnemyUnit() deploys it. */
  initiallyDormant?: boolean;
  /** Stable key of the owning enemy, used for event/data association without master-control coupling. */
  enemySummonOwnerKey?: string;
  /** Distinguishes a real summoned enemy from an un-targetable action-queue marker. */
  enemySummonKind?: 'wolf' | 'queue' | 'moon-rage-countdown' | 'other';
  /** Summoned unit (e.g. Lightning-Lord): not targetable, not buffed by ally-wide effects. */
  summon?: boolean;
  /** True for Remembrance Memosprites (憶靈): real HP, dynamically summoned/dismissed in battle. */
  memosprite?: boolean;
  /** True for action-bar countdown markers (Concerto, Combustion, Aha, Supreme Stance, Fever, Wrath). */
  countdown?: boolean;
  /** True for non-memosprite summons (e.g. 龍靈, 浮元) that continue acting and cleansing even while their master is crowd-controlled. */
  independentControl?: boolean;
  /** Index of the unit that summoned this one; the summon cannot act while its master is controlled or down. */
  master?: number;
  /** Eidolon level 0–6 (allies). */
  eidolon?: number;
  /** 奇缘星魂: an extra, seventh eidolon node that some characters received. */
  extraEidolon?: boolean;
  /** Use the character's 角色加強 (enhanced) kit when the data provides one. */
  enhanced?: boolean;
  /** Skill levels used to pick multipliers; defaults to max level. */
  skillLevels?: { basic?: number; skill?: number; ult?: number; talent?: number };
}

/**
 * Numbers of the game's universal rules that are not kit-specific. Supplied by the data package;
 * the engine has defaults so it can be tested in isolation.
 */
export interface Rules {
  /** Base action distance (`10000`: one natural turn takes `cycleAv / SPD` action value). */
  cycleAv: number;
  /** Action-value budget of the first cycle (0T; default 150). */
  firstCycleAv?: number;
  /** Action-value budget of each subsequent cycle (1T+; default 100). */
  laterCycleAv?: number;
  /** Reset the current cycle's remaining AV and unit action bars when entering a new wave (Memory of Chaos rule). */
  waveResetsCycle?: boolean;
  /** Maximum number of enemies simultaneously on the battlefield (default 5; extras wait in reserve and spawn as slots open). */
  maxEnemiesOnField?: number;
  maxSp: number;
  /** Base energy: basic attack hitting fewer / at least `basicManyTargets` enemies. */
  basicEnergyFew: number;
  basicEnergyMany: number;
  basicManyTargets: number;
  /** Energy after using an ultimate, after being hit by an attack, after defeating an enemy. */
  ultEnergy: number;
  hitEnergy: number;
  killEnergy: number;
  /** Energy granted by using a technique before battle. */
  techniqueEnergy: number;
  /** An enemy whose toughness breaks is delayed by this fraction of its action bar. */
  breakDelay: number;
  /** Fraction of toughness damage dealt to an enemy that is not weak to the attack's element. */
  nonWeaknessToughnessFactor: number;
  /** Technique points available before a battle (one is consumed per technique used). */
  techniquePointsMax: number;
  /** Base break damage at the attacker's level: (33.37 + 0.1303L + 0.0008875L² + 0.00000075L³) × 3767.5533 / 49.858… at L=80. */
  breakBase: (level: number) => number;
  /** Optional official Elation base damage curve by attacker level (`ElationBasicLevelDamage.json`; defaults to `2 × breakBase(level)`). */
  elationBase?: (level: number) => number;
  breakElementScaling: Record<Element, number>;
  /** Universal multiplier on the break damage instance itself (enemy not yet broken at that instant). */
  breakHitUniversal: number;
  /** What breaking an enemy does, per element of the breaking hit. */
  breakEffects: Partial<Record<Element, BreakEffect>>;
}

/** What breaking an enemy does, per element of the breaking hit. Values come from the data package. */
export interface BreakEffect {
  /** Extra delay on break, as a fraction of the target's own action bar (on top of the universal delay). */
  extraDelay?: number;
  /** Multiply `extraDelay` by `(1 + Break Effect)` (Quantum Entanglement 20%×(1+BE), Imaginary Imprisonment 30%×(1+BE)). */
  delayScaleWithBe?: boolean;
  /** Control applied to the target for `controlTurns` of its turns. */
  control?: 'frozen' | 'entangle' | 'imprison';
  controlTurns?: number;
  /** Speed debuff on the target for `spdTurns` of its turns. */
  spdDebuff?: number;
  spdTurns?: number;
  /** Damage over time lasting `dotTurns`; each tick deals `dotMul` × `breakDamageBase` (legacy toughness-scaled). */
  dotTurns?: number;
  dotMul?: number;
  /** Damage over time lasting `dotTurns`; each tick deals `levelDotMul × breakBase(level) × (1 + BE)` (Fire 1.0, Lightning 2.0, Wind 1.0). */
  levelDotMul?: number;
  /** Initial stacks applied against Elite/Boss enemies (Wind Shear: 3 stacks vs Elite/Boss, 1 vs Normal). */
  eliteStacks?: number;
  /** Maximum stacks of the Break DoT (Wind Shear: 5). */
  dotMaxStacks?: number;
  /** Physical Bleed Max-HP ratio against Normal enemies (0.16) and Elite/Boss enemies (0.07), capped at `bleedToughnessCapMul × breakBase × (0.5 + maxToughness/120)`. */
  bleedHpRatioNormal?: number;
  bleedHpRatioElite?: number;
  bleedToughnessCapMul?: number;
  /** Ice Freeze additional break damage multiplier (`1.0 × breakBase(level) × (1 + BE)`) dealt at the start of the frozen turn. */
  freezeBreakMul?: number;
  /** Quantum Entanglement duration, per-stack multiplier (`0.6 × breakBase × (0.5 + maxToughness/120) × (1 + BE)`), and stack cap (5). */
  entangleTurns?: number;
  entangleMul?: number;
  entangleMaxStacks?: number;
}

/** The API kits use to act on a battle. Implemented by the engine. */
export interface Ctx {
  /** The mutable battle state (read it freely; change it only through this API). */
  readonly st: BattleState;
  readonly rules: Rules;
  /** `roll`: each damage instance rolls its crit. `expectation`: crit chance is averaged in. */
  readonly critMode: 'roll' | 'expectation';
  /** `auto`: Assist Skills may fire automatically. `manual`: Assist Skills are driven exclusively by `Driver.assists`. */
  readonly assistMode: 'auto' | 'manual';
  /** Current skill points. */
  readonly sp: number;
  unit(i: number): UnitState;
  /** Number of units in the battle (allies, summons and enemies). */
  count(): number;
  /**
   * Restore a fixed amount of energy, not multiplied by Energy Regeneration Rate; capped at max.
   * Units whose kit declares a non-Energy `meterLabel` ignore ordinary Energy restores unless
   * `customMeter` is true (used by the kit's own meter gains and 「激活終結技」).
   */
  restoreEnergy(i: number, amount: number, reason?: string, customMeter?: boolean): void;
  /** Static definition of a unit (skill levels, eidolon, element, level...). */
  def(i: number): UnitDef;
  /** Current owner index of a summon/memosprite (`UnitState.master ?? UnitDef.master`). */
  masterOf(i: number): number | undefined;
  /** Reassign dynamic ownership of a summon/memosprite (touches old and new owners). */
  setMaster(i: number, master: number | undefined): void;
  /** Call after changing something kits keep in unit state that may affect stats (bumps the stat cache). */
  touch(i: number): void;
  /** Inform kits that `target` became the target of something (`tag` names it, e.g. 'allySkill'). */
  signal(target: number, tag: string, source?: number): void;
  stats(i: number): Stats;
  alive(i: number): boolean;
  /** True while unit `i` is off the field (untargetable and taking no turns). */
  isOffField(i: number): boolean;
  isEnemy(i: number): boolean;
  isBoss(i: number): boolean;
  /** Living enemies of unit `i`. */
  enemiesOf(i: number): number[];
  /** Living allies of unit `i`, including itself (non-summon characters). */
  alliesOf(i: number): number[];
  /** Living allies of unit `i` PLUS active deployed memosprites on the same side. */
  teamTargetsOf(i: number): number[];
  /** Active deployed memosprites owned by `master` (or all active allied memosprites when `master` is omitted). */
  memospritesOf(master?: number): number[];
  /** Summon (or ensure deployed) a memosprite unit; returns true when newly summoned onto the field. */
  summonMemosprite(unit: number, opts?: { hpRatio?: number; noResetAv?: boolean }): boolean;
  /** Dismiss an active memosprite from the field; returns true if it was active. */
  dismissMemosprite(unit: number): boolean;
  /** Deploy a predeclared enemy-side summon; it becomes targetable and receives its own action bar. */
  summonEnemyUnit(unit: number, source: number, opts?: { actionDelayAv?: number }): boolean;
  /** Remove a predeclared enemy summon (typically an action-queue marker). */
  dismissEnemySummonUnit(unit: number): boolean;
  /** Dynamically spawn a new enemy unit mid-battle when battlefield capacity allows; returns new unit index or -1. */
  spawnDynamicEnemy(def: UnitDef, opts?: { source?: number; actionDelayAv?: number; ignoreFieldCap?: boolean }): number;
  /** Consume up to `amount` HP from `target` without reducing below 1 HP; emits `hpLoss` and returns HP lost. */
  consumeHp(target: number, amount: number, source?: number): number;
  /** Implant an extra weakness onto an enemy target; emits `weaknessImplant` and returns true if newly added. */
  implantWeakness(target: number, element: Element, source?: number): boolean;
  /** Remove one manual weakness claim added by `implantWeakness`; status-bound implants are unaffected. */
  removeWeaknessImplant(target: number, element: Element): boolean;
  /**
   * Set the extra toughness pool of an enemy (e.g. Fugue's 雲火昭): it is chipped while the enemy is
   * broken and restored when the enemy recovers. 0 removes it.
   */
  setExtraToughness(target: number, amount: number): void;
  /** Add Punchlines (笑點 / 爽點) to the shared team pool; returns actual amount added. */
  addPunchlines(amount: number, source?: number): number;
  /** Emit an engine event to all modules. */
  emit(event: GameEvent): void;
  /** True while unit `i` taunts enemy single-target attacks. */
  taunt(i: number): boolean;
  /** Deals damage instances from `src` to `target`; no attack events are emitted. */
  hit(src: number, target: number, spec: HitSpec): HitResult[];
  /** An attack: emits before/after-attack events around its hits, for one or more targets. */
  attack(src: number, targets: number | number[], specs: HitSpec | HitSpec[], kind: DamageKind, name?: string): HitResult[];
  apply(target: number, spec: StatusSpec, source?: number): StatusInstance;
  removeStatus(target: number, id: string, reason?: 'expire' | 'cleanse' | 'dispel' | 'clear' | 'replace'): boolean;
  /** Remove up to `count` (default 1) cleanseable debuff/DoT/control statuses from `target` in LIFO order; returns count removed. */
  cleanse(target: number, count?: number): number;
  /** Remove up to `count` (default 1) dispelable buff statuses from `target` in LIFO order; returns count removed. */
  dispelBuff(target: number, count?: number): number;
  /** Drain up to `amount` ordinary Energy from `i` (units with non-Energy special gauges are unaffected); returns amount drained. */
  drainEnergy(i: number, amount: number, reason?: string): number;
  status(target: number, id: string): StatusInstance | undefined;
  stacks(target: number, id: string): number;
  advance(i: number, fraction: number): void;
  delay(i: number, fraction: number): void;
  extraTurn(i: number): void;
  /** Schedule an extra turn at `av` action value (e.g. Khaslana's 60% base SPD extra-turn sequence). */
  scheduleExtraTurn(i: number, av: number): void;
  gainEnergy(i: number, base: number, reason?: string): number;
  /** Change Skill Points; `unit` lets listeners know who spent/generated them. */
  changeSp(delta: number, unit?: number): void;
  /**
   * Heal = (Σ scaling × source stats + flat) × (1 + Outgoing Healing Boost + bonus).
   * `bonus` lets kits add conditional healing increases (e.g. +50% against targets at low HP).
   */
  heal(src: number, target: number, scaling: Scaling, flat?: number, bonus?: number): number;
  /** Attach (or refresh) a shield status. The shield absorbs incoming damage before HP. */
  addShield(target: number, spec: { id: string; name: string; amount: number; turns?: number | 'turnEnd'; source?: number; stats?: Stats }): StatusInstance;
  /** Toughness damage without a damage instance. Returns true if it broke the target. */
  toughness(src: number, target: number, amount: number, element: Element, ignoreWeakness?: boolean, factorOverride?: number): boolean;
  /**
   * True damage dealt by the stage itself (environment buffs such as 記憶紊流 / 爆裂): goes straight to
   * HP past shields and every damage zone, credits no unit and grants no kill Energy. Emits only
   * `environmentDamage` (plus `hpLoss` / `unitDown`). Returns the HP actually removed.
   */
  environmentHit(target: number, amount: number, opts?: { kind?: DamageKind; name?: string }): number;
  /** Queue a follow-up attack; it resolves right after the ability or attack in progress. */
  queueFua(unit: number, ability: string, targets?: number[]): void;
  /** Add a note to the battle log under the current action. */
  note(text: string, data?: Json): void;
  /** Uniform random in [0, 1); only meaningful when the battle rolls its crits. */
  random(): number;
  /** Living enemy with the lowest HP, or -1. */
  lowestHpEnemy(): number;
}
