import type { Ctx, Element, Module, Stats } from '../../engine/src/index.ts';
import { scalingParam, type LightConeData } from '../../data/src/index.ts';
import { modState } from './helpers.ts';

/**
 * Twelfth batch: the five Remembrance 5-star cones (23036, 23040, 23042, 23049, 23052) and the
 * assist-skill Erudition cone 23060. The leading unconditional stats (base SPD / SPD% / HP%) are
 * still extracted by `lightConeStaticStats`; the modules below add only the conditional parts.
 * The 23049 team-wide "all allied memosprites ignore DEF" part is a team aura in `team.ts`.
 */
export function additionalLightConeModules11(lc: LightConeData, superimposition: number): Module[] | null {
  const s = superimposition;
  const sp = (variant: number): number => scalingParam(lc.skill?.params, variant, s);

  switch (lc.id) {
    // 23036 將光陰織成黃金 (Remembrance): base SPD static. After the wearer or the wearer's memosprite attacks, the
    // wearer gains 1 織錦 (max sp(1) = 6): each stack gives the wearer and their memosprite CRIT DMG +sp(3)
    // (9–15%); at max stacks each stack also gives Basic DMG +sp(2) (9–15%).
    case '23036': {
      const MAX = Math.max(1, Math.round(sp(1)));
      const CD_PER = sp(3);
      const BASIC_PER = sp(2);
      const MARK = 'lc:23036:weave';
      const stacks = (ctx: Ctx, self: number): number => ctx.status(self, MARK)?.stacks ?? 0;
      return [
        {
          id: 'lc:23036',
          name: lc.name,
          stats: (ctx, self) => {
            const n = stacks(ctx, self);
            return n > 0 ? { CD: n * CD_PER } : undefined;
          },
          modifyHit: (ctx, self, mods, _target, hit) => {
            const n = stacks(ctx, self);
            if (n > 0 && n >= MAX && hit.kind === 'basic') mods.dmgBoost += n * BASIC_PER;
          },
          modifyMemospriteHit: (ctx, self, _memo, mods, _target, hit) => {
            const n = stacks(ctx, self);
            if (n <= 0) return;
            mods.critDmg += n * CD_PER;
            if (n >= MAX && hit.kind === 'basic') mods.dmgBoost += n * BASIC_PER;
          },
          on: (event, ctx, self) => {
            if (event.type !== 'afterAttack') return;
            const d = ctx.def(event.unit);
            const own = event.unit === self || (d.memosprite === true && d.master === self);
            if (!own) return;
            ctx.apply(self, { id: MARK, name: '織錦', kind: 'buff', maxStacks: MAX, manualTurns: true, durationLabel: '攻擊後疊加' }, self);
          },
        },
      ];
    }
    // 23040 讓告別，更美一點 (Remembrance): HP% static. When the wearer or their memosprite loses HP during its own
    // turn, the wearer gains 冥花 (sp(2) = 2 turns): the wearer and their memosprite ignore sp(1) (30–50%) DEF.
    // When the wearer's memosprite disappears, the wearer advances sp(3) (12–24%); once per reset by the wearer's Ultimate.
    case '23040': {
      const IGNORE = sp(1);
      const TURNS = Math.max(1, Math.round(sp(2)));
      const ADV = sp(3);
      const MARK = 'lc:23040:flower';
      return [
        {
          id: 'lc:23040',
          name: lc.name,
          modifyHit: (ctx, self, mods) => {
            if (ctx.status(self, MARK)) mods.defIgnore += IGNORE;
          },
          modifyMemospriteHit: (ctx, self, _memo, mods) => {
            if (ctx.status(self, MARK)) mods.defIgnore += IGNORE;
          },
          on: (event, ctx, self) => {
            const st = modState<{ used: number }>(ctx, self, 'lc:23040');
            if (event.type === 'hpLoss') {
              if (event.amount <= 0) return;
              const d = ctx.def(event.unit);
              const own = event.unit === self || (d.memosprite === true && d.master === self);
              // "在自身回合內": the unit losing HP is the unit currently taking its turn.
              if (!own || ctx.st.current !== event.unit) return;
              ctx.apply(self, { id: MARK, name: '冥花', kind: 'buff', turns: TURNS }, self);
            } else if (event.type === 'memospriteDisappear' && event.master === self) {
              const used = st.used ?? 0;
              if (used < 1) {
                st.used = used + 1;
                ctx.advance(self, ADV);
              }
            } else if (event.type === 'ult' && event.unit === self) {
              st.used = 0;
            }
          },
        },
      ];
    }
    // 23042 願虹光永駐天空 (Remembrance): SPD% static. When the wearer uses Basic / Skill / Ultimate, all allies lose
    // sp(1) (1–2%) of their current HP. The wearer's memosprite's next attack deals one extra instance to each
    // attack target equal to sp(5) (250–500%) of the total HP consumed, based on the memosprite's stats; then the
    // total is cleared. When the memosprite uses a memosprite skill, enemies take +sp(3) (18–36%) DMG for sp(4) (2) turns.
    case '23042': {
      const RATIO = sp(1);
      const VULN = sp(3);
      const TURNS = Math.max(1, Math.round(sp(4)));
      const MULT = sp(5);
      const VULN_ID = 'lc:23042:vuln';
      return [
        {
          id: 'lc:23042',
          name: lc.name,
          on: (event, ctx, self) => {
            const st = modState<{ pool: number }>(ctx, self, 'lc:23042');
            if (event.type === 'abilityStart' && event.unit === self && (event.kind === 'basic' || event.kind === 'skill' || event.kind === 'ult')) {
              let total = 0;
              // 我方全體 (every ally target: characters and deployed memosprites) loses RATIO of its current HP; no per-unit floor.
              for (const a of ctx.teamTargetsOf(self)) {
                if (!ctx.alive(a)) continue;
                const hp = ctx.unit(a).hp;
                const amount = hp * RATIO;
                if (amount > 0) total += ctx.consumeHp(a, amount, self);
              }
              if (total > 0) {
                st.pool = (st.pool ?? 0) + total;
                ctx.touch(self);
              }
            } else if (event.type === 'afterAttack') {
              const d = ctx.def(event.unit);
              if (!(d.memosprite === true && d.master === self)) return;
              const pool = st.pool ?? 0;
              if (pool <= 0) return;
              st.pool = 0;
              ctx.touch(self);
              const memo = event.unit;
              const element = (ctx.def(memo).element ?? 'Physical') as Element;
              for (const t of event.targets) {
                if (ctx.alive(t) && ctx.isEnemy(t)) {
                  ctx.hit(memo, t, { element, kind: 'additional', baseOverride: pool * MULT, name: `${lc.name}·附加傷害` });
                }
              }
            } else if (event.type === 'memospriteSkill' && event.master === self) {
              for (const t of ctx.enemiesOf(self)) {
                if (ctx.alive(t)) {
                  ctx.apply(t, { id: VULN_ID, name: `${lc.name}·易傷`, kind: 'debuff', stats: { VULN }, turns: TURNS, unique: true }, self);
                }
              }
            }
          },
        },
      ];
    }
    // 23049 致長夜的星光 (Remembrance): HP% static. When the wearer's memosprite uses a memosprite skill, the wearer
    // gains 夜色. While the wearer holds 夜色: the wearer and their memosprite deal +sp(2) (30–60%) DMG (and, through
    // the team.ts aura, all allied memosprites ignore sp(1) = 20–30% DEF). When the memosprite disappears the wearer
    // restores sp(3) (8–16) Energy.
    case '23049': {
      const DMG = sp(2);
      const ENERGY = Math.round(sp(3));
      const NIGHT = 'lc:23049:night';
      return [
        {
          id: 'lc:23049',
          name: lc.name,
          stats: (ctx, self) => (ctx.status(self, NIGHT) ? { DMG_P: DMG } : undefined),
          modifyMemospriteHit: (ctx, self, _memo, mods) => {
            if (ctx.status(self, NIGHT)) mods.dmgBoost += DMG;
          },
          on: (event, ctx, self) => {
            if (event.type === 'memospriteSkill' && event.master === self) {
              ctx.apply(self, { id: NIGHT, name: '夜色', kind: 'buff', manualTurns: true, durationLabel: '憶靈施放技能後' }, self);
            } else if (event.type === 'memospriteDisappear' && event.master === self) {
              ctx.restoreEnergy(self, ENERGY, lc.name);
            }
          },
        },
      ];
    }
    // 23052 愛如此刻永恆 (Remembrance): SPD% static. When the wearer's memosprite uses a memosprite skill on an ally it
    // gains 空白 (enemies take +sp(2) = 10–18% DMG); on an enemy it gains 詩行 (all allies' CRIT DMG +sp(1) = 16–28%).
    // While the memosprite holds both, both effects are enhanced by +sp(3) (60–80%).
    case '23052': {
      const CD = sp(1);
      const VULN = sp(2);
      const PLUS = sp(3);
      const BLANK = 'lc:23052:blank';
      const LINE = 'lc:23052:line';
      const BLANK_EFF = 'lc:23052:blankEff';
      const LINE_EFF = 'lc:23052:lineEff';
      const sync = (ctx: Ctx, self: number): void => {
        let hasBlank = false;
        let hasLine = false;
        for (let i = 0; i < ctx.count(); i++) {
          const d = ctx.def(i);
          if (!(d.memosprite === true && d.master === self) || !ctx.alive(i)) continue;
          if (ctx.status(i, BLANK)) hasBlank = true;
          if (ctx.status(i, LINE)) hasLine = true;
        }
        const mult = hasBlank && hasLine ? 1 + PLUS : 1;
        const put = (target: number, id: string, name: string, kind: 'buff' | 'debuff', stats: Stats): void => {
          const inst = ctx.apply(target, { id, name, kind, stats, manualTurns: true, unique: true, durationLabel: '憶靈持有【空白】／【詩行】期間' }, self);
          inst.stats = stats;
          ctx.touch(target);
        };
        for (let i = 0; i < ctx.count(); i++) {
          const d = ctx.def(i);
          if (d.side === 'enemy') {
            if (hasBlank && ctx.alive(i)) put(i, BLANK_EFF, `${lc.name}·空白`, 'debuff', { VULN: VULN * mult });
            else ctx.removeStatus(i, BLANK_EFF);
          } else if (!d.summon || d.memosprite) {
            // 我方全體 (characters and deployed memosprites; countdown markers excluded).
            if (hasLine && ctx.alive(i)) put(i, LINE_EFF, `${lc.name}·詩行`, 'buff', { CD: CD * mult });
            else ctx.removeStatus(i, LINE_EFF);
          }
        }
      };
      return [
        {
          id: 'lc:23052',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type === 'memospriteSkill' && event.master === self) {
              const id = event.allyTargeted ? BLANK : LINE;
              if (!ctx.status(event.unit, id)) {
                ctx.apply(event.unit, { id, name: lc.name, kind: 'buff', manualTurns: true, durationLabel: '憶靈持有' }, self);
              }
              sync(ctx, self);
            } else if (event.type === 'memospriteDisappear' && event.master === self) {
              ctx.removeStatus(event.unit, BLANK);
              ctx.removeStatus(event.unit, LINE);
              sync(ctx, self);
            } else if (event.type === 'unitDown' && event.unit === self) {
              for (let i = 0; i < ctx.count(); i++) {
                ctx.removeStatus(i, BLANK_EFF);
                ctx.removeStatus(i, LINE_EFF);
              }
            }
          },
        },
      ];
    }
    // 23060 當一顆星照亮夜空 (Erudition, assist-skill cone): the wearer's damage ignores sp(6) (32–48%) DEF. When the
    // wearer uses an Assist Skill, restore sp(1) (6) Energy and gain 啟航 for 2 turns (max sp(2) = 3 stacks): each stack
    // gives Assist Skill DMG +sp(3) (20–40%); at ≥ sp(4) (3) stacks each stack also gives Ultimate DMG +sp(5) (20–40%).
    case '23060': {
      const ENERGY = Math.round(sp(1));
      const MAX = Math.max(1, Math.round(sp(2)));
      const ASSIST = sp(3);
      const THRESH = Math.max(1, Math.round(sp(4)));
      const ULT = sp(5);
      const PEN = sp(6);
      const SAIL = 'lc:23060:sail';
      const stacks = (ctx: Ctx, self: number): number => ctx.status(self, SAIL)?.stacks ?? 0;
      return [
        {
          id: 'lc:23060',
          name: lc.name,
          stats: () => ({ DEF_PEN: PEN }),
          modifyHit: (ctx, self, mods, _target, hit) => {
            const n = stacks(ctx, self);
            if (n <= 0) return;
            if (hit.tags?.includes('assist')) mods.dmgBoost += n * ASSIST;
            if (hit.kind === 'ult' && n >= THRESH) mods.dmgBoost += n * ULT;
          },
          on: (event, ctx, self) => {
            if (event.type !== 'assistSkill' || event.unit !== self) return;
            ctx.restoreEnergy(self, ENERGY, lc.name);
            ctx.apply(self, { id: SAIL, name: '啟航', kind: 'buff', maxStacks: MAX, turns: 2 }, self);
          },
        },
      ];
    }
    default:
      return null;
  }
}
