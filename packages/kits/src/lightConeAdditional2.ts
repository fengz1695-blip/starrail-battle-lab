import type { Ctx, Module, Stats } from '../../engine/src/index.ts';
import { scalingParam, type LightConeData } from '../../data/src/index.ts';
import { hasAnyShield, modState } from './helpers.ts';
import { isActiveSummon } from './relicConditions.ts';

/** Current team Skill Point cap (rules.maxSp plus every living ally's `maxSp` bonus modules). */
function spCap(ctx: Ctx): number {
  let cap = ctx.rules.maxSp;
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.side !== 'ally' || d.summon || !ctx.alive(i)) continue;
    const add = (m: { maxSp?: (c: Ctx, s: number) => number }): number => m.maxSp?.(ctx, i) ?? 0;
    cap += add(d.kit as { maxSp?: (c: Ctx, s: number) => number });
    for (const m of d.modules ?? []) cap += add(m as { maxSp?: (c: Ctx, s: number) => number });
  }
  return cap;
}

/** True when `owner` currently owns at least one active summon / memosprite on the field. */
function ownsSummon(ctx: Ctx, owner: number): boolean {
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if ((d.summon || d.memosprite) && ctx.masterOf(i) === owner && isActiveSummon(ctx, i)) return true;
  }
  return false;
}

/**
 * Third batch of conditional light cone passives (see `lightConeAdditional.ts` for the previous
 * batch). Leading unconditional stats stay in `lightConeStaticStats`.
 */
export function additionalLightConeModules2(lc: LightConeData, superimposition: number): Module[] | null {
  const s = superimposition;
  const sp = (variant: number): number => scalingParam(lc.skill?.params, variant, s);
  switch (lc.id) {
    // 23046 理想燃燒的地獄 (Hunt): CR static; at battle start, if the team's Skill Point cap ≥ sp(1), ATK +sp(2); each Skill cast +sp(3) ATK (max sp(4) stacks).
    case '23046': {
      const id = 'lc:23046';
      interface St {
        started: boolean;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ started: false }),
          stats: (ctx, self) => {
            if (!modState<St>(ctx, self, id).started) return undefined;
            return spCap(ctx) >= sp(1) - 1e-9 ? { ATK_P: sp(2) } : undefined;
          },
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            if (event.type === 'battleStart') {
              st.started = true;
              ctx.touch(self);
            } else if (event.type === 'skill' && event.unit === self) {
              ctx.apply(self, { id: 'lc:23046:skill', name: lc.name, kind: 'buff', stats: { ATK_P: sp(3) }, maxStacks: Math.max(1, Math.round(sp(4))), durationLabel: '持續' }, self);
            }
          },
        },
      ];
    }
    // 23050 勿忘她的火焰 (Nihility): BE static; at battle start the wearer and one teammate (+highest BE ally if solo) gain +sp(1) Break DMG; implanting a Weakness restores 1 SP once per Ultimate.
    case '23050': {
      const id = 'lc:23050';
      interface St {
        spUsed: boolean;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ spUsed: false }),
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            if (event.type === 'battleStart') {
              const others = ctx.alliesOf(self).filter((a) => a !== self);
              let partner = others[0] ?? -1;
              if (others.length === 0) {
                // No teammate exists: the effect also covers the wearer and the highest-BE ally (the wearer).
                partner = -1;
              }
              const targets = [self];
              if (partner >= 0) targets.push(partner);
              for (const a of targets) {
                ctx.apply(a, { id: 'lc:23050:break', name: lc.name, kind: 'buff', stats: { BREAK_DMG_BOOST: sp(1) }, unique: true, durationLabel: '本場戰鬥' }, self);
              }
            } else if (event.type === 'weaknessImplant' && event.source === self) {
              if (!st.spUsed) {
                st.spUsed = true;
                ctx.changeSp(1, self);
              }
            } else if (event.type === 'ult' && event.unit === self) {
              st.spUsed = false;
            }
          },
        },
      ];
    }
    // 23051 縱然山河萬程 (Preservation): ATK static; on Ultimate heal all allies (ATK × sp(4)), heal the lowest-HP ally extra (ATK × sp(5)), and grant 衛戍 (3 turns): DMG +sp(1), +sp(2) more with a summon.
    case '23051': {
      return [
        {
          id: 'lc:23051',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'ult' || event.unit !== self) return;
            const allies = ctx.alliesOf(self).filter((a) => ctx.alive(a));
            for (const a of allies) ctx.heal(self, a, { ATK: sp(4) });
            if (allies.length) {
              const lowest = [...allies].sort((a, b) => ctx.unit(a).hp / Math.max(1, ctx.unit(a).maxHp) - ctx.unit(b).hp / Math.max(1, ctx.unit(b).maxHp))[0];
              ctx.heal(self, lowest, { ATK: sp(5) });
            }
            const turns = Math.max(1, Math.round(sp(3)));
            for (const a of allies) {
              const bonus = sp(1) + (ownsSummon(ctx, a) ? sp(2) : 0);
              ctx.apply(a, { id: 'lc:23051:guard', name: '衛戍', kind: 'buff', stats: { DMG_P: bonus }, turns }, self);
            }
          },
        },
      ];
    }
    // 23054 當她決定看見 (Elation): SPD static; on battle start or after the Ultimate on an ally, gain 上上籤 (3 turns): all allies CR +sp(1), CD +sp(2), wearer ERR +sp(4); each wave start restore sp(5) Energy.
    case '23054': {
      const grant = (ctx: Ctx, self: number): void => {
        const turns = Math.max(1, Math.round(sp(3)));
        for (const a of ctx.alliesOf(self)) {
          if (ctx.alive(a)) ctx.apply(a, { id: 'lc:23054:luck', name: '上上籤', kind: 'buff', stats: { CR: sp(1), CD: sp(2) }, turns }, self);
        }
        ctx.apply(self, { id: 'lc:23054:err', name: '上上籤', kind: 'buff', stats: { ERR: sp(4) }, turns }, self);
      };
      return [
        {
          id: 'lc:23054',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type === 'battleStart') grant(ctx, self);
            else if (event.type === 'ult' && event.unit === self && event.targets.some((t) => ctx.def(t).side === 'ally' && ctx.alive(t))) grant(ctx, self);
            else if (event.type === 'waveStart') ctx.restoreEnergy(self, sp(5), lc.name);
          },
        },
      ];
    }
    // 23055 獻給明日的色彩 (Elation): DEF static; when the wearer casts an Elation Skill on all allies: enemies +sp(3) DMG taken for sp(2) turns, restore sp(1) Energy, heal all allies (DEF × sp(4)).
    case '23055': {
      return [
        {
          id: 'lc:23055',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'elationSkill' || event.unit !== self || !event.allyTargeted) return;
            for (const t of ctx.enemiesOf(self)) {
              ctx.apply(t, { id: 'lc:23055:vuln', name: lc.name, kind: 'debuff', stats: { VULN: sp(3) }, turns: Math.max(1, Math.round(sp(2))), unique: true }, self);
            }
            ctx.restoreEnergy(self, sp(1), lc.name);
            for (const a of ctx.alliesOf(self)) if (ctx.alive(a)) ctx.heal(self, a, { DEF: sp(4) });
          },
        },
      ];
    }
    // 23063 你將起身歌唱 (Remembrance): HP static; battle start advances sp(1) and grants 新聲 (sp(3) turns): all allies SPD +sp(2); after the Ultimate restore 1 SP.
    case '23063': {
      return [
        {
          id: 'lc:23063',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type === 'battleStart') {
              ctx.advance(self, sp(1));
              const turns = Math.max(1, Math.round(sp(3)));
              for (const a of ctx.alliesOf(self)) {
                if (ctx.alive(a)) ctx.apply(a, { id: 'lc:23063:new', name: '新聲', kind: 'buff', stats: { SPD_P: sp(2) }, turns }, self);
              }
            } else if (event.type === 'ult' && event.unit === self) {
              ctx.changeSp(1, self);
            }
          },
        },
      ];
    }
    // 23065 當第一聲「阿哈」響起 (Elation): flat SPD static; Skill on another ally grants sp(1) Punchlines (once every sp(2) turns) and makes all allies ignore sp(3) DEF for the rest of the battle.
    case '23065': {
      const id = 'lc:23065';
      interface St {
        lastTurn: number;
        applied: boolean;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ lastTurn: -1, applied: false }),
          on: (event, ctx, self) => {
            if (event.type !== 'skill' || event.unit !== self) return;
            const st = modState<St>(ctx, self, id);
            if (!event.targets.some((t) => t !== self && ctx.def(t).side === 'ally' && ctx.alive(t))) return;
            if (st.lastTurn >= 0 && ctx.st.turnSeq - st.lastTurn < Math.round(sp(2))) return;
            st.lastTurn = ctx.st.turnSeq;
            ctx.addPunchlines(sp(1), self);
            if (!st.applied) {
              st.applied = true;
              for (const a of ctx.alliesOf(self)) {
                if (ctx.alive(a)) ctx.apply(a, { id: 'lc:23065:defpen', name: lc.name, kind: 'buff', stats: { DEF_PEN: sp(3) }, unique: true, durationLabel: '本場戰鬥' }, self);
              }
            }
          },
        },
      ];
    }
    // 24000 記一位星神的殞落 (Destruction): each attack +sp(0) ATK (max sp(1) stacks, battle); after breaking an enemy's Weakness, DMG +sp(2) for sp(3) turns.
    case '24000': {
      return [
        {
          id: 'lc:24000',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type === 'afterAttack' && event.unit === self && event.kind !== 'technique') {
              ctx.apply(self, { id: 'lc:24000:atk', name: lc.name, kind: 'buff', stats: { ATK_P: sp(0) }, maxStacks: Math.max(1, Math.round(sp(1))), durationLabel: '本場戰鬥' }, self);
            } else if (event.type === 'break' && event.source === self && !event.again) {
              ctx.apply(self, { id: 'lc:24000:break', name: lc.name, kind: 'buff', stats: { DMG_P: sp(2) }, turns: Math.max(1, Math.round(sp(3))) }, self);
            }
          },
        },
      ];
    }
    // 24002 記憶的質料 (Preservation): RES static; after being attacked without a shield, gain a shield of sp(1)% Max HP for sp(2) turns (once every sp(3) turns); while shielded, DMG taken −sp(4).
    case '24002': {
      const id = 'lc:24002';
      interface St {
        lastTurn: number;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ lastTurn: -100 }),
          modifyIncoming: (ctx, self, mods) => {
            if (hasAnyShield(ctx, self)) mods.dmgReduction = (mods.dmgReduction ?? 0) + sp(4);
          },
          on: (event, ctx, self) => {
            if (event.type !== 'afterAttack' || !ctx.isEnemy(event.unit) || !event.targets.includes(self)) return;
            const st = modState<St>(ctx, self, id);
            if (hasAnyShield(ctx, self)) return;
            const interval = Math.max(1, Math.round(sp(3)));
            if (ctx.st.turnSeq - st.lastTurn < interval) return;
            st.lastTurn = ctx.st.turnSeq;
            ctx.addShield(self, { id: 'lc:24002:shield', name: lc.name, amount: (ctx.stats(self).HP ?? 0) * sp(1), turns: Math.max(1, Math.round(sp(2))), source: self });
          },
        },
      ];
    }
    // 24004 不息的演算 (Erudition): ATK static; after an attack, +sp(1) ATK per enemy hit (max 5 stacks); hitting ≥ sp(2) enemies grants SPD +sp(3) for sp(4) turn.
    case '24004': {
      const id = 'lc:24004';
      interface St {
        stacks: number;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ stacks: 0 }),
          on: (event, ctx, self) => {
            if (event.type !== 'afterAttack' || event.unit !== self || event.kind === 'technique') return;
            const st = modState<St>(ctx, self, id);
            const hits = event.targets.filter((t) => ctx.alive(t) && ctx.isEnemy(t)).length;
            if (hits <= 0) return;
            st.stacks = Math.min(5, st.stacks + hits);
            ctx.removeStatus(self, 'lc:24004:atk');
            const inst = ctx.apply(self, { id: 'lc:24004:atk', name: lc.name, kind: 'buff', stats: { ATK_P: sp(1) }, maxStacks: 5, manualTurns: true, durationLabel: '累積 5 層' }, self);
            inst.stacks = st.stacks;
            if (hits >= sp(2) - 1e-9) {
              ctx.apply(self, { id: 'lc:24004:spd', name: lc.name, kind: 'buff', stats: { SPD_P: sp(3) }, turns: Math.max(1, Math.round(sp(4))) }, self);
            }
          },
        },
      ];
    }
    // 24005 記憶永不落幕 (Remembrance): SPD static; after the wearer casts a Skill, all allies deal +sp(1) DMG for sp(2) turns.
    case '24005': {
      return [
        {
          id: 'lc:24005',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'skill' || event.unit !== self) return;
            for (const a of ctx.alliesOf(self)) {
              if (ctx.alive(a)) ctx.apply(a, { id: 'lc:24005:dmg', name: lc.name, kind: 'buff', stats: { DMG_P: sp(1) }, turns: Math.max(1, Math.round(sp(2))) }, self);
            }
          },
        },
      ];
    }
    // 24006 歡愉滿溢祝福 (Elation): ATK static; after a Skill or Ultimate on an ally target, that target gains ELATION +sp(1) for sp(2) turns.
    case '24006': {
      return [
        {
          id: 'lc:24006',
          name: lc.name,
          on: (event, ctx, self) => {
            if ((event.type === 'skill' || event.type === 'ult') && event.unit === self) {
              for (const t of event.targets) {
                if (ctx.alive(t) && ctx.def(t).side === 'ally' && !ctx.def(t).summon) {
                  ctx.apply(t, { id: 'lc:24006:elation', name: lc.name, kind: 'buff', stats: { ELATION: sp(1) } as Stats, turns: Math.max(1, Math.round(sp(2))) }, self);
                }
              }
            }
          },
        },
      ];
    }
    default:
      return null;
  }
}
