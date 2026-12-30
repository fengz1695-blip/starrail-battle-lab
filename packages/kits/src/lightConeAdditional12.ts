import type { Ctx, Module } from '../../engine/src/index.ts';
import { scalingParam, type LightConeData } from '../../data/src/index.ts';
import { modState } from './helpers.ts';

/**
 * Thirteenth batch: the 4.8 ZZZ-collab 5-star cones.
 *  - 23066 雨天請勿排班 (Destruction): leading CRIT DMG / ERR stay in `lightConeStaticStats`; the
 *    module adds 【零食】 (Basic → 2 turns, ATK +sp(2)), 【冰飲】 (battle start / Ultimate → 3 turns),
 *    and Basic/Ultimate DEF ignore while holding 冰飲 (sp(3)) plus extra ignore while holding both
 *    (【好心情】, sp(4)).
 *  - 23067 閃亮如她 (Harmony): leading ATK% static; after the wearer's Ultimate, all ally targets
 *    advance sp(1) (24%) and the wearer gains 【你我的旋律】 (all ally targets CRIT DMG +sp(2) for
 *    sp(3) = 4 turns, ticking at the wearer's turn start).
 */
export function additionalLightConeModules12(lc: LightConeData, superimposition: number): Module[] | null {
  const s = superimposition;
  const sp = (variant: number): number => scalingParam(lc.skill?.params, variant, s);

  switch (lc.id) {
    // 23066 雨天請勿排班
    case '23066': {
      const ATK = sp(2);
      const IGN_DRINK = sp(3);
      const IGN_BOTH = sp(4);
      const SNACK = 'lc:23066:snack';
      const DRINK = 'lc:23066:drink';
      return [
        {
          id: 'lc:23066',
          name: lc.name,
          stats: (ctx, self) => (ctx.status(self, SNACK) ? { ATK_P: ATK } : undefined),
          modifyHit: (ctx, self, mods, _target, hit) => {
            if (hit.kind !== 'basic' && hit.kind !== 'ult') return;
            const drink = ctx.status(self, DRINK) !== undefined;
            if (!drink) return;
            mods.defIgnore += IGN_DRINK;
            if (ctx.status(self, SNACK)) mods.defIgnore += IGN_BOTH; // 【好心情】
          },
          on: (event, ctx, self) => {
            if (event.type === 'abilityStart' && event.unit === self && event.kind === 'basic') {
              ctx.apply(self, { id: SNACK, name: '零食', kind: 'buff', turns: 2 }, self);
            } else if (event.type === 'battleStart' && ctx.alive(self)) {
              ctx.apply(self, { id: DRINK, name: '冰飲', kind: 'buff', turns: 3 }, self);
            } else if (event.type === 'ult' && event.unit === self) {
              ctx.apply(self, { id: DRINK, name: '冰飲', kind: 'buff', turns: 3 }, self);
            }
          },
        },
      ];
    }
    // 23067 閃亮如她
    case '23067': {
      const ADV = sp(1);
      const CD = sp(2);
      const TURNS = Math.max(1, Math.round(sp(3)));
      const MELODY = 'lc:23067:melody';
      const applyMelody = (ctx: Ctx, self: number, target: number, remaining: number): void => {
        const inst = ctx.apply(target, { id: MELODY, name: '你我的旋律', kind: 'buff', stats: { CD }, manualTurns: true, durationLabel: `${TURNS}回合` }, self);
        inst.stats = { CD };
        inst.remaining = remaining;
        ctx.touch(target);
      };
      return [
        {
          id: 'lc:23067',
          name: lc.name,
          on: (event, ctx, self) => {
            const st = modState<{ left: number }>(ctx, self, 'lc:23067');
            if (event.type === 'abilityEnd' && event.unit === self && event.kind === 'ult') {
              st.left = TURNS;
              const targets = ctx.teamTargetsOf(self);
              for (const a of targets) {
                if (ctx.alive(a)) applyMelody(ctx, self, a, TURNS);
              }
              for (const a of targets) ctx.advance(a, ADV);
              ctx.note(`${lc.name}：我方全體行動提前 ${(ADV * 100).toFixed(0)}%，獲得【你我的旋律】暴擊傷害 +${(CD * 100).toFixed(0)}%（${TURNS} 回合）`);
            } else if (event.type === 'turnStart' && !event.extra && event.unit === self) {
              const left = st.left ?? 0;
              if (left <= 0) return;
              const next = left - 1;
              st.left = next;
              for (let i = 0; i < ctx.count(); i++) {
                if (!ctx.status(i, MELODY)) continue;
                if (next <= 0) ctx.removeStatus(i, MELODY);
                else {
                  const inst = ctx.status(i, MELODY);
                  if (inst) {
                    inst.remaining = next;
                    ctx.touch(i);
                  }
                }
              }
            } else if (event.type === 'memospriteSummon' && (st.left ?? 0) > 0) {
              if (ctx.def(event.master).side === 'ally') applyMelody(ctx, self, event.unit, st.left ?? 0);
            } else if (event.type === 'unitDown' && event.unit === self) {
              for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, MELODY);
            }
          },
        },
      ];
    }
    default:
      return null;
  }
}
