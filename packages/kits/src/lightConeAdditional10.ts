import type { Ctx, Module } from '../../engine/src/index.ts';
import { scalingParam, type LightConeData } from '../../data/src/index.ts';
import { modState } from './helpers.ts';

/** Eleventh batch: all 3-star conditional cones plus a few remaining 5-star ones. */
export function additionalLightConeModules10(lc: LightConeData, superimposition: number): Module[] | null {
  const s = superimposition;
  const sp = (variant: number): number => scalingParam(lc.skill?.params, variant, s);
  switch (lc.id) {
    // 20000 鋒鏑 (Hunt): battle start CR +sp(0) for sp(1) turns.
    case '20000': {
      return [{ id: 'lc:20000', name: lc.name, on: (e, ctx, self) => { if (e.type === 'battleStart') ctx.apply(self, { id: 'lc:20000:cr', name: lc.name, kind: 'buff', stats: { CR: sp(0) }, turns: Math.round(sp(1)) }, self); } }];
    }
    // 20001 物穰 (Abundance): OHB +sp(0) while casting the Skill / Ultimate.
    case '20001': {
      const M = 'lc:20001:ohb';
      return [{ id: 'lc:20001', name: lc.name, on: (e, ctx, self) => {
        if (e.type === 'abilityStart' && e.unit === self && (e.kind === 'skill' || e.kind === 'ult')) ctx.apply(self, { id: M, name: lc.name, kind: 'buff', stats: { OHB: sp(0) }, manualTurns: true, durationLabel: '本次技能' }, self);
        else if (e.type === 'abilityEnd' && e.unit === self) ctx.removeStatus(self, M);
      } }];
    }
    // 20002 天傾 (Destruction): Basic and Skill DMG +sp(0).
    case '20002': {
      return [{ id: 'lc:20002', name: lc.name, modifyHit: (_c, _s, mods, _t, hit) => { if (hit.kind === 'basic' || hit.kind === 'skill') mods.dmgBoost += sp(0); } }];
    }
    // 20003 琥珀 (Preservation): DEF static; +sp(2) DEF while HP% is below sp(1).
    case '20003': {
      return [{ id: 'lc:20003', name: lc.name, stats: (ctx, self) => { const u = ctx.unit(self); return u.maxHp > 0 && u.hp / u.maxHp < sp(1) ? { DEF_P: sp(2) } : undefined; } }];
    }
    // 20004 幽邃 (Nihility): battle start EHR +sp(0) for sp(1) turns.
    case '20004': {
      return [{ id: 'lc:20004', name: lc.name, on: (e, ctx, self) => { if (e.type === 'battleStart') ctx.apply(self, { id: 'lc:20004:ehr', name: lc.name, kind: 'buff', stats: { EHR: sp(0) }, turns: Math.round(sp(1)) }, self); } }];
    }
    // 20005 齊頌 (Harmony): battle start all allies ATK +sp(0).
    case '20005': {
      return [{ id: 'lc:20005', name: lc.name, on: (e, ctx, self) => { if (e.type !== 'battleStart') return; for (const a of ctx.alliesOf(self)) if (ctx.alive(a)) ctx.apply(a, { id: 'lc:20005:atk', name: lc.name, kind: 'buff', stats: { ATK_P: sp(0) }, unique: true, durationLabel: '進入戰鬥後' }, self); } }];
    }
    // 20006 智庫 (Erudition): Ultimate DMG +sp(0).
    case '20006': {
      return [{ id: 'lc:20006', name: lc.name, modifyHit: (_c, _s, mods, _t, hit) => { if (hit.kind === 'ult') mods.dmgBoost += sp(0); } }];
    }
    // 20007 離弦 (Hunt): defeating an enemy grants ATK +sp(0) for sp(1) turns.
    case '20007': {
      return [{ id: 'lc:20007', name: lc.name, on: (e, ctx, self) => { if (e.type === 'unitDown' && ctx.isEnemy(e.unit) && e.source === self) ctx.apply(self, { id: 'lc:20007:atk', name: lc.name, kind: 'buff', stats: { ATK_P: sp(0) }, turns: Math.round(sp(1)) }, self); } }];
    }
    // 20008 嘉果 (Abundance): battle start restores sp(0) Energy to all allies.
    case '20008': {
      return [{ id: 'lc:20008', name: lc.name, on: (e, ctx, self) => { if (e.type !== 'battleStart') return; for (const a of ctx.alliesOf(self)) if (ctx.alive(a)) ctx.restoreEnergy(a, sp(0), lc.name); } }];
    }
    // 20009 樂圮 (Destruction): +sp(1) DMG to enemies above sp(0) HP.
    case '20009': {
      return [{ id: 'lc:20009', name: lc.name, modifyHit: (ctx, _s, mods, t) => { const u = ctx.unit(t); if (ctx.isEnemy(t) && u.maxHp > 0 && u.hp / u.maxHp > sp(0)) mods.dmgBoost += sp(1); } }];
    }
    // 20010 戍禦 (Preservation): casting the Ultimate heals for sp(0) Max HP.
    case '20010': {
      return [{ id: 'lc:20010', name: lc.name, on: (e, ctx, self) => { if (e.type === 'ult' && e.unit === self) ctx.heal(self, self, { HP: sp(0) }); } }];
    }
    // 20011 淵環 (Nihility): +sp(0) DMG against slowed enemies.
    case '20011': {
      return [{ id: 'lc:20011', name: lc.name, modifyHit: (ctx, _s, mods, t) => { if (ctx.isEnemy(t) && ctx.unit(t).statuses.some((x) => (x.stats?.SPD_P ?? 0) < 0)) mods.dmgBoost += sp(0); } }];
    }
    // 20012 輪契 (Harmony): after attacking or being attacked, restore sp(0) Energy (once per turn).
    case '20012': {
      const id = 'lc:20012';
      interface St { turn: number }
      return [{ id, name: lc.name, createState: (): St => ({ turn: -1 }), on: (e, ctx, self) => {
        if (e.type !== 'afterAttack') return;
        if (!(e.unit === self || (ctx.isEnemy(e.unit) && e.targets.includes(self)))) return;
        const st = modState<St>(ctx, self, id);
        if (st.turn === ctx.st.turnSeq) return;
        st.turn = ctx.st.turnSeq;
        ctx.restoreEnergy(self, sp(0), lc.name);
      } }];
    }
    // 20013 靈鑰 (Erudition): after the Skill, restore sp(0) Energy (once per turn).
    case '20013': {
      const id = 'lc:20013';
      interface St { turn: number }
      return [{ id, name: lc.name, createState: (): St => ({ turn: -1 }), on: (e, ctx, self) => {
        if (e.type !== 'skill' || e.unit !== self) return;
        const st = modState<St>(ctx, self, id);
        if (st.turn === ctx.st.turnSeq) return;
        st.turn = ctx.st.turnSeq;
        ctx.restoreEnergy(self, sp(0), lc.name);
      } }];
    }
    // 20014 相抗 (Hunt): defeating an enemy grants SPD +sp(0) for sp(1) turns.
    case '20014': {
      return [{ id: 'lc:20014', name: lc.name, on: (e, ctx, self) => { if (e.type === 'unitDown' && ctx.isEnemy(e.unit) && e.source === self) ctx.apply(self, { id: 'lc:20014:spd', name: lc.name, kind: 'buff', stats: { SPD_P: sp(0) }, turns: Math.round(sp(1)) }, self); } }];
    }
    // 20015 蕃息 (Abundance): after a Basic ATK, the next action advances by sp(0).
    case '20015': {
      return [{ id: 'lc:20015', name: lc.name, on: (e, ctx, self) => { if (e.type === 'afterAttack' && e.unit === self && e.kind === 'basic') ctx.advance(self, sp(0)); } }];
    }
    // 20016 俱歿 (Destruction): CR +sp(1) while HP% is below sp(0).
    case '20016': {
      return [{ id: 'lc:20016', name: lc.name, stats: (ctx, self) => { const u = ctx.unit(self); return u.maxHp > 0 && u.hp / u.maxHp < sp(0) ? { CR: sp(1) } : undefined; } }];
    }
    // 20017 開疆 (Preservation): breaking an enemy's Weakness heals for sp(0) Max HP.
    case '20017': {
      return [{ id: 'lc:20017', name: lc.name, on: (e, ctx, self) => { if (e.type === 'break' && e.source === self && ctx.alive(self)) ctx.heal(self, self, { HP: sp(0) }); } }];
    }
    // 20018 匿影 (Nihility): after the Skill, the next Basic ATK deals additional DMG equal to sp(0) ATK.
    case '20018': {
      const id = 'lc:20018';
      interface St { pending: boolean }
      return [{ id, name: lc.name, createState: (): St => ({ pending: false }), on: (e, ctx, self) => {
        const st = modState<St>(ctx, self, id);
        if (e.type === 'skill' && e.unit === self) st.pending = true;
        else if (e.type === 'afterAttack' && e.unit === self && e.kind === 'basic' && st.pending) {
          st.pending = false;
          const t = e.targets.find((x) => ctx.alive(x) && ctx.isEnemy(x));
          if (t !== undefined) ctx.hit(self, t, { element: ctx.def(self).element, kind: 'additional', scaling: { ATK: sp(0) }, name: lc.name });
        }
      } }];
    }
    // 20019 調和 (Harmony): battle start all allies SPD +sp(0) flat for sp(1) turn.
    case '20019': {
      return [{ id: 'lc:20019', name: lc.name, on: (e, ctx, self) => { if (e.type !== 'battleStart') return; for (const a of ctx.alliesOf(self)) if (ctx.alive(a)) ctx.apply(a, { id: 'lc:20019:spd', name: lc.name, kind: 'buff', stats: { SPD_C: sp(0) }, turns: Math.round(sp(1)) }, self); } }];
    }
    // 20020 睿見 (Erudition): casting the Ultimate grants ATK +sp(0) for sp(1) turns.
    case '20020': {
      return [{ id: 'lc:20020', name: lc.name, on: (e, ctx, self) => { if (e.type === 'ult' && e.unit === self) ctx.apply(self, { id: 'lc:20020:atk', name: lc.name, kind: 'buff', stats: { ATK_P: sp(0) }, turns: Math.round(sp(1)) }, self); } }];
    }
    // 20021 焚影 (Remembrance): the first memosprite summon restores 1 SP and sp(1) Energy.
    case '20021': {
      return [{ id: 'lc:20021', name: lc.name, on: (e, ctx, self) => { if (e.type === 'memospriteSummon' && e.master === self && e.first) { ctx.changeSp(1, self); ctx.restoreEnergy(self, sp(1), lc.name); } } }];
    }
    // 20022 溯憶 (Remembrance): at the memosprite's turn start, wearer and memosprite gain 緬懷 (DMG +sp(0) per stack, max sp(1)); removed when the memosprite disappears.
    case '20022': {
      const M = 'lc:20022:nostalgia';
      return [{ id: 'lc:20022', name: lc.name, on: (e, ctx, self) => {
        if (e.type === 'turnStart' && ctx.def(e.unit).memosprite && ctx.def(e.unit).master === self) {
          const spec = { id: M, name: '緬懷', kind: 'buff' as const, stats: { DMG_P: sp(0) }, maxStacks: Math.round(sp(1)), manualTurns: true, durationLabel: '憶靈在場期間' };
          ctx.apply(self, spec, self);
          if (ctx.alive(e.unit)) ctx.apply(e.unit, spec, self);
        } else if (e.type === 'memospriteDisappear' && e.master === self) {
          ctx.removeStatus(self, M);
          ctx.removeStatus(e.unit, M);
        }
      } }];
    }
    // 20023 嗤笑 (Elation): ELATION +sp(0) while an Aha Instant is active.
    case '20023': {
      const M = 'lc:20023:el';
      return [{ id: 'lc:20023', name: lc.name, on: (e, ctx, self) => {
        if (e.type === 'ahaInstantStart') ctx.apply(self, { id: M, name: lc.name, kind: 'buff', stats: { ELATION: sp(0) }, manualTurns: true, durationLabel: '阿哈時刻期間' }, self);
        else if (e.type === 'ahaInstantEnd') ctx.removeStatus(self, M);
      } }];
    }
    // 20024 殘淚 (Elation): CD +sp(1) while the team holds at least sp(0) Punchlines.
    case '20024': {
      return [{ id: 'lc:20024', name: lc.name, stats: (ctx) => (ctx.st.punchlines >= sp(0) ? { CD: sp(1) } : undefined) }];
    }
    // 23021 遊戲塵寰 (Harmony): CD static; 假面 (3 turns at battle start; +4 turns when 彩焰 reaches 4): teammates CR +sp(4), CD +sp(1). Each SP restored by the wearer grants 1 彩焰.
    case '23021': {
      const id = 'lc:23021';
      const MASK = 'lc:23021:mask';
      const ALLY = 'lc:23021:ally';
      interface St { flame: number }
      const grantMask = (ctx: Ctx, self: number, turns: number): void => {
        ctx.apply(self, { id: MASK, name: '假面', kind: 'buff', turns }, self);
        for (const a of ctx.alliesOf(self)) if (a !== self && ctx.alive(a)) ctx.apply(a, { id: ALLY, name: '假面', kind: 'buff', stats: { CR: sp(4), CD: sp(1) }, manualTurns: true, unique: true, durationLabel: '假面期間' }, self);
      };
      return [{ id, name: lc.name, createState: (): St => ({ flame: 0 }), on: (e, ctx, self) => {
        const st = modState<St>(ctx, self, id);
        if (e.type === 'battleStart') grantMask(ctx, self, Math.round(sp(5)));
        else if (e.type === 'sp' && e.delta > 0 && e.unit === self) {
          st.flame = Math.min(Math.round(sp(3)), st.flame + e.delta);
          if (st.flame >= sp(3)) { st.flame = 0; grantMask(ctx, self, Math.round(sp(2))); }
        } else if (e.type === 'turnStart' && e.unit === self && !ctx.status(self, MASK)) {
          for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, ALLY);
        }
      } }];
    }
    // 23028 偏偏希望無價 (Erudition): CR static; FUA DMG +sp(3) per sp(2) CD above sp(1) (max sp(4) stacks); battle start and after a Basic, Ult/FUA ignore sp(5) DEF for sp(6) turns.
    case '23028': {
      const M = 'lc:23028:def';
      return [{ id: 'lc:23028', name: lc.name, modifyHit: (ctx, self, mods, _t, hit) => {
        if (hit.kind === 'fua' || hit.tags?.includes('fua')) {
          const over = (ctx.stats(self).CD ?? 0) - sp(1);
          if (over > 0) mods.dmgBoost += sp(3) * Math.min(Math.round(sp(4)), Math.floor(over / sp(2) + 1e-9));
        }
        if ((hit.kind === 'ult' || hit.kind === 'fua' || hit.tags?.includes('fua')) && ctx.status(self, M)) mods.defIgnore += sp(5);
      }, on: (e, ctx, self) => {
        if (e.type === 'battleStart' || (e.type === 'afterAttack' && e.unit === self && e.kind === 'basic')) ctx.apply(self, { id: M, name: lc.name, kind: 'buff', turns: Math.round(sp(6)) }, self);
      } }];
    }
    // 23030 落日時起舞 (Destruction): CD static; after the Ultimate gain 火舞 (2 turns, max sp(1)): FUA DMG +sp(2) per stack.
    case '23030': {
      const M = 'lc:23030:fire';
      return [{ id: 'lc:23030', name: lc.name, modifyHit: (ctx, self, mods, _t, hit) => { if (hit.kind === 'fua' || hit.tags?.includes('fua')) mods.dmgBoost += sp(2) * (ctx.status(self, M)?.stacks ?? 0); }, on: (e, ctx, self) => { if (e.type === 'ult' && e.unit === self) ctx.apply(self, { id: M, name: '火舞', kind: 'buff', maxStacks: Math.round(sp(1)), turns: 2 }, self); } }];
    }
    // 23048 金血銘刻的時代 (Harmony): ATK static; the Ultimate restores sp(2) SP; a Skill on an ally marks the target (its Skill DMG +sp(3) for sp(4) turns, applied by the team.ts aura `aura:lc23048`).
    case '23048': {
      return [{ id: 'lc:23048', name: lc.name, on: (e, ctx, self) => {
        if (e.type === 'ult' && e.unit === self) ctx.changeSp(Math.round(sp(2)), self);
        else if (e.type === 'skill' && e.unit === self) {
          const t = e.targets.find((x) => x !== self && ctx.alive(x) && ctx.def(x).side === 'ally' && !ctx.def(x).summon);
          if (t !== undefined) ctx.apply(t, { id: 'lc:23048:skill', name: lc.name, kind: 'buff', turns: Math.round(sp(4)) }, self);
        }
      } }];
    }
    default:
      return null;
  }
}
