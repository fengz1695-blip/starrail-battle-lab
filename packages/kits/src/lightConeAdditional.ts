import type { Module } from '../../engine/src/index.ts';
import { scalingParam, type LightConeData } from '../../data/src/index.ts';
import { modState } from './helpers.ts';

/**
 * Additional light cone passives modelled from the official descriptions (second batch, on top of
 * `lightConeExpansion.ts`). Unconditional leading stats are handled by `lightConeStaticStats`; the
 * modules here add only the conditional / triggered parts.
 */
export function additionalLightConeModules(lc: LightConeData, superimposition: number): Module[] | null {
  const s = superimposition;
  const sp = (variant: number): number => scalingParam(lc.skill?.params, variant, s);
  switch (lc.id) {
    // 23009 到不了的彼岸 (Destruction): after being attacked or consuming own HP, DMG +sp(2); cleared after the wearer attacks.
    case '23009': {
      const id = 'lc:23009';
      interface St {
        ready: boolean;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ ready: false }),
          modifyHit: (ctx, self, mods) => {
            if (modState<St>(ctx, self, id).ready) mods.dmgBoost += sp(2);
          },
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            if (event.type === 'damage' && event.target === self && ctx.def(event.source).side === 'enemy') st.ready = true;
            else if (event.type === 'hpLoss' && event.unit === self && event.consumed) st.ready = true;
            else if (event.type === 'afterAttack' && event.unit === self && event.kind !== 'technique') st.ready = false;
          },
        },
      ];
    }
    // 23010 拂曉之前 (Erudition): CD static; Skill/Ultimate DMG +sp(1); after Skill/Ult gain 【夢身】; the next follow-up consumes it for +sp(2) FUA DMG.
    case '23010': {
      const id = 'lc:23010';
      interface St {
        dream: boolean;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ dream: false }),
          modifyHit: (ctx, self, mods, _target, hit) => {
            if (hit.kind === 'skill' || hit.kind === 'ult') mods.dmgBoost += sp(1);
            if (hit.kind === 'fua' && modState<St>(ctx, self, id).dream) mods.dmgBoost += sp(2);
          },
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            if ((event.type === 'skill' || event.type === 'ult') && event.unit === self) st.dream = true;
            else if (event.type === 'afterAttack' && event.unit === self && event.kind === 'fua') st.dream = false;
          },
        },
      ];
    }
    // 23015 比陽光更明亮的 (Destruction): CR static; after a Basic ATK gain 1 【龍吟】 stack (2 turns, max 2): ATK +sp(3), ERR +sp(4) per stack.
    case '23015': {
      return [
        {
          id: 'lc:23015',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type === 'afterAttack' && event.unit === self && event.kind === 'basic') {
              ctx.apply(self, { id: 'lc:23015:dragon', name: '龍吟', kind: 'buff', stats: { ATK_P: sp(3), ERR: sp(4) }, maxStacks: Math.max(1, Math.round(sp(2))), turns: Math.max(1, Math.round(sp(1))) }, self);
            }
          },
        },
      ];
    }
    // 23016 煩惱著，幸福著 (Hunt): CR static; FUA DMG +sp(1); wearer's FUA marks each target with 【溫馴】 (max sp(3) stacks), each stack +sp(2) CRIT DMG taken from any ally hit.
    case '23016': {
      return [
        {
          id: 'lc:23016',
          name: lc.name,
          modifyHit: (_ctx, _self, mods, _target, hit) => {
            if (hit.kind === 'fua') mods.dmgBoost += sp(1);
          },
          on: (event, ctx, self) => {
            if (event.type === 'afterAttack' && event.unit === self && event.kind === 'fua') {
              for (const t of event.targets) {
                if (ctx.alive(t) && ctx.isEnemy(t)) ctx.apply(t, { id: 'lc:23016:tame', name: '溫馴', kind: 'debuff', stats: { CD_TAKEN: sp(2) }, maxStacks: Math.max(1, Math.round(sp(3))), durationLabel: '持續' }, self);
              }
            }
          },
        },
      ];
    }
    // 23018 片刻，留在眼底 (Erudition): CD static; Ultimate DMG +sp(1)% per point of the wearer's Max Energy, up to sp(2) points.
    case '23018': {
      return [
        {
          id: 'lc:23018',
          name: lc.name,
          modifyHit: (ctx, self, mods, _target, hit) => {
            if (hit.kind === 'ult') mods.dmgBoost += Math.min(ctx.def(self).maxEnergy ?? 0, sp(2)) * sp(1);
          },
        },
      ];
    }
    // 23025 夢應歸於何處 (Destruction): BE static; after the wearer deals Break DMG, the target enters 【潰敗】 (2 turns): SPD −sp(2), and Break DMG from the wearer +sp(1).
    case '23025': {
      const id = 'lc:23025:crush';
      return [
        {
          id: 'lc:23025',
          name: lc.name,
          modifyHit: (ctx, _self, mods, target, hit) => {
            if ((hit.kind === 'break' || hit.kind === 'superBreak') && ctx.status(target, id)) mods.vuln += sp(1);
          },
          on: (event, ctx, self) => {
            if (event.type === 'afterHit' && event.source === self && (event.kind === 'break' || event.kind === 'superBreak') && ctx.alive(event.target) && ctx.isEnemy(event.target)) {
              ctx.apply(event.target, { id, name: '潰敗', kind: 'debuff', stats: { SPD_P: -sp(2) }, turns: Math.max(1, Math.round(sp(3))), unique: true }, self);
            }
          },
        },
      ];
    }
    // 23027 駛向第二次生命 (Hunt): BE static; Break DMG ignores sp(2) DEF; with in-battle BE ≥ sp(1), SPD +sp(3).
    case '23027': {
      return [
        {
          id: 'lc:23027',
          name: lc.name,
          modifyHit: (_ctx, _self, mods, _target, hit) => {
            if (hit.kind === 'break' || hit.kind === 'superBreak') mods.defIgnore += sp(2);
          },
          statsFrom: (_ctx, _self, pool) => ((pool.BE ?? 0) >= sp(1) - 1e-9 ? { SPD_P: sp(3) } : undefined),
        },
      ];
    }
    // 23031 我將，巡徵追獵 (Hunt): CR static; wearer's FUA grants 1 【流光】 (max sp(2)); each stack makes Ultimate DMG ignore sp(1)% DEF; 1 stack removed at the wearer's turn end.
    case '23031': {
      const id = 'lc:23031';
      interface St {
        stacks: number;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ stacks: 0 }),
          modifyHit: (ctx, self, mods, _target, hit) => {
            if (hit.kind === 'ult') mods.defIgnore += sp(1) * modState<St>(ctx, self, id).stacks;
          },
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            if (event.type === 'afterAttack' && event.unit === self && event.kind === 'fua') st.stacks = Math.min(Math.round(sp(2)), st.stacks + 1);
            else if (event.type === 'turnEnd' && event.unit === self) st.stacks = Math.max(0, st.stacks - 1);
          },
        },
      ];
    }
    // 23037 向著不可追問處 (Erudition): CR static; after casting the Ultimate, Skill/Ultimate DMG +sp(3) for sp(4) turns; if the Ultimate spent ≥ sp(2) Energy, restore 1 SP.
    case '23037': {
      const id = 'lc:23037';
      interface St {
        lastCost: number;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ lastCost: 0 }),
          modifyHit: (ctx, self, mods, _target, hit) => {
            if ((hit.kind === 'skill' || hit.kind === 'ult') && ctx.status(self, 'lc:23037:boon')) mods.dmgBoost += sp(3);
          },
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            if (event.type === 'abilityStart' && event.unit === self && event.kind === 'ult') {
              const ability = ctx.def(self).kit.abilities[event.ability];
              st.lastCost = ability?.energyCost ?? ctx.def(self).maxEnergy ?? 0;
            } else if (event.type === 'ult' && event.unit === self) {
              ctx.apply(self, { id: 'lc:23037:boon', name: lc.name, kind: 'buff', turns: Math.max(1, Math.round(sp(4))) }, self);
              // Fall back to Max Energy when the abilityStart cost was not captured (e.g. synthetic events).
              const cost = st.lastCost > 0 ? st.lastCost : ctx.def(self).maxEnergy ?? 0;
              if (cost >= sp(2) - 1e-9) ctx.changeSp(1, self);
              st.lastCost = 0;
            }
          },
        },
      ];
    }
    // 23044 黎明恰如此燃燒 (Destruction): flat SPD static; DMG ignores sp(1) DEF; after the Ultimate gain 【烈陽】 (until turn start): DMG +sp(2).
    case '23044': {
      const id = 'lc:23044';
      interface St {
        sun: boolean;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ sun: false }),
          modifyHit: (ctx, self, mods) => {
            mods.defIgnore += sp(1);
            if (modState<St>(ctx, self, id).sun) mods.dmgBoost += sp(2);
          },
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            if (event.type === 'ult' && event.unit === self) st.sun = true;
            else if (event.type === 'turnStart' && event.unit === self) st.sun = false;
          },
        },
      ];
    }
    default:
      return null;
  }
}
