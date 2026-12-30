import type { Ability, Ctx, Element, HitSpec, Kit, Stats } from '../../engine/src/index.ts';
import { getCharacter, type CharacterData } from '../../data/src/index.ts';
import { adjacentFoes, eid, modState, randomFoe, skLevel, sv, svp, type SkillKind } from './helpers.ts';

/**
 * 弒王成王 (skill id 140409), 弒神登神 (140411) and the technique (140407) are present in the
 * game's raw skill table (mar7th `character_skills.json`) but not in the generated `CharacterData`
 * params. Their rows are copied verbatim from that raw table:
 *  - 弒王成王: [main % max HP, adjacent % max HP, HP consumed (% of current HP)]
 *  - 弒神登神: [main % max HP, adjacent % max HP, Charge consumed]
 */
const KINGSLAYER_TABLE: number[][] = [
  [0.55, 0.33, 0.35],
  [0.605, 0.363, 0.35],
  [0.66, 0.396, 0.35],
  [0.715, 0.429, 0.35],
  [0.77, 0.462, 0.35],
  [0.825, 0.495, 0.35],
  [0.8938, 0.5363, 0.35],
  [0.9625, 0.5775, 0.35],
  [1.0312, 0.6188, 0.35],
  [1.1, 0.66, 0.35],
  [1.155, 0.693, 0.35],
  [1.21, 0.726, 0.35],
  [1.265, 0.759, 0.35],
  [1.32, 0.792, 0.35],
  [1.375, 0.825, 0.35],
];
const GODSLAYER_TABLE: number[][] = [
  [1.4, 0.84, 150],
  [1.54, 0.924, 150],
  [1.68, 1.008, 150],
  [1.82, 1.092, 150],
  [1.96, 1.176, 150],
  [2.1, 1.26, 150],
  [2.275, 1.365, 150],
  [2.45, 1.47, 150],
  [2.625, 1.575, 150],
  [2.8, 1.68, 150],
  [2.94, 1.764, 150],
  [3.08, 1.848, 150],
  [3.22, 1.932, 150],
  [3.36, 2.016, 150],
  [3.5, 2.1, 150],
];

/** Raw skill 140407 (cht): `params: [[10, 0.8, 1, 1, 50]]` — daze 10s, 80% max HP, taunt 1 turn, +50 Charge. */
const TECHNIQUE_NAME = '折戟臣服的監牢';
const TECHNIQUE_DAMAGE = 0.8;
const TECHNIQUE_TAUNT_TURNS = 1;
const TECHNIQUE_CHARGE = 50;

/**
 * Toughness values not present in `CharacterData` (wiki / in-game ability tables):
 *  - 弒王成王: 20 main / 10 adjacent
 *  - 弒神登神: 30 main / 20 adjacent
 *  - Technique: 20 (standard Technique toughness, matching Imaginary weakness)
 *  - Skill adjacent / Ultimate adjacent: 10 / 20 (Fandom: Skill 20 main / 10 adj; Ultimate 20 / 20)
 * Energy regeneration from the wiki ability tables: 弒王成王 30, 弒神登神 10.
 * (For these two auto-used skills the generated data has no entry; wiki values are used.)
 */
const KINGSLAYER_TOUGHNESS = { main: 20, adjacent: 10 } as const;
const GODSLAYER_TOUGHNESS = { main: 30, adjacent: 20 } as const;
const KINGSLAYER_ENERGY = 30;
const GODSLAYER_ENERGY = 10;
const SKILL_ADJ_TOUGHNESS = 10;
const TECHNIQUE_TOUGHNESS = 20;

const VENDETTA = 'mydei:vendetta';
const TAUNT = 'mydei:taunt';
const CHARGE_MAX = 200;
const CHARGE_ENTER = 100;
const A2_LIMIT = 3;
const E2_HEAL_CAP = 40;

export interface MydeiState {
  /** Talent Charge, 0–200 (fractional, 1 per 1% max HP lost). */
  charge: number;
  /** 【血仇】 active. */
  vendetta: boolean;
  /** A2 水與泥土 remaining triggers used this battle (max 3). */
  a2Uses: number;
  /** Latest Ultimate target, prioritised by the next 弒神登神 (-1 when none). */
  godslayerTarget: number;
  /** An extra turn has been queued to auto-cast 弒神登神. */
  pendingGodslayer: boolean;
  /** Charge cannot accumulate while 弒神登神 is resolving. */
  castingGodslayer: boolean;
  /** A6 snapshot at battle start: CRIT Rate bonus. */
  a6Cr: number;
  /** A6 snapshot: enemy-damage-to-Charge bonus (fraction, max 1). */
  a6Charge: number;
  /** A6 snapshot: healing received bonus. */
  a6Heal: number;
  /** E2: Charge converted from healing since any unit last acted (cap 40). */
  e2Converted: number;
}

const MYDEI_KIT_ID = 'char:1404';

function mydeiStateOf(ctx: Ctx, self: number): MydeiState {
  return modState<MydeiState>(ctx, self, MYDEI_KIT_ID);
}

/** SKILL / TALENT / ULTIMATE / BASIC level with the eidolon bumps (E3: skill +2, basic +1; E5: ult +2, talent +2). */
function mydeiLv(ctx: Ctx, self: number, char: CharacterData, kind: SkillKind): number {
  const e = eid(ctx, self);
  const base = skLevel(ctx, self, char, kind);
  if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
  if (kind === 'skill') return Math.min(15, base + (e >= 3 ? 2 : 0));
  if (kind === 'ult') return Math.min(15, base + (e >= 5 ? 2 : 0));
  return Math.min(15, base + (e >= 5 ? 2 : 0));
}

/** Charge needed for 弒神登神: Talent params[2] (150); E6 lowers it to 100. */
function mydeiGodslayerCost(ctx: Ctx, self: number, char: CharacterData): number {
  const need = Math.round(svp(GODSLAYER_TABLE, mydeiLv(ctx, self, char, 'skill'), 2));
  // Approximation/interpretation: E6's "required Charge lowered to 100" is treated as both the
  // trigger threshold and the amount consumed by 弒神登神 (the base skill consumes 150).
  return eid(ctx, self) >= 6 ? Math.min(100, need) : need;
}

/** Blast attack: main target then its lineup neighbours (adjacency fixed before the first hit). */
function mydeiBlast(
  ctx: Ctx,
  self: number,
  main: number,
  kind: 'skill' | 'ult',
  name: string,
  mainMult: number,
  adjMult: number,
  mainTough: number,
  adjTough: number,
): void {
  const el: Element = 'Imaginary';
  const adj = adjacentFoes(ctx, self, main);
  const spec = (mult: number, toughness: number, hitName: string): HitSpec => ({
    element: el,
    kind,
    scaling: { HP: mult },
    toughness,
    name: hitName,
  });
  ctx.attack(self, main, spec(mainMult, mainTough, name), kind, name);
  for (const a of adj) {
    if (ctx.alive(a)) ctx.attack(self, a, spec(adjMult, adjTough, `${name}·相鄰`), kind, `${name}·相鄰`);
  }
}

/** 弒神登神: auto-cast; consumes Charge unless `opts.free` (昔漣's poem). */
function castGodslayerImpl(ctx: Ctx, self: number, char: CharacterData, opts: { free?: boolean } = {}): void {
  if (!ctx.alive(self)) return;
  const st = mydeiStateOf(ctx, self);
  const l = mydeiLv(ctx, self, char, 'skill');
  const cost = mydeiGodslayerCost(ctx, self, char);
  // "While this ability is in use, Charge cannot be accumulated."
  st.castingGodslayer = true;
  try {
    if (!opts.free) {
      st.charge = Math.max(0, st.charge - cost);
      st.pendingGodslayer = false;
      ctx.touch(self);
    }
    // Ultimate's latest designated target is prioritised once; then cleared. Fallback target is
    // random (approximation: auto-cast targeting is not spelled out in the official text).
    let main = st.godslayerTarget;
    if (main < 0 || main >= ctx.count() || !ctx.alive(main) || !ctx.isEnemy(main)) main = randomFoe(ctx, self);
    st.godslayerTarget = -1;
    ctx.touch(self);
    if (main < 0) return;
    const mainMult = svp(GODSLAYER_TABLE, l, 0);
    if (eid(ctx, self) >= 1) {
      // E1 寒風雕琢不屈的脊樑: main-target multiplier +30%, and the hit becomes AoE at that
      // multiplier to every enemy. Toughness: 30 to every enemy is an approximation (wiki lists
      // 30 main / 20 adjacent for the base Blast; E1 does not specify toughness changes).
      const mult = mainMult * 1.3;
      ctx.attack(
        self,
        ctx.enemiesOf(self),
        { element: 'Imaginary', kind: 'skill', scaling: { HP: mult }, toughness: GODSLAYER_TOUGHNESS.main, name: '弒神登神' },
        'skill',
        '弒神登神',
      );
    } else {
      mydeiBlast(
        ctx,
        self,
        main,
        'skill',
        '弒神登神',
        mainMult,
        svp(GODSLAYER_TABLE, l, 1),
        GODSLAYER_TOUGHNESS.main,
        GODSLAYER_TOUGHNESS.adjacent,
      );
    }
  } finally {
    st.castingGodslayer = false;
  }
}

/**
 * 昔漣 獻予「紛爭」之詩 (1141516): cleanse Mydei's control debuffs; in 【血仇】 he immediately uses
 * 弒神登神 without consuming Charge, with +critDmgBonus CRIT DMG during that attack; otherwise advance 100%.
 */
export function mydeiApplyPoem(ctx: Ctx, self: number, critDmgBonus: number): void {
  if (!ctx.alive(self)) return;
  const char = getCharacter('1404');
  if (!char) return;
  for (const s of [...ctx.unit(self).statuses]) if (s.kind === 'control') ctx.removeStatus(self, s.id);
  const st = mydeiStateOf(ctx, self);
  if (st.vendetta) {
    const temp = 'mydei:poemCd';
    ctx.apply(self, { id: temp, name: '獻予「紛爭」之詩', kind: 'buff', stats: { CD: critDmgBonus }, manualTurns: true, durationLabel: '本次攻擊' }, self);
    try {
      castGodslayerImpl(ctx, self, char, { free: true });
    } finally {
      ctx.removeStatus(self, temp);
    }
    ctx.note('獻予「紛爭」之詩：自動施放 1 次不消耗充能的【弒神登神】');
  } else {
    ctx.advance(self, 1);
    ctx.note('獻予「紛爭」之詩：萬敵行動提前 100%');
  }
}

/**
 * 萬敵 Mydei (1404) — Destruction / Imaginary. HP-scaling attacker who consumes his own HP to
 * build Charge, enters 【血仇】 at 100 Charge (Max HP +50%, DEF 0, automated 弒王成王 turns), and at
 * 100/150 Charge during 【血仇】 takes an extra automated turn to cast 弒神登神.
 *
 * Gameplay note: while in 【血仇】 Mydei's turn action is replaced by the automatic 弒王成王 cast —
 * he is uncontrollable except for his Ultimate (official Talent: "At the start of this unit's
 * turn, automatically uses Kingslayer Be King"; guides/Game8 describe Vendetta turns as automatic).
 * So during 【血仇】 `options`/`decide` only offer the auto skill, and the extra turn granted by the
 * Charge threshold is consumed by the automatic 弒神登神 (no manual action on it either).
 */
export function mydeiKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Imaginary';
  // E3: Skill +2, Basic +1; E5: Ultimate +2, Talent +2.
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => mydeiLv(ctx, self, char, kind);
  const stateOf = (ctx: Ctx, self: number): MydeiState => mydeiStateOf(ctx, self);
  const maxHpOf = (ctx: Ctx, self: number): number => ctx.unit(self).maxHp;
  const godslayerCost = (ctx: Ctx, self: number): number => mydeiGodslayerCost(ctx, self, char);

  const enterVendetta = (ctx: Ctx, self: number, atBattleStart = false): void => {
    const st = stateOf(ctx, self);
    if (st.vendetta) return;
    st.vendetta = true;
    // The max HP multiplier and DEF = 0 live in `statsFrom` below; the status marks the state.
    ctx.apply(self, { id: VENDETTA, name: '血仇', kind: 'buff', durationLabel: '血仇期間' }, self);
    ctx.touch(self);
    if (atBattleStart) {
      // E6 往日攀陟沉積的血山: starts in 【血仇】; no Charge consumption, heal or action advance.
      // (No battle-start action advance is community-documented E6 behaviour; the official text
      // only says "immediately enter the Vendetta state at the start of battle".)
      ctx.note('星魂6·往日攀陟沉積的血山：進入戰鬥時立刻進入【血仇】');
      return;
    }
    const l = lv(ctx, self, 'talent');
    const healRatio = sv(char, 'talent', l, 0);
    // Realise the increased Max HP before healing (heal is % of the current Max HP).
    ctx.stats(self);
    if (healRatio > 0 && ctx.alive(self)) ctx.heal(self, self, {}, healRatio * maxHpOf(ctx, self));
    ctx.advance(self, 1); // 行動提前 100%
    ctx.note(`進入【血仇】：回復 ${(healRatio * 100).toFixed(1)}% 生命上限，行動提前 100%`);
  };

  const exitVendetta = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    st.vendetta = false;
    st.charge = 0;
    st.pendingGodslayer = false;
    ctx.removeStatus(self, VENDETTA);
    ctx.touch(self);
  };

  /**
   * Add Talent Charge (cap 200). Centralises both transitions:
   *  - not in 【血仇】 and Charge ≥100 → consume 100 and enter 【血仇】;
   *  - in 【血仇】 and Charge reaches the threshold → queue an extra turn for 弒神登神.
   * 弒神登神 consumes its Charge when it resolves.
   */
  const addCharge = (ctx: Ctx, self: number, amount: number): void => {
    const st = stateOf(ctx, self);
    if (!ctx.alive(self) || amount <= 0 || st.castingGodslayer) return;
    st.charge = Math.min(CHARGE_MAX, st.charge + amount);
    ctx.touch(self);
    if (!st.vendetta && st.charge >= CHARGE_ENTER - 1e-9) {
      st.charge = Math.max(0, st.charge - CHARGE_ENTER);
      ctx.touch(self);
      enterVendetta(ctx, self);
    }
    if (st.vendetta && !st.pendingGodslayer) {
      const need = godslayerCost(ctx, self);
      if (st.charge >= need - 1e-9) {
        st.pendingGodslayer = true;
        ctx.touch(self);
        ctx.extraTurn(self);
        ctx.note(`充能達到 ${need}：獲得 1 個額外回合，將自動施放【弒神登神】`);
      }
    }
  };

  const blast = (
    ctx: Ctx,
    self: number,
    main: number,
    kind: 'skill' | 'ult',
    name: string,
    mainMult: number,
    adjMult: number,
    mainTough: number,
    adjTough: number,
  ): void => mydeiBlast(ctx, self, main, kind, name, mainMult, adjMult, mainTough, adjTough);

  /** 弒王成王: auto-cast during 【血仇】; consumes 35% current HP then blasts. */
  const castKingslayer = (ctx: Ctx, self: number): void => {
    if (!ctx.alive(self)) return;
    const l = lv(ctx, self, 'skill');
    const hp = ctx.unit(self).hp;
    ctx.consumeHp(self, svp(KINGSLAYER_TABLE, l, 2) * hp);
    // Approximation: auto-cast target is random (community guides: Mydei attacks enemies at
    // random during Vendetta; the official text does not specify auto-target selection).
    const main = randomFoe(ctx, self);
    if (main < 0) return;
    blast(
      ctx,
      self,
      main,
      'skill',
      '弒王成王',
      svp(KINGSLAYER_TABLE, l, 0),
      svp(KINGSLAYER_TABLE, l, 1),
      KINGSLAYER_TOUGHNESS.main,
      KINGSLAYER_TOUGHNESS.adjacent,
    );
  };

  const castGodslayer = (ctx: Ctx, self: number): void => castGodslayerImpl(ctx, self, char);

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(
        self,
        t,
        { element: el, kind: 'basic', scaling: { HP: sv(char, 'basic', l, 0) }, toughness: char.skills.basic?.toughness ?? 10 },
        'basic',
        char.skills.basic?.name,
      );
    },
  };

  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    // Official gameplay notes (Fandom / Fextralife): 萬死無悔 does not consume Skill Points (+0).
    // The generated CharacterData omits `sp` for this skill, so it must not default to −1.
    sp: 0,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const l = lv(ctx, self, 'skill');
      // Consumes 50% of CURRENT HP (never below 1); the HP loss feeds Charge via `hpLoss`.
      ctx.consumeHp(self, sv(char, 'skill', l, 2) * ctx.unit(self).hp);
      blast(
        ctx,
        self,
        t,
        'skill',
        char.skills.skill?.name ?? 'skill',
        sv(char, 'skill', l, 0),
        sv(char, 'skill', l, 1),
        char.skills.skill?.toughness ?? 20,
        SKILL_ADJ_TOUGHNESS,
      );
    },
  };

  const kingSlayer: Ability = {
    id: 'kingSlayer',
    kind: 'skill',
    name: '弒王成王',
    // Auto-used Skill (no SP). Wiki: Energy Regen 30; generated data has no entry for it.
    energy: KINGSLAYER_ENERGY,
    sp: 0,
    use: (ctx, self) => {
      if (stateOf(ctx, self).vendetta) castKingslayer(ctx, self);
    },
  };

  const godSlayer: Ability = {
    id: 'godSlayer',
    kind: 'skill',
    name: '弒神登神',
    // Auto-used Skill (no SP). Wiki: Energy Regen 10; generated data has no entry for it.
    energy: GODSLAYER_ENERGY,
    sp: 0,
    use: (ctx, self) => {
      if (stateOf(ctx, self).vendetta) castGodslayer(ctx, self);
    },
  };

  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self, targets) => {
      const enemies = ctx.enemiesOf(self);
      const t = targets.find((x) => ctx.alive(x) && ctx.isEnemy(x)) ?? enemies[0];
      if (t === undefined) return;
      const l = lv(ctx, self, 'ult');
      // Text order: restore HP, accumulate Charge, then deal damage and taunt. Charge/HP changes
      // from entering 【血仇】 therefore apply before the damage and heal percentages use the
      // current Max HP.
      ctx.heal(self, self, {}, sv(char, 'ult', l, 2) * maxHpOf(ctx, self));
      addCharge(ctx, self, Math.round(sv(char, 'ult', l, 4)));
      const st = stateOf(ctx, self);
      st.godslayerTarget = t; // only the latest Ultimate target is kept
      ctx.touch(self);
      const name = char.skills.ult?.name ?? 'ult';
      const tough = char.skills.ult?.toughness ?? 20;
      // Neighbours are fixed before the first hit (the main target may die mid-blast).
      const group = [t, ...adjacentFoes(ctx, self, t)];
      blast(
        ctx,
        self,
        t,
        'ult',
        name,
        sv(char, 'ult', l, 0),
        sv(char, 'ult', l, 1),
        tough,
        tough, // Fandom Ultimate toughness: 20 main / 20 adjacent
      );
      const turns = Math.round(sv(char, 'ult', l, 3));
      for (const x of group) {
        if (ctx.alive(x)) ctx.apply(x, { id: TAUNT, name: '嘲諷', kind: 'debuff', turns }, self);
      }
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: TECHNIQUE_NAME,
    use: (ctx, self) => {
      // Raw 140407 / wiki: on entering battle against Dazed enemies, 80% max HP Imaginary DMG to
      // all enemies, Taunt for 1 turn, and +50 Charge. (The generated technique entry has the
      // generic 攻擊 descZhTw and empty params; values come from the raw skill table / wiki.)
      // Approximation: `CharacterData.techniqueType` is 'field', so the engine resolves it at
      // battle start even without Mydei initiating the attack; the official trigger requires
      // actively attacking Dazed enemies.
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) {
        ctx.attack(
          self,
          enemies,
          {
            element: el,
            kind: 'technique',
            scaling: { HP: TECHNIQUE_DAMAGE },
            toughness: char.skills.technique?.toughness ?? TECHNIQUE_TOUGHNESS,
            name: TECHNIQUE_NAME,
          },
          'technique',
          TECHNIQUE_NAME,
        );
        for (const t of enemies) {
          if (ctx.alive(t)) ctx.apply(t, { id: TAUNT, name: '嘲諷', kind: 'debuff', turns: TECHNIQUE_TAUNT_TURNS }, self);
        }
      }
      addCharge(ctx, self, TECHNIQUE_CHARGE);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): MydeiState => ({
      charge: 0,
      vendetta: false,
      a2Uses: 0,
      godslayerTarget: -1,
      pendingGodslayer: false,
      castingGodslayer: false,
      a6Cr: 0,
      a6Charge: 0,
      a6Heal: 0,
      e2Converted: 0,
    }),
    abilities: { basic, skill, kingSlayer, godSlayer, ult, technique },
    stats: (ctx, self): Stats | undefined => {
      const st = stateOf(ctx, self);
      const out: Stats = {};
      if (st.a6Cr) out.CR = st.a6Cr;
      if (st.a6Heal) out.HEAL_RECEIVED = st.a6Heal;
      if (st.vendetta && eid(ctx, self) >= 4) out.CD = 0.3;
      return Object.keys(out).length ? out : undefined;
    },
    statsFrom: (ctx, self, pool): Stats | undefined => {
      const st = stateOf(ctx, self);
      if (!st.vendetta) return undefined;
      // 【血仇】: "Max HP increases by 50% of the current Max HP and DEF remains 0."
      // The engine's additive HP_P would only scale base HP, so scale every HP source
      // (HP_P/HP_F/HP_C) by ×1.5 exactly; likewise cancel every DEF source to leave DEF = 0.
      const hpP = pool.HP_P ?? 0;
      const hpF = pool.HP_F ?? 0;
      const hpC = pool.HP_C ?? 0;
      return {
        HP_P: 0.5 * (1 + hpP),
        HP_F: 0.5 * hpF,
        HP_C: 0.5 * hpC,
        DEF_P: -(pool.DEF_P ?? 0) - 1,
        DEF_F: -(pool.DEF_F ?? 0),
        DEF_C: -(pool.DEF_C ?? 0),
      };
    },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return [];
      const st = stateOf(ctx, self);
      if (st.vendetta) return [{ ability: st.pendingGodslayer ? 'godSlayer' : 'kingSlayer', targets: [] }];
      return [
        ...enemies.map((t) => ({ ability: 'basic', targets: [t] })),
        ...enemies.map((t) => ({ ability: 'skill', targets: [t] })),
      ];
    },
    ultOptions: (ctx, self) => ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      const st = stateOf(ctx, self);
      if (st.vendetta) return { ability: st.pendingGodslayer ? 'godSlayer' : 'kingSlayer', targets: [] };
      // 萬死無悔 is SP-neutral; Skill is preferred to build Charge.
      return { ability: 'skill', targets: [enemies[0]] };
    },
    /** E2 紛爭見證屍骸的喉鳴: while in 【血仇】, damage ignores 15% of enemy DEF. */
    modifyHit: (ctx, self, mods) => {
      if (stateOf(ctx, self).vendetta && eid(ctx, self) >= 2) mods.defIgnore += 0.15;
    },
    /**
     * Ultimate / Technique Taunt: the engine's `taunt` hook has no attacker argument, so (like
     * Trailblazer·Preservation and Yunli) any living enemy carrying Mydei's 嘲諷 forces enemy
     * single-target attacks onto Mydei — an approximation when only the target + neighbours are
     * taunted.
     */
    taunt: (ctx, self) => {
      if (!ctx.alive(self)) return false;
      for (let i = 0; i < ctx.count(); i++) {
        if (!ctx.isEnemy(i) || !ctx.alive(i)) continue;
        const s = ctx.status(i, TAUNT);
        if (s && s.source === self) return true;
      }
      return false;
    },
    /** A4 三十僭主: immune to control debuffs while in 【血仇】. */
    immune: (ctx, self, spec) => stateOf(ctx, self).vendetta && spec.kind === 'control',
    /**
     * Talent lethal-hit protection + A2 水與泥土:
     *  - in 【血仇】, a lethal hit never knocks Mydei out;
     *  - A2 (up to 3 times per battle) keeps 【血仇】 active;
     *  - otherwise he clears Charge, exits 【血仇】 and heals 50% of his reverted Max HP.
     * Approximation/interpretation: A2 only says he "will not exit Vendetta"; the base Talent's
     * Charge clear and heal still happen in both branches.
     */
    preventDeath: (ctx, self, target) => {
      if (target !== self) return false;
      const st = stateOf(ctx, self);
      if (!st.vendetta) return false;
      const l = lv(ctx, self, 'talent');
      const healRatio = sv(char, 'talent', l, 3);
      st.charge = 0;
      st.pendingGodslayer = false;
      ctx.touch(self);
      if (st.a2Uses < A2_LIMIT) {
        st.a2Uses += 1;
        ctx.touch(self);
        ctx.heal(self, self, {}, healRatio * maxHpOf(ctx, self));
        ctx.note(`行跡·水與泥土：免於倒下並保持【血仇】（${st.a2Uses}/${A2_LIMIT}），清空充能並回復 ${(healRatio * 100).toFixed(0)}% 生命`);
      } else {
        exitVendetta(ctx, self);
        ctx.heal(self, self, {}, healRatio * maxHpOf(ctx, self));
        ctx.note(`受到致命攻擊：清空充能、退出【血仇】並回復 ${(healRatio * 100).toFixed(0)}% 生命`);
      }
      return true;
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      if (event.type === 'battleStart') {
        // A6 血祥罩衫: snapshot at battle start (before E6's battle-start 【血仇】; community notes
        // say the snapshot is pre-Vendetta, but the simultaneous-trigger order is an approximation).
        // Count at most 4,000 HP above 4,000; continuous per-100-HP scale (integer-step rounding
        // per 100 HP is not modelled).
        const counted = Math.min(4000, Math.max(0, maxHpOf(ctx, self) - 4000));
        const steps = counted / 100;
        st.a6Cr = 0.012 * steps;
        st.a6Charge = 0.025 * steps;
        st.a6Heal = 0.0075 * steps;
        ctx.touch(self);
        if (eid(ctx, self) >= 6) enterVendetta(ctx, self, true);
        return;
      }
      if (event.type === 'hpLoss' && event.unit === self && event.amount > 0) {
        // Lethal HP loss (HP already 0) is handled by preventDeath, which clears Charge anyway;
        // skipping it avoids queuing a Godslayer extra turn on the killing blow.
        if (ctx.alive(self) && ctx.unit(self).hp > 0) {
          const maxHp = maxHpOf(ctx, self);
          if (maxHp > 0) {
            let gained = (event.amount / maxHp) * 100; // 1% max HP lost = 1 Charge
            // A6: Charge from damage dealt by enemy targets is increased.
            if (event.source >= 0 && event.source < ctx.count() && ctx.isEnemy(event.source)) gained *= 1 + st.a6Charge;
            addCharge(ctx, self, gained);
          }
        }
        return;
      }
      if (event.type === 'heal' && event.target === self && event.amount > 0) {
        // E2: while in 【血仇】, 40% of healing received converts into Charge, capped at 40 per
        // "any unit acts" window.
        if (ctx.alive(self) && st.vendetta && eid(ctx, self) >= 2) {
          const room = Math.max(0, E2_HEAL_CAP - st.e2Converted);
          const conv = Math.min(event.amount * 0.4, room);
          if (conv > 1e-9) {
            st.e2Converted += conv;
            ctx.touch(self);
            addCharge(ctx, self, conv);
            ctx.note(`星魂2·紛爭見證屍骸的喉鳴：治療轉化為 ${conv.toFixed(1)} 點充能（本次行動累計 ${st.e2Converted.toFixed(1)}/40）`);
          }
        }
        return;
      }
      if (event.type === 'afterAction') {
        // E2: "任意單位行動後重置可累積的充能" — reset on any unit's turn action. (Approximation:
        // ultimates used outside a turn do not emit `afterAction`.)
        if (st.e2Converted !== 0) {
          st.e2Converted = 0;
          ctx.touch(self);
        }
        return;
      }
      if (event.type === 'afterAttack' && ctx.def(event.unit).side === 'enemy' && event.targets.includes(self) && ctx.alive(self)) {
        // E4 號角驚覺緘默的狂獅: while in 【血仇】, after being attacked by an enemy, heal 10% max HP.
        if (eid(ctx, self) >= 4 && st.vendetta) ctx.heal(self, self, {}, 0.1 * maxHpOf(ctx, self));
        return;
      }
      if (event.type === 'unitDown' && event.unit === self) {
        st.vendetta = false;
        st.charge = 0;
        st.pendingGodslayer = false;
        st.castingGodslayer = false;
      }
    },
  };
}
