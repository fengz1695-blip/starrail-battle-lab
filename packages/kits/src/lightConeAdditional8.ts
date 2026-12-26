import type { Module } from '../../engine/src/index.ts';
import { ELEMENTS } from '../../engine/src/index.ts';
import { getCharacter, scalingParam, type LightConeData } from '../../data/src/index.ts';
import { hasWeakness, modState, tryDebuff } from './helpers.ts';

/** Ninth batch (remaining 4-star conditional cones, part 1). */
export function additionalLightConeModules8(lc: LightConeData, superimposition: number): Module[] | null {
  const s = superimposition;
  const sp = (variant: number): number => scalingParam(lc.skill?.params, variant, s);
  switch (lc.id) {
    // 21024 春水初生 (Hunt): SPD and DMG up at battle start; taking DMG disables it until the end of the wearer's next turn, then it restores.
    case '21024': {
      const id = 'lc:21024';
      interface St {
        active: boolean;
        restoreAt: number;
      }
      const grant = (ctx: { apply: (t: number, s: never, src?: number) => unknown }, self: number): void => {
        const c = ctx as unknown as { apply: (t: number, s: unknown, src?: number) => unknown };
        c.apply(self, { id: 'lc:21024:awake', name: lc.name, kind: 'buff', stats: { SPD_P: sp(0), DMG_P: sp(1) }, unique: true, durationLabel: '生效中' }, self);
      };
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ active: false, restoreAt: 0 }),
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            if (event.type === 'battleStart') {
              st.active = true;
              grant(ctx, self);
            } else if (event.type === 'damage' && event.target === self && ctx.def(event.source).side === 'enemy' && st.active) {
              st.active = false;
              st.restoreAt = ctx.st.turnSeq + 1;
              ctx.removeStatus(self, 'lc:21024:awake');
            } else if (event.type === 'turnEnd' && event.unit === self && !st.active && ctx.st.turnSeq >= st.restoreAt) {
              st.active = true;
              grant(ctx, self);
            } else if (event.type === 'unitDown' && event.unit === self) {
              ctx.removeStatus(self, 'lc:21024:awake');
            }
          },
        },
      ];
    }
    // 21032 鏤月裁雲之意 (Harmony): at battle start and the wearer's turn start, randomly activate one of ATK / CRIT DMG / ERR for all allies, never the same as last turn.
    case '21032': {
      const id = 'lc:21032';
      interface St {
        last: number;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ last: -1 }),
          on: (event, ctx, self) => {
            if (!((event.type === 'battleStart') || (event.type === 'turnStart' && event.unit === self))) return;
            const st = modState<St>(ctx, self, id);
            const choices = [0, 1, 2].filter((k) => k !== st.last);
            const pickIdx = choices[Math.min(choices.length - 1, Math.floor(ctx.random() * choices.length))];
            st.last = pickIdx;
            const stats = pickIdx === 0 ? { ATK_P: sp(0) } : pickIdx === 1 ? { CD: sp(1) } : { ERR: sp(2) };
            for (const a of ctx.alliesOf(self)) {
              if (!ctx.alive(a)) continue;
              ctx.removeStatus(a, 'lc:21032:buff');
              ctx.apply(a, { id: 'lc:21032:buff', name: lc.name, kind: 'buff', stats, unique: true, durationLabel: '本回合效果' }, self);
            }
          },
        },
      ];
    }
    // 21035 何物為真 (Abundance): BE static; after a Basic ATK, heal the wearer for sp(1)% Max HP + sp(2).
    case '21035': {
      return [
        {
          id: 'lc:21035',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type === 'afterAttack' && event.unit === self && event.kind === 'basic') {
              ctx.heal(self, self, { HP: sp(1) }, sp(2));
            }
          },
        },
      ];
    }
    // 21038 在火的遠處 (Destruction): losing more than sp(0)% Max HP in one hit / one HP consumption heals sp(2)% Max HP and grants +sp(1) DMG for sp(3) turns (once every sp(4) turns).
    case '21038': {
      const id = 'lc:21038';
      interface St {
        lastTurn: number;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ lastTurn: -100 }),
          on: (event, ctx, self) => {
            if (event.type !== 'hpLoss' || event.unit !== self) return;
            const u = ctx.unit(self);
            if (event.amount <= u.maxHp * sp(0) + 1e-9) return;
            const st = modState<St>(ctx, self, id);
            if (ctx.st.turnSeq - st.lastTurn < Math.max(1, Math.round(sp(4)))) return;
            st.lastTurn = ctx.st.turnSeq;
            ctx.heal(self, self, { HP: sp(2) });
            ctx.apply(self, { id: 'lc:21038:dmg', name: lc.name, kind: 'buff', stats: { DMG_P: sp(1) }, turns: Math.max(1, Math.round(sp(3))) }, self);
          },
        },
      ];
    }
    // 21041 好戲開演 (Nihility): applying a debuff to an enemy grants 戲法 (DMG +sp(0)% per stack, max sp(1), sp(2) turns); with EHR ≥ sp(3), ATK +sp(4).
    case '21041': {
      return [
        {
          id: 'lc:21041',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type === 'battleStart' || (event.type === 'waveStart' && ctx.alive(self))) {
              if ((ctx.stats(self).EHR ?? 0) >= sp(3) - 1e-9) {
                ctx.apply(self, { id: 'lc:21041:atk', name: lc.name, kind: 'buff', stats: { ATK_P: sp(4) }, unique: true, durationLabel: '效果命中達標' }, self);
              }
            } else if (event.type === 'statusApplied' && event.source === self && ctx.isEnemy(event.target)) {
              const kind = ctx.status(event.target, event.id)?.kind;
              if (kind === 'debuff' || kind === 'dot' || kind === 'control') {
                ctx.apply(self, { id: 'lc:21041:trick', name: '戲法', kind: 'buff', stats: { DMG_P: sp(0) }, maxStacks: Math.max(1, Math.round(sp(1))), turns: Math.max(1, Math.round(sp(2))) }, self);
              }
            }
          },
        },
      ];
    }
    // 21044 無邊曼舞 (Nihility): CR static; CRIT DMG +sp(1) against enemies with reduced DEF or SPD.
    case '21044': {
      return [
        {
          id: 'lc:21044',
          name: lc.name,
          modifyHit: (ctx, _self, mods, target) => {
            if (!ctx.isEnemy(target)) return;
            const debuffed = ctx.unit(target).statuses.some((st) => (st.stats?.DEF_P ?? 0) < 0 || (st.stats?.SPD_P ?? 0) < 0);
            if (debuffed) mods.critDmg += sp(1);
          },
        },
      ];
    }
    // 21045 諧樂靜默之後 (Erudition): BE static; after the Ultimate, SPD +sp(1) for sp(2) turns.
    case '21045': {
      return [
        {
          id: 'lc:21045',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type === 'ult' && event.unit === self) {
              ctx.apply(self, { id: 'lc:21045:spd', name: lc.name, kind: 'buff', stats: { SPD_P: sp(1) }, turns: Math.max(1, Math.round(sp(2))) }, self);
            }
          },
        },
      ];
    }
    // 21046 芳華待灼 (Harmony): ATK static; at battle start, allies sharing a Path with ≥2 members gain CD +sp(1).
    case '21046': {
      return [
        {
          id: 'lc:21046',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'battleStart') return;
            const paths = new Map<string, number[]>();
            for (const a of ctx.alliesOf(self)) {
              if (!ctx.alive(a) || ctx.def(a).summon) continue;
              const p = getCharacter(ctx.def(a).key.split(':')[0])?.path ?? '';
              if (!paths.has(p)) paths.set(p, []);
              paths.get(p)!.push(a);
            }
            for (const group of paths.values()) {
              if (group.length < 2) continue;
              for (const a of group) ctx.apply(a, { id: 'lc:21046:cd', name: lc.name, kind: 'buff', stats: { CD: sp(1) }, unique: true, durationLabel: '進入戰鬥後' }, self);
            }
          },
        },
      ];
    }
    // 21047 黑夜如影隨行 (Hunt): BE static; battle start and after dealing Break DMG, SPD +sp(1) for sp(2) turns (once per turn).
    case '21047': {
      const id = 'lc:21047';
      interface St {
        lastTurn: number;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ lastTurn: -1 }),
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            if (event.type === 'battleStart') {
              ctx.apply(self, { id: 'lc:21047:spd', name: lc.name, kind: 'buff', stats: { SPD_P: sp(1) }, turns: Math.max(1, Math.round(sp(2))) }, self);
            } else if (event.type === 'afterHit' && event.source === self && (event.kind === 'break' || event.kind === 'superBreak') && ctx.st.turnSeq !== st.lastTurn) {
              st.lastTurn = ctx.st.turnSeq;
              ctx.apply(self, { id: 'lc:21047:spd', name: lc.name, kind: 'buff', stats: { SPD_P: sp(1) }, turns: Math.max(1, Math.round(sp(2))) }, self);
            }
          },
        },
      ];
    }
    // 21048 夢的蒙太奇 (Abundance): SPD static; attacking a Weakness-Broken enemy restores sp(1) Energy, at most sp(2) times per turn.
    case '21048': {
      const id = 'lc:21048';
      interface St {
        turn: number;
        used: number;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ turn: -1, used: 0 }),
          on: (event, ctx, self) => {
            if (event.type !== 'afterAttack' || event.unit !== self || event.kind === 'technique') return;
            if (!event.targets.some((t) => ctx.alive(t) && ctx.isEnemy(t) && ctx.unit(t).broken)) return;
            const st = modState<St>(ctx, self, id);
            if (st.turn !== ctx.st.turnSeq) {
              st.turn = ctx.st.turnSeq;
              st.used = 0;
            }
            if (st.used >= Math.max(1, Math.round(sp(2)))) return;
            st.used += 1;
            ctx.restoreEnergy(self, sp(1), lc.name);
          },
        },
      ];
    }
    // 21056 追逐風的時候 (Harmony): at battle start all allies' Break DMG +sp(0).
    case '21056': {
      return [
        {
          id: 'lc:21056',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'battleStart') return;
            for (const a of ctx.alliesOf(self)) {
              if (ctx.alive(a)) ctx.apply(a, { id: 'lc:21056:break', name: lc.name, kind: 'buff', stats: { BREAK_DMG_BOOST: sp(0) }, unique: true, durationLabel: '進入戰鬥後' }, self);
            }
          },
        },
      ];
    }
    // 21058 一行往日的血 (Destruction): CR static; Skill and Ultimate DMG +sp(1).
    case '21058': {
      return [
        {
          id: 'lc:21058',
          name: lc.name,
          modifyHit: (_ctx, _self, mods, _target, hit) => {
            if (hit.kind === 'skill' || hit.kind === 'ult') mods.dmgBoost += sp(1);
          },
        },
      ];
    }
    // 21060 氤氳麥香的夢 (Erudition): CR static; Ultimate and follow-up DMG +sp(1).
    case '21060': {
      return [
        {
          id: 'lc:21060',
          name: lc.name,
          modifyHit: (_ctx, _self, mods, _target, hit) => {
            if (hit.kind === 'ult' || hit.kind === 'fua' || hit.tags?.includes('fua')) mods.dmgBoost += sp(1);
          },
        },
      ];
    }
    // 21061 假日浴場大冒險 (Nihility): DMG static; attacks have sp(1) base chance to apply +sp(2) VULN for sp(3) turns.
    case '21061': {
      return [
        {
          id: 'lc:21061',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'afterAttack' || event.unit !== self || event.kind === 'technique') return;
            for (const t of event.targets) {
              if (!ctx.alive(t) || !ctx.isEnemy(t)) continue;
              tryDebuff(ctx, self, t, { id: 'lc:21061:vuln', name: lc.name, kind: 'debuff', stats: { VULN: sp(2) }, turns: Math.max(1, Math.round(sp(3))), unique: true }, sp(1));
            }
          },
        },
      ];
    }
    // 21062 於那終點再見 (Hunt): CD static; Skill and follow-up DMG +sp(1).
    case '21062': {
      return [
        {
          id: 'lc:21062',
          name: lc.name,
          modifyHit: (_ctx, _self, mods, _target, hit) => {
            if (hit.kind === 'skill' || hit.kind === 'fua' || hit.tags?.includes('fua')) mods.dmgBoost += sp(1);
          },
        },
      ];
    }
    // 21064 菇菇嘎嘎歷險記 (Elation): ELATION static; an Elation Skill gives all enemies +sp(1) ELATION vulnerability for sp(2) turns.
    case '21064': {
      return [
        {
          id: 'lc:21064',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'elationSkill' || event.unit !== self) return;
            for (const t of ctx.enemiesOf(self)) {
              ctx.apply(t, { id: 'lc:21064:vuln', name: lc.name, kind: 'debuff', stats: { ELATION_VULN: sp(1) }, turns: Math.max(1, Math.round(sp(2))), unique: true }, self);
            }
          },
        },
      ];
    }
    // 21065 今日好手氣 (Elation): CR static; an Elation Skill grants ELATION +sp(1) (max sp(2) stacks).
    case '21065': {
      return [
        {
          id: 'lc:21065',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'elationSkill' || event.unit !== self) return;
            ctx.apply(self, { id: 'lc:21065:el', name: lc.name, kind: 'buff', stats: { ELATION: sp(1) }, maxStacks: Math.max(1, Math.round(sp(2))), durationLabel: '本場戰鬥' }, self);
          },
        },
      ];
    }
    // 21066 放個小假 (Elation): ELATION static; while casting an Elation Skill, ignore sp(1) DEF.
    case '21066': {
      return [
        {
          id: 'lc:21066',
          name: lc.name,
          modifyHit: (ctx, self, mods) => {
            if (ctx.st.elationSkillActor === self) mods.defIgnore += sp(1);
          },
        },
      ];
    }
    // 22001 嘿，我在這裡 (Abundance): HP static; casting the Skill grants OHB +sp(1) for sp(2) turns.
    case '22001': {
      return [
        {
          id: 'lc:22001',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type === 'skill' && event.unit === self) {
              ctx.apply(self, { id: 'lc:22001:ohb', name: lc.name, kind: 'buff', stats: { OHB: sp(1) }, turns: Math.max(1, Math.round(sp(2))) }, self);
            }
          },
        },
      ];
    }
    // 22002 為了明日的旅途 (Harmony): ATK static; after the Ultimate, DMG +sp(1) for sp(2) turn.
    case '22002': {
      return [
        {
          id: 'lc:22002',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type === 'ult' && event.unit === self) {
              ctx.apply(self, { id: 'lc:22002:dmg', name: lc.name, kind: 'buff', stats: { DMG_P: sp(1) }, turns: Math.max(1, Math.round(sp(2))) }, self);
            }
          },
        },
      ];
    }
    // 22003 忍事錄•音律狩獵 (Destruction): HP static; after losing or restoring HP, CD +sp(1) for sp(2) turns (once per turn).
    case '22003': {
      const id = 'lc:22003';
      interface St {
        lastTurn: number;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ lastTurn: -1 }),
          on: (event, ctx, self) => {
            if (!((event.type === 'hpLoss' && event.unit === self) || (event.type === 'heal' && event.target === self))) return;
            const st = modState<St>(ctx, self, id);
            if (st.lastTurn === ctx.st.turnSeq) return;
            st.lastTurn = ctx.st.turnSeq;
            ctx.apply(self, { id: 'lc:22003:cd', name: lc.name, kind: 'buff', stats: { CD: sp(1) }, turns: Math.max(1, Math.round(sp(2))) }, self);
          },
        },
      ];
    }
    // 22004 宇宙大生意 (Erudition): ATK static; DMG +sp(1) per distinct Weakness type the target has (max 7).
    case '22004': {
      return [
        {
          id: 'lc:22004',
          name: lc.name,
          modifyHit: (ctx, _self, mods, target) => {
            if (!ctx.isEnemy(target)) return;
            let n = 0;
            for (const el of ELEMENTS) if (hasWeakness(ctx, target, el)) n++;
            if (n > 0) mods.dmgBoost += sp(1) * Math.min(7, n);
          },
        },
      ];
    }
    default:
      return null;
  }
}
