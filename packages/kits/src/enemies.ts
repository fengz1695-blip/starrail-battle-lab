import type { Ability, Ctx, Element, Kit, UnitDef } from '../../engine/src/index.ts';
import { computeEnemyStats, getEnemy, getEnemyWiki, type EnemyData, type EnemyWikiData } from '../../data/src/index.ts';
import { atkHit, tryDebuff } from './helpers.ts';

export interface EnemyBuildOptions {
  enemyId: string;
  level?: number;
  /** Wave growth multiplier (scenario "成長加成"). */
  growth?: number;
  hardGroup?: number;
  eliteGroup?: number;
  name?: string;
  /** Exact HP of one unit (total across phases for a multi-phase boss), overriding the computed value. */
  unitHp?: number;
  hpMult?: number;
  atkMult?: number;
  dmgBoost?: number;
  dmgReduction?: number;
  controlImmune?: boolean;
}

const RANK_TYPE: Record<string, 'normal' | 'elite' | 'boss'> = {
  Minion: 'normal',
  MinionLv2: 'normal',
  Elite: 'elite',
  LittleBoss: 'boss',
  BigBoss: 'boss',
};

type SkillLite = { name: string; tag: string; desc: string };

/**
 * Skill list in effect for the phase `phaseIndex` (0-based). Phase 1 uses the base skill list;
 * later phases use the wiki's 阶段N list when the page provides one (falling back to the newest
 * earlier phase, then to the base list).
 */
function skillsAtPhase(wiki: EnemyWikiData | undefined, phaseIndex: number): SkillLite[] {
  if (!wiki) return [];
  const phaseNumber = phaseIndex + 1;
  let chosen: { phase: number; skills: SkillLite[] } | null = null;
  for (const entry of wiki.skillPhases ?? []) {
    if (entry.phase <= phaseNumber && (!chosen || entry.phase > chosen.phase)) chosen = entry;
  }
  return chosen ? chosen.skills : wiki.skills;
}

interface PhaseFlags {
  count: number;
  hasAoe: boolean;
  hasBlast: boolean;
  slows: boolean;
  burns: boolean;
}

function flagsOf(skills: SkillLite[]): PhaseFlags {
  const tags = skills.map((s) => s.tag).join(' ');
  const desc = skills.map((s) => s.desc).join(' ');
  return {
    count: skills.length,
    hasAoe: /群攻/.test(tags),
    hasBlast: /扩散/.test(tags),
    slows: /速度降低|减速|降低速度/.test(desc),
    burns: /灼烧/.test(desc),
  };
}

/** Weighted random living ally target: a taunt overrides everything, then AGGRO weights (path base + buffs). */
function pickAlly(ctx: Ctx, self: number): number {
  const list = ctx.enemiesOf(self);
  if (list.length === 0) return -1;
  const taunted = list.filter((t) => ctx.taunt(t));
  const pool = taunted.length ? taunted : list;
  let total = 0;
  const weights = pool.map((t) => {
    const w = Math.max(0.01, ctx.stats(t).AGGRO ?? 1);
    total += w;
    return w;
  });
  let r = ctx.random() * total;
  for (let k = 0; k < pool.length; k++) {
    r -= weights[k];
    if (r <= 0) return pool[k];
  }
  return pool[pool.length - 1];
}

/**
 * Enemy AI generated from what the game data and the wiki describe for the enemy: its attack
 * element, whether the current phase's kit has single-target / blast / AoE moves, and whether
 * that phase's skill text mentions slow or burn. Damage multipliers follow the standard enemy
 * attack budget (basic 100% ATK, AoE 75–90%, blast 70%/35%, heavy single 150%) because the
 * wikis publish only qualitative descriptions — see docs/VALIDATION.md.
 */
function enemyKit(enemy: EnemyData, type: 'normal' | 'elite' | 'boss', element: Element, cfg: EnemyBuildOptions): Kit {
  const wiki = getEnemyWiki(enemy.name);
  const flagsAt = (ctx: Ctx, self: number): PhaseFlags => flagsOf(skillsAtPhase(wiki, ctx.unit(self).phase));
  const cadence = type === 'boss' ? 2 : type === 'elite' ? 3 : 4;
  const specialMult = type === 'boss' ? 0.9 : 0.75;
  const heavyMult = type === 'boss' ? 1.8 : 1.5;

  const single: Ability = {
    id: 'basic',
    kind: 'basic',
    name: '普通攻擊',
    energy: 0,
    sp: 0,
    use: (ctx, self) => {
      const target = pickAlly(ctx, self);
      if (target < 0) return;
      ctx.attack(self, target, atkHit(element, 'basic', 1.0, 0, { name: '普通攻擊' }), 'basic', '普通攻擊');
    },
  };
  const special: Ability = {
    id: 'skill',
    kind: 'skill',
    name: '特殊攻擊',
    energy: 0,
    sp: 0,
    use: (ctx, self) => {
      const allies = ctx.enemiesOf(self);
      if (allies.length === 0) return;
      const flags = flagsAt(ctx, self);
      let targets: number[] = [];
      if (flags.hasAoe) {
        targets = allies;
        ctx.attack(self, targets, atkHit(element, 'skill', specialMult, 0, { name: '全體攻擊' }), 'skill', '全體攻擊');
      } else if (flags.hasBlast) {
        const main = pickAlly(ctx, self);
        // Blast: the main target plus its lineup neighbours on both sides.
        const at = allies.indexOf(main);
        const sides = [allies[at - 1], allies[at + 1]].filter((t): t is number => t !== undefined && t !== main);
        targets = [main, ...sides];
        ctx.attack(self, main, atkHit(element, 'skill', specialMult, 0, { name: '擴散攻擊' }), 'skill', '擴散攻擊');
        for (const s of sides) if (ctx.alive(s)) ctx.attack(self, s, atkHit(element, 'skill', specialMult * 0.5, 0, { name: '擴散攻擊' }), 'skill', '擴散攻擊');
      } else {
        const main = pickAlly(ctx, self);
        targets = [main];
        ctx.attack(self, main, atkHit(element, 'skill', heavyMult, 0, { name: '強力攻擊' }), 'skill', '強力攻擊');
      }
      for (const t of targets) {
        if (!ctx.alive(t)) continue;
        if (flags.slows) tryDebuff(ctx, self, t, { id: 'enemy:slow', name: '減速', kind: 'debuff', stats: { SPD_P: -0.15 }, turns: 2 }, 1.0);
        if (flags.burns) tryDebuff(ctx, self, t, { id: 'enemy:burn', name: '灼燒', kind: 'dot', turns: 2, dot: { element: 'Fire', name: '灼燒', scaling: { ATK: 0.5 } } }, 1.0);
      }
    },
  };

  return {
    id: `enemykit:${enemy.id}`,
    name: enemy.name,
    abilities: { basic: single, skill: special },
    options: () => [{ ability: 'basic', targets: [] }, { ability: 'skill', targets: [] }],
    decide: (ctx: Ctx, self: number) => {
      const turns = ctx.unit(self).turns;
      const flags = flagsAt(ctx, self);
      const useSpecial = turns > 0 && turns % cadence === 0 && flags.count > 1;
      return { ability: useSpecial ? 'skill' : 'basic', targets: [] };
    },
    modifyHit: (_ctx, _self, mods) => {
      // Scenario-level enemy damage bonus (e.g. a stage buff).
      if (cfg.dmgBoost) mods.dmgBoost += cfg.dmgBoost;
    },
  };
}

export function buildEnemyUnit(cfg: EnemyBuildOptions, order: number): UnitDef {
  const enemy = getEnemy(cfg.enemyId);
  if (!enemy) throw new Error(`未找到敵人 ${cfg.enemyId}`);
  const level = cfg.level ?? 85;
  const stats = computeEnemyStats(enemy.id, { level, growth: cfg.growth ?? 1, hardGroup: cfg.hardGroup, eliteGroup: cfg.eliteGroup });
  if (!stats) throw new Error(`無法計算敵人數值 ${cfg.enemyId}`);
  const wiki = getEnemyWiki(enemy.name);
  const type = RANK_TYPE[enemy.rank] ?? 'normal';
  const element: Element = wiki?.attackElement ?? 'Physical';
  // HP: an explicit `unitHp` (scenario rosters) wins; a multi-phase boss splits it across its
  // phase bars by the PhaseList ratios. Multi-phase bosses: every phase is its own HP bar; the
  // unit's base HP is the first phase.
  let phaseHps: number[];
  if (cfg.unitHp !== undefined) {
    const total = Math.max(1, Math.round(cfg.unitHp * (cfg.hpMult ?? 1)));
    if (stats.phaseHps.length > 1) {
      const sum = stats.phaseHps.reduce((a, b2) => a + b2, 0);
      phaseHps = stats.phaseHps.map((r) => Math.max(1, Math.round((total * r) / sum)));
      phaseHps[phaseHps.length - 1] += total - phaseHps.reduce((a, b2) => a + b2, 0);
    } else {
      phaseHps = [total];
    }
  } else {
    const hpMult = cfg.hpMult ?? 1;
    phaseHps = stats.phaseHps.map((value) => Math.max(1, Math.round(value * hpMult)));
  }
  const phases = phaseHps.length > 1 ? phaseHps : undefined;
  const atk = Math.max(1, Math.round(stats.atk * (cfg.atkMult ?? 1)));
  return {
    key: `enemy:${enemy.id}:${order}`,
    name: cfg.name ?? enemy.name,
    side: 'enemy',
    order,
    element,
    level,
    base: { HP: phaseHps[0], ATK: atk, DEF: stats.def, SPD: stats.spd },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    kit: enemyKit(enemy, type, element, cfg),
    enemy: {
      maxToughness: stats.maxToughness,
      weaknesses: stats.weaknesses,
      res: stats.resistances,
      effectRes: stats.effectRes,
      dmgReduction: cfg.dmgReduction ?? 0,
      controlImmune: cfg.controlImmune ?? type === 'boss',
      rank: type,
      phases,
    },
  };
}

/** Default enemy of the demo scenario. */
export const DEMO_ENEMY_ID = '501211002';
