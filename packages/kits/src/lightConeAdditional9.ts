import type { Module } from '../../engine/src/index.ts';
import { getCharacter, scalingParam, type LightConeData } from '../../data/src/index.ts';
import { modState } from './helpers.ts';

/** Tenth batch: remaining 4-star light cones (13). Team-wide parts for 21036 / 21053 / 21055 live in team.ts. */
export interface Cone21036State {
  kind: string;
  value: number;
}

export function additionalLightConeModules9(lc: LightConeData, superimposition: number): Module[] | null {
  const s = superimposition;
  const sp = (variant: number): number => scalingParam(lc.skill?.params, variant, s);
  switch (lc.id) {
    // 21036 美夢小鎮大冒險 (Harmony): the wearer's latest Basic/Skill/Ultimate grants 童心: allies' DMG of that type +sp(0) (team aura in team.ts reads this state).
    case '21036': {
      const id = 'lc:21036';
      return [
        {
          id,
          name: lc.name,
          createState: (): Cone21036State => ({ kind: '', value: sp(0) }),
          on: (event, ctx, self) => {
            if (event.type !== 'afterAttack' || event.unit !== self) return;
            if (event.kind !== 'basic' && event.kind !== 'skill' && event.kind !== 'ult') return;
            const st = modState<Cone21036State>(ctx, self, id);
            st.kind = event.kind;
            st.value = sp(0);
            ctx.touch(self);
          },
        },
      ];
    }
    // 21050 勝利只在朝夕間 (Remembrance): CD static; when the wearer's memosprite uses a skill on an ally, all allies deal +sp(1) DMG for sp(2) turns.
    case '21050': {
      return [
        {
          id: 'lc:21050',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'memospriteSkill' || event.master !== self || !event.allyTargeted) return;
            for (const a of ctx.alliesOf(self)) {
              if (ctx.alive(a)) ctx.apply(a, { id: 'lc:21050:dmg', name: lc.name, kind: 'buff', stats: { DMG_P: sp(1) }, turns: Math.max(1, Math.round(sp(2))) }, self);
            }
          },
        },
      ];
    }
    // 21051 天才們的問候 (Remembrance): ATK static; after the Ultimate, Basic DMG of the wearer and their memosprite +sp(1) for sp(2) turns.
    case '21051': {
      const MARK = 'lc:21051:buff';
      return [
        {
          id: 'lc:21051',
          name: lc.name,
          modifyHit: (ctx, self, mods, _target, hit) => {
            if (hit.kind === 'basic' && ctx.status(self, MARK)) mods.dmgBoost += sp(1);
          },
          modifyMemospriteHit: (ctx, self, _memo, mods, _target, hit) => {
            if (hit.kind === 'basic' && ctx.status(self, MARK)) mods.dmgBoost += sp(1);
          },
          on: (event, ctx, self) => {
            if (event.type === 'ult' && event.unit === self) {
              ctx.apply(self, { id: MARK, name: lc.name, kind: 'buff', turns: Math.max(1, Math.round(sp(2))) }, self);
            }
          },
        },
      ];
    }
    // 21052 多流汗，少流淚 (Remembrance): CR static; while a memosprite is on the field, the wearer and memosprite deal +sp(1) DMG.
    case '21052': {
      return [
        {
          id: 'lc:21052',
          name: lc.name,
          stats: (ctx, self) => (ctx.memospritesOf(self).length > 0 ? { DMG_P: sp(1) } : undefined),
          modifyMemospriteHit: (ctx, self, _memo, mods) => {
            if (ctx.memospritesOf(self).length > 0) mods.dmgBoost += sp(1);
          },
        },
      ];
    }
    // 21053 願旅途永遠坦然 (Preservation): SHIELD_BOOST static; the team-wide "shielded allies deal +12% DMG" part is in team.ts.
    case '21053': {
      return [{ id: 'lc:21053', name: lc.name }];
    }
    // 21054 故事的下一頁 (Remembrance): HP static; after the wearer's memosprite attacks, wearer and memosprite gain OHB +sp(1) for sp(2) turn.
    case '21054': {
      return [
        {
          id: 'lc:21054',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'afterAttack') return;
            const d = ctx.def(event.unit);
            if (!d.memosprite || d.master !== self) return;
            const turns = Math.max(1, Math.round(sp(2)));
            ctx.apply(self, { id: 'lc:21054:ohb', name: lc.name, kind: 'buff', stats: { OHB: sp(1) }, turns }, self);
            if (ctx.alive(event.unit)) ctx.apply(event.unit, { id: 'lc:21054:ohb', name: lc.name, kind: 'buff', stats: { OHB: sp(1) }, turns }, self);
          },
        },
      ];
    }
    // 21055 直到明天的明天 (Abundance): OHB static; the team-wide "≥50% HP → +12% DMG" part is in team.ts.
    case '21055': {
      return [{ id: 'lc:21055', name: lc.name }];
    }
    // 21057 花兒不會忘記 (Remembrance): CD static; the wearer's memosprite gains +sp(1) CRIT DMG.
    case '21057': {
      return [
        {
          id: 'lc:21057',
          name: lc.name,
          modifyMemospriteHit: (_ctx, _self, _memo, mods) => {
            mods.critDmg += sp(1);
          },
        },
      ];
    }
    // 22005 永遠的迷境飯 (Harmony): ATK static; casting the Skill grants ATK +sp(1) (max sp(2) stacks).
    case '22005': {
      return [
        {
          id: 'lc:22005',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type === 'skill' && event.unit === self) {
              ctx.apply(self, { id: 'lc:22005:atk', name: lc.name, kind: 'buff', stats: { ATK_P: sp(1) }, maxStacks: Math.max(1, Math.round(sp(2))), durationLabel: '持續' }, self);
            }
          },
        },
      ];
    }
    // 22006 飛向粉紅色的明天 (Remembrance): CD static; when equipped by Trailblazer • Remembrance (8007/8008), all allies deal +sp(1) DMG.
    case '22006': {
      const TEAM = 'lc:22006:dmg';
      return [
        {
          id: 'lc:22006',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'battleStart') return;
            const key = ctx.def(self).key.split(':')[0];
            if (key !== '8007' && key !== '8008') return;
            for (const a of ctx.alliesOf(self)) {
              if (ctx.alive(a)) ctx.apply(a, { id: TEAM, name: lc.name, kind: 'buff', stats: { DMG_P: sp(1) }, unique: true, durationLabel: '裝備者為記憶開拓者' }, self);
            }
          },
        },
      ];
    }
    // 22007 未來，有我們一起 (Elation): CD static; after the Ultimate, all allies' ELATION +sp(1) for sp(2) turn.
    case '22007': {
      return [
        {
          id: 'lc:22007',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'ult' || event.unit !== self) return;
            for (const a of ctx.alliesOf(self)) {
              if (ctx.alive(a)) ctx.apply(a, { id: 'lc:22007:el', name: lc.name, kind: 'buff', stats: { ELATION: sp(1) }, turns: Math.max(1, Math.round(sp(2))) }, self);
            }
          },
        },
      ];
    }
    // 22008 向著地平線的終點 (Hunt): ATK static; after a follow-up attack, CRIT DMG +sp(1) for sp(2) turns (max sp(3) stacks).
    case '22008': {
      return [
        {
          id: 'lc:22008',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type === 'afterAttack' && event.unit === self && (event.kind === 'fua')) {
              ctx.apply(self, { id: 'lc:22008:cd', name: lc.name, kind: 'buff', stats: { CD: sp(1) }, maxStacks: Math.max(1, Math.round(sp(3))), turns: Math.max(1, Math.round(sp(2))) }, self);
            }
          },
        },
      ];
    }
    // 22009 在世界盡頭相會吧！ (Elation): CD +sp(0) per Elation character in the team; +sp(1) more while 星神★阿哈 (1511) is present.
    case '22009': {
      return [
        {
          id: 'lc:22009',
          name: lc.name,
          stats: (ctx) => {
            let n = 0;
            let aha = false;
            for (let i = 0; i < ctx.count(); i++) {
              const d = ctx.def(i);
              if (d.side !== 'ally' || d.summon || !ctx.alive(i)) continue;
              if (getCharacter(d.key.split(':')[0])?.path === 'Elation') n++;
              if (d.key.split(':')[0] === '1511') aha = true;
            }
            const cd = sp(0) * n + (aha ? sp(1) : 0);
            return cd > 0 ? { CD: cd } : undefined;
          },
        },
      ];
    }
    default:
      return null;
  }
}
