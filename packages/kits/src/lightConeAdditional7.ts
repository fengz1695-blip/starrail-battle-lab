import type { Module } from '../../engine/src/index.ts';
import { scalingParam, type LightConeData } from '../../data/src/index.ts';
import { chance, hasAnyShield, hasWeakness, modState } from './helpers.ts';

/** Eighth batch (more 4-star conditional cones). */
export function additionalLightConeModules7(lc: LightConeData, superimposition: number): Module[] | null {
  const s = superimposition;
  const sp = (variant: number): number => scalingParam(lc.skill?.params, variant, s);
  switch (lc.id) {
    // 21010 論劍 (Hunt): repeated hits on the same enemy ramp DMG +sp(0)% per stack (max sp(1)); switching target clears the bonus.
    case '21010': {
      const id = 'lc:21010';
      interface St {
        target: number;
        stacks: number;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ target: -1, stacks: 0 }),
          modifyHit: (ctx, self, mods, target) => {
            const st = modState<St>(ctx, self, id);
            if (target === st.target && st.stacks > 0) mods.dmgBoost += sp(0) * Math.min(Math.round(sp(1)), st.stacks);
          },
          on: (event, ctx, self) => {
            if (event.type !== 'afterAttack' || event.unit !== self) return;
            const t = event.targets.find((x) => ctx.alive(x) && ctx.isEnemy(x));
            if (t === undefined) return;
            const st = modState<St>(ctx, self, id);
            if (t === st.target) st.stacks = Math.min(Math.round(sp(1)), st.stacks + 1);
            else {
              st.target = t;
              st.stacks = 1;
            }
          },
        },
      ];
    }
    // 21011 與行星相會 (Harmony): allies with the wearer's element deal +sp(0) DMG.
    case '21011': {
      return [
        {
          id: 'lc:21011',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'battleStart') return;
            const el = ctx.def(self).element;
            for (const a of ctx.alliesOf(self)) {
              if (ctx.alive(a) && ctx.def(a).element === el) ctx.apply(a, { id: 'lc:21011:match', name: lc.name, kind: 'buff', stats: { DMG_P: sp(0) }, unique: true, durationLabel: '進入戰鬥後' }, self);
            }
          },
        },
      ];
    }
    // 21014 此時恰好 (Abundance): RES static; healing bonus = RES × sp(1), capped at sp(2).
    case '21014': {
      return [
        {
          id: 'lc:21014',
          name: lc.name,
          statsFrom: (_ctx, _self, pool) => {
            const ohb = Math.min(sp(2), (pool.RES ?? 0) * sp(1));
            return ohb > 0 ? { OHB: ohb } : undefined;
          },
        },
      ];
    }
    // 21025 過往未來 (Harmony): after the wearer's Skill, the next other ally to act deals +sp(0) DMG for sp(1) turn.
    case '21025': {
      const id = 'lc:21025';
      interface St {
        pending: boolean;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ pending: false }),
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            if (event.type === 'skill' && event.unit === self) {
              st.pending = true;
            } else if (event.type === 'turnStart' && st.pending && event.unit !== self && ctx.def(event.unit).side === 'ally' && !ctx.def(event.unit).summon) {
              st.pending = false;
              ctx.apply(event.unit, { id: 'lc:21025:dmg', name: lc.name, kind: 'buff', stats: { DMG_P: sp(0) }, turns: Math.max(1, Math.round(sp(1))) }, self);
            }
          },
        },
      ];
    }
    // 21026 汪！散步時間！ (Destruction): ATK static; DMG +sp(1) against enemies in Burn or Bleed (DoT hits included).
    case '21026': {
      return [
        {
          id: 'lc:21026',
          name: lc.name,
          modifyHit: (ctx, _self, mods, target) => {
            if (!ctx.isEnemy(target)) return;
            const has = ctx.unit(target).statuses.some((st) => st.dot && (st.dot.element === 'Fire' || st.dot.element === 'Physical'));
            if (has) mods.dmgBoost += sp(1);
          },
        },
      ];
    }
    // 21027 早餐的儀式感 (Erudition): DMG static; each enemy defeated grants +sp(1) ATK (max sp(2) stacks).
    case '21027': {
      return [
        {
          id: 'lc:21027',
          name: lc.name,
          stats: () => ({ DMG_P: sp(0) }),
          on: (event, ctx, self) => {
            if (event.type === 'unitDown' && ctx.isEnemy(event.unit) && event.source === self) {
              ctx.apply(self, { id: 'lc:21027:atk', name: lc.name, kind: 'buff', stats: { ATK_P: sp(1) }, maxStacks: Math.max(1, Math.round(sp(2))), durationLabel: '本場戰鬥' }, self);
            }
          },
        },
      ];
    }
    // 21028 暖夜不會漫長 (Abundance): HP static; after a Basic ATK or Skill, heal every ally for sp(1)% of THEIR Max HP.
    case '21028': {
      return [
        {
          id: 'lc:21028',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'afterAttack' || event.unit !== self || (event.kind !== 'basic' && event.kind !== 'skill')) return;
            for (const a of ctx.alliesOf(self)) {
              if (!ctx.alive(a)) continue;
              ctx.heal(self, a, {}, ctx.unit(a).maxHp * sp(1));
            }
          },
        },
      ];
    }
    // 21029 後會有期 (Nihility): after a Basic ATK or Skill, one random attacked enemy takes additional DMG equal to sp(0)% ATK.
    case '21029': {
      return [
        {
          id: 'lc:21029',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'afterAttack' || event.unit !== self || (event.kind !== 'basic' && event.kind !== 'skill')) return;
            const hitEnemies = event.targets.filter((t) => ctx.alive(t) && ctx.isEnemy(t));
            if (hitEnemies.length === 0) return;
            const t = hitEnemies[Math.min(hitEnemies.length - 1, Math.floor(ctx.random() * hitEnemies.length))];
            ctx.hit(self, t, { element: ctx.def(self).element, kind: 'additional', scaling: { ATK: sp(0) }, name: lc.name });
          },
        },
      ];
    }
    // 21030 這就是我啦！ (Preservation): DEF static; Ultimate DMG +DEF × sp(1)% against each enemy once per cast.
    case '21030': {
      const id = 'lc:21030';
      interface St {
        seen: Record<string, boolean>;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ seen: {} }),
          modifyHit: (ctx, self, mods, target, hit) => {
            if (hit.kind !== 'ult' || hit.baseOverride !== undefined) return;
            const st = modState<St>(ctx, self, id);
            const key = String(target);
            if (st.seen[key]) return;
            const stats = ctx.stats(self);
            let base = 0;
            for (const [k, v] of Object.entries(hit.scaling ?? {})) base += (v ?? 0) * ((stats as Record<string, number | undefined>)[k] ?? 0);
            if (base <= 0) return;
            st.seen[key] = true;
            mods.baseMult = (mods.baseMult ?? 1) * ((base + (stats.DEF ?? 0) * sp(1)) / base);
          },
          on: (event, ctx, self) => {
            if (event.type === 'abilityStart' && event.unit === self && event.kind === 'ult') modState<St>(ctx, self, id).seen = {};
          },
        },
      ];
    }
    // 21031 重返幽冥 (Hunt): CR static; a CRIT hit has sp(1)% fixed chance to remove one buff from the target (once per attack).
    case '21031': {
      const id = 'lc:21031';
      interface St {
        cleared: boolean;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ cleared: false }),
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            if (event.type === 'afterHit') {
              if (event.source !== self || !event.crit || st.cleared || !ctx.alive(event.target) || !ctx.isEnemy(event.target)) return;
              if (event.kind === 'dot' || event.kind === 'break' || event.kind === 'superBreak') return;
              if (!chance(ctx, sp(1))) return;
              const buff = ctx.unit(event.target).statuses.find((s) => s.kind === 'buff');
              if (!buff) return;
              st.cleared = true;
              ctx.removeStatus(event.target, buff.id);
            } else if (event.type === 'afterAttack' && event.unit === self) {
              st.cleared = false;
            }
          },
        },
      ];
    }
    // 21033 無處可逃 (Destruction): ATK static; defeating an enemy heals the wearer by sp(1)% of ATK.
    case '21033': {
      return [
        {
          id: 'lc:21033',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type === 'unitDown' && ctx.isEnemy(event.unit) && event.source === self && ctx.alive(self)) {
              ctx.heal(self, self, { ATK: sp(1) });
            }
          },
        },
      ];
    }
    // 21034 今日亦是和平的一日 (Erudition): DMG +sp(0)% per point of Max Energy, counting at most sp(1) points.
    case '21034': {
      return [
        {
          id: 'lc:21034',
          name: lc.name,
          modifyHit: (ctx, self, mods) => {
            mods.dmgBoost += Math.min(ctx.def(self).maxEnergy ?? 0, sp(1)) * sp(0);
          },
        },
      ];
    }
    // 21037 最後的贏家 (Hunt): ATK static; each CRIT hit on an enemy grants 好運 (+sp(1) CRIT DMG, max sp(2)); removed at the wearer's turn end.
    case '21037': {
      return [
        {
          id: 'lc:21037',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'afterHit' || event.source !== self || !event.crit || !ctx.isEnemy(event.target)) return;
            if (event.kind === 'dot' || event.kind === 'break' || event.kind === 'superBreak') return;
            ctx.apply(self, { id: 'lc:21037:luck', name: '好運', kind: 'buff', stats: { CD: sp(1) }, maxStacks: Math.max(1, Math.round(sp(2))), turns: 1 }, self);
          },
        },
      ];
    }
    // 21039 織造命運之線 (Preservation): RES static; DMG +sp(2)% per sp(1) DEF, capped at sp(3).
    case '21039': {
      return [
        {
          id: 'lc:21039',
          name: lc.name,
          modifyHit: (ctx, self, mods) => {
            const def = ctx.stats(self).DEF ?? 0;
            mods.dmgBoost += Math.min(sp(3), Math.floor(def / sp(1)) * sp(2));
          },
        },
      ];
    }
    // 21040 銀河淪陷日 (Erudition): ATK static; after an attack, if ≥2 hit enemies are weak to the wearer's element, CD +sp(1) for sp(2) turns.
    case '21040': {
      const id = 'lc:21040';
      interface St {
        targets: number[];
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ targets: [] }),
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            if (event.type === 'afterHit' && event.source === self && ctx.isEnemy(event.target) && event.kind !== 'dot' && event.kind !== 'break' && event.kind !== 'superBreak') {
              if (!st.targets.includes(event.target)) st.targets.push(event.target);
            } else if (event.type === 'afterAttack' && event.unit === self) {
              const el = ctx.def(self).element;
              const count = st.targets.filter((t) => ctx.alive(t) && hasWeakness(ctx, t, el)).length;
              st.targets = [];
              if (count >= 2) ctx.apply(self, { id: 'lc:21040:cd', name: lc.name, kind: 'buff', stats: { CD: sp(1) }, turns: Math.max(1, Math.round(sp(2))) }, self);
            }
          },
        },
      ];
    }
    // 21042 銘記於心的約定 (Destruction): BE static; after the Ultimate, CR +sp(1) for sp(2) turns.
    case '21042': {
      return [
        {
          id: 'lc:21042',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type === 'ult' && event.unit === self) {
              ctx.apply(self, { id: 'lc:21042:cr', name: lc.name, kind: 'buff', stats: { CR: sp(1) }, turns: Math.max(1, Math.round(sp(2))) }, self);
            }
          },
        },
      ];
    }
    // 21043 兩個人的演唱會 (Preservation): DEF static; DMG +sp(1) per ally currently holding a shield.
    case '21043': {
      return [
        {
          id: 'lc:21043',
          name: lc.name,
          modifyHit: (ctx, _self, mods) => {
            let n = 0;
            for (let i = 0; i < ctx.count(); i++) {
              if (ctx.def(i).side === 'ally' && !ctx.def(i).summon && ctx.alive(i) && hasAnyShield(ctx, i)) n++;
            }
            if (n > 0) mods.dmgBoost += sp(1) * n;
          },
        },
      ];
    }
    default:
      return null;
  }
}
