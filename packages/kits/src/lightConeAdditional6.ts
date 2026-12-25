import type { Module } from '../../engine/src/index.ts';
import { scalingParam, type LightConeData } from '../../data/src/index.ts';
import { modState, tryDebuff } from './helpers.ts';

/** Seventh batch (4-star conditional cones). */
export function additionalLightConeModules6(lc: LightConeData, superimposition: number): Module[] | null {
  const s = superimposition;
  const sp = (variant: number): number => scalingParam(lc.skill?.params, variant, s);
  switch (lc.id) {
    // 21002 餘生的第一天 (Preservation): DEF static; at battle start all allies gain +sp(1) RES.
    case '21002': {
      return [
        {
          id: 'lc:21002',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'battleStart') return;
            for (const a of ctx.alliesOf(self)) {
              if (ctx.alive(a)) ctx.apply(a, { id: 'lc:21002:res', name: lc.name, kind: 'buff', stats: { RES: sp(1) }, unique: true, durationLabel: '進入戰鬥後' }, self);
            }
          },
        },
      ];
    }
    // 21003 唯有沉默 (Hunt): ATK static; CR +sp(1) while there are 2 or fewer enemies on the field.
    case '21003': {
      return [
        {
          id: 'lc:21003',
          name: lc.name,
          stats: (ctx, self) => (ctx.enemiesOf(self).length <= 2 ? { CR: sp(1) } : undefined),
        },
      ];
    }
    // 21004 記憶中的模樣 (Harmony): BE static; after an attack restores sp(1) Energy (once per turn).
    case '21004': {
      const id = 'lc:21004';
      interface St {
        lastTurn: number;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ lastTurn: -1 }),
          on: (event, ctx, self) => {
            if (event.type !== 'afterAttack' || event.unit !== self || event.kind === 'technique') return;
            const st = modState<St>(ctx, self, id);
            if (st.lastTurn === ctx.st.turnSeq) return;
            st.lastTurn = ctx.st.turnSeq;
            ctx.restoreEnergy(self, sp(1), lc.name);
          },
        },
      ];
    }
    // 21005 鼴鼠黨歡迎你 (Destruction): Basic/Skill/Ultimate attacks each grant 1 淘氣值 stack (ATK +sp(0)% per stack).
    case '21005': {
      return [
        {
          id: 'lc:21005',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'afterAttack' || event.unit !== self) return;
            if (event.kind !== 'basic' && event.kind !== 'skill' && event.kind !== 'ult') return;
            ctx.apply(self, { id: 'lc:21005:naughty', name: '淘氣值', kind: 'buff', stats: { ATK_P: sp(0) }, maxStacks: 999, durationLabel: '本場戰鬥' }, self);
          },
        },
      ];
    }
    // 21006 「我」的誕生 (Erudition): follow-up DMG +sp(0); +sp(2) more against enemies at ≤sp(1) HP.
    case '21006': {
      return [
        {
          id: 'lc:21006',
          name: lc.name,
          modifyHit: (ctx, _self, mods, target, hit) => {
            if (hit.kind !== 'fua' && !hit.tags?.includes('fua')) return;
            mods.dmgBoost += sp(0);
            if (ctx.isEnemy(target)) {
              const u = ctx.unit(target);
              if (u.maxHp > 0 && u.hp / u.maxHp <= sp(1) + 1e-9) mods.dmgBoost += sp(2);
            }
          },
        },
      ];
    }
    // 21007 同一種心情 (Abundance): OHB static; casting the Skill restores sp(1) Energy to all allies.
    case '21007': {
      return [
        {
          id: 'lc:21007',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'skill' || event.unit !== self) return;
            for (const a of ctx.alliesOf(self)) if (ctx.alive(a)) ctx.restoreEnergy(a, sp(1), lc.name);
          },
        },
      ];
    }
    // 21008 獵物的視線 (Nihility): EHR static; DoT DMG +sp(1).
    case '21008': {
      return [
        {
          id: 'lc:21008',
          name: lc.name,
          stats: () => ({ DOT_BOOST: sp(1) }),
        },
      ];
    }
    // 21012 秘密誓心 (Destruction): DMG +sp(0) static; +sp(1) more against enemies whose HP% ≥ the wearer's.
    case '21012': {
      return [
        {
          id: 'lc:21012',
          name: lc.name,
          modifyHit: (ctx, self, mods, target) => {
            if (!ctx.isEnemy(target)) return;
            const me = ctx.unit(self);
            const them = ctx.unit(target);
            if (me.maxHp <= 0 || them.maxHp <= 0) return;
            if (them.hp / them.maxHp >= me.hp / me.maxHp - 1e-9) mods.dmgBoost += sp(1);
          },
        },
      ];
    }
    // 21013 別讓世界靜下來 (Erudition): battle start restores sp(1) Energy; Ultimate DMG +sp(0).
    case '21013': {
      return [
        {
          id: 'lc:21013',
          name: lc.name,
          modifyHit: (_ctx, _self, mods, _target, hit) => {
            if (hit.kind === 'ult') mods.dmgBoost += sp(0);
          },
          on: (event, ctx, self) => {
            if (event.type === 'battleStart') ctx.restoreEnergy(self, sp(1), lc.name);
          },
        },
      ];
    }
    // 21016 宇宙市場趨勢 (Preservation): DEF static; after being attacked, sp(1) base chance to Burn the attacker for sp(3) turns (DoT = sp(2)% of DEF).
    case '21016': {
      return [
        {
          id: 'lc:21016',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'afterAttack' || !ctx.isEnemy(event.unit) || !event.targets.includes(self)) return;
            tryDebuff(ctx, self, event.unit, { id: 'lc:21016:burn', name: '灼燒', kind: 'dot', dot: { element: 'Fire', scaling: { DEF: sp(2) } }, turns: Math.max(1, Math.round(sp(3))), unique: true }, sp(1));
          },
        },
      ];
    }
    // 21017 按個追蹤吧！ (Hunt): Basic/Skill DMG +sp(0); +sp(1) more while the wearer's Energy is full.
    case '21017': {
      return [
        {
          id: 'lc:21017',
          name: lc.name,
          modifyHit: (ctx, self, mods, _target, hit) => {
            if (hit.kind !== 'basic' && hit.kind !== 'skill') return;
            mods.dmgBoost += sp(0);
            if (ctx.unit(self).energy >= (ctx.def(self).maxEnergy ?? 0) - 1e-9) mods.dmgBoost += sp(1);
          },
        },
      ];
    }
    // 21019 在藍天下 (Destruction): ATK static; defeating an enemy grants CR +sp(1) for sp(2) turns.
    case '21019': {
      return [
        {
          id: 'lc:21019',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type === 'unitDown' && ctx.isEnemy(event.unit) && event.source === self) {
              ctx.apply(self, { id: 'lc:21019:cr', name: lc.name, kind: 'buff', stats: { CR: sp(1) }, turns: Math.max(1, Math.round(sp(2))) }, self);
            }
          },
        },
      ];
    }
    // 21020 天才們的休憩 (Erudition): ATK static; defeating an enemy grants CD +sp(1) for sp(2) turns.
    case '21020': {
      return [
        {
          id: 'lc:21020',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type === 'unitDown' && ctx.isEnemy(event.unit) && event.source === self) {
              ctx.apply(self, { id: 'lc:21020:cd', name: lc.name, kind: 'buff', stats: { CD: sp(1) }, turns: Math.max(1, Math.round(sp(2))) }, self);
            }
          },
        },
      ];
    }
    // 21021 等價交換 (Abundance): at the wearer's turn start, one random other ally below sp(0) Energy restores sp(1) Energy.
    case '21021': {
      return [
        {
          id: 'lc:21021',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'turnStart' || event.unit !== self) return;
            const eligible: number[] = [];
            for (let i = 0; i < ctx.count(); i++) {
              const d = ctx.def(i);
              if (i === self || d.side !== 'ally' || d.summon || !ctx.alive(i)) continue;
              const max = d.maxEnergy;
              if (max > 0 && ctx.unit(i).energy / max < sp(0) - 1e-9) eligible.push(i);
            }
            if (eligible.length === 0) return;
            const target = eligible[Math.min(eligible.length - 1, Math.floor(ctx.random() * eligible.length))];
            ctx.restoreEnergy(target, sp(1), lc.name);
          },
        },
      ];
    }
    // 21022 延長記號 (Nihility): BE static; DMG +sp(1) against enemies suffering Shock or Wind Shear (DoT hits included).
    case '21022': {
      return [
        {
          id: 'lc:21022',
          name: lc.name,
          modifyHit: (ctx, _self, mods, target) => {
            if (!ctx.isEnemy(target)) return;
            const has = ctx.unit(target).statuses.some((st) => st.dot && (st.dot.element === 'Lightning' || st.dot.element === 'Wind'));
            if (has) mods.dmgBoost += sp(1);
          },
        },
      ];
    }
    // 21023 我們是地火 (Preservation): battle start reduces all allies' DMG taken by sp(1) for sp(2) turns and heals each for sp(0)% of their lost HP.
    case '21023': {
      return [
        {
          id: 'lc:21023',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'battleStart') return;
            const turns = Math.max(1, Math.round(sp(2)));
            for (const a of ctx.alliesOf(self)) {
              if (!ctx.alive(a)) continue;
              ctx.apply(a, { id: 'lc:21023:guard', name: lc.name, kind: 'buff', stats: { DMG_REDUCTION: sp(1) }, turns }, self);
              const u = ctx.unit(a);
              const missing = Math.max(0, u.maxHp - u.hp);
              if (missing > 0) ctx.heal(self, a, {}, missing * sp(0));
            }
          },
        },
      ];
    }
    default:
      return null;
  }
}
