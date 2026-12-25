import type { Module } from '../../engine/src/index.ts';
import { scalingParam, type LightConeData } from '../../data/src/index.ts';
import { modState, tryDebuff } from './helpers.ts';

/** Sixth batch of conditional light cone passives (small set). */
export function additionalLightConeModules5(lc: LightConeData, superimposition: number): Module[] | null {
  const s = superimposition;
  const sp = (variant: number): number => scalingParam(lc.skill?.params, variant, s);
  switch (lc.id) {
    // 23006 只需等待 (Nihility): DMG static; each attack raises SPD by sp(2)% (max sp(3) stacks); hits mark enemies not in 遊絲 with a Lightning DoT (treated as Shock) for sp(4) turns.
    case '23006': {
      return [
        {
          id: 'lc:23006',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'afterAttack' || event.unit !== self || event.kind === 'technique') return;
            ctx.apply(self, { id: 'lc:23006:wind', name: lc.name, kind: 'buff', stats: { SPD_P: sp(2) }, maxStacks: Math.max(1, Math.round(sp(3))), durationLabel: '持續' }, self);
            for (const t of event.targets) {
              if (!ctx.alive(t) || !ctx.isEnemy(t) || ctx.status(t, 'lc:23006:thread')) continue;
              tryDebuff(ctx, self, t, { id: 'lc:23006:thread', name: '遊絲', kind: 'dot', dot: { element: 'Lightning', scaling: { ATK: sp(0) } }, turns: Math.max(1, Math.round(sp(4))), unique: true }, 1);
            }
          },
        },
      ];
    }
    // 23034 回到大地的飛行 (Harmony): Skill/Ult on an ally target restores sp(0) Energy and grants 聖詠 (DMG +sp(1)% per stack, max sp(2), sp(3) turns); every sp(4) such casts restores 1 SP.
    case '23034': {
      const id = 'lc:23034';
      interface St {
        count: number;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ count: 0 }),
          on: (event, ctx, self) => {
            if (!((event.type === 'skill' || event.type === 'ult') && event.unit === self)) return;
            const target = event.targets.find((t) => ctx.alive(t) && ctx.def(t).side === 'ally' && !ctx.def(t).summon);
            if (target === undefined) return;
            ctx.restoreEnergy(self, sp(0), lc.name);
            ctx.apply(target, { id: 'lc:23034:chant', name: '聖詠', kind: 'buff', stats: { DMG_P: sp(1) }, maxStacks: Math.max(1, Math.round(sp(2))), turns: Math.max(1, Math.round(sp(3))) }, self);
            const st = modState<St>(ctx, self, id);
            st.count += 1;
            if (st.count >= Math.max(1, Math.round(sp(4)))) {
              st.count = 0;
              ctx.changeSp(1, self);
            }
          },
        },
      ];
    }
    // 23038 如果時間是一朵花 (Harmony): CD static; battle start restores sp(4) Energy and gains 諭示 (sp(5) turns); after a follow-up restore sp(1) Energy and gain 諭示 (sp(2) turns); while 諭示 is held all allies' CRIT DMG +sp(3).
    case '23038': {
      const ORACLE = 'lc:23038:oracle';
      const grant = (ctx: { apply: (t: number, s: never, src?: number) => unknown; alliesOf: (i: number) => number[]; alive: (i: number) => boolean }, self: number, turns: number): void => {
        const c = ctx as unknown as { apply: (t: number, s: unknown, src?: number) => unknown; alliesOf: (i: number) => number[]; alive: (i: number) => boolean };
        c.apply(self, { id: ORACLE, name: '諭示', kind: 'buff', turns, durationLabel: '諭示期間' }, self);
        for (const a of c.alliesOf(self)) {
          if (c.alive(a)) c.apply(a, { id: 'lc:23038:cd', name: '諭示', kind: 'buff', stats: { CD: sp(3) }, turns }, self);
        }
      };
      return [
        {
          id: 'lc:23038',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type === 'battleStart') {
              ctx.restoreEnergy(self, sp(4), lc.name);
              grant(ctx, self, Math.max(1, Math.round(sp(5))));
            } else if (event.type === 'afterAttack' && event.unit === self && event.kind === 'fua') {
              ctx.restoreEnergy(self, sp(1), lc.name);
              grant(ctx, self, Math.max(1, Math.round(sp(2))));
            }
          },
        },
      ];
    }
    default:
      return null;
  }
}
