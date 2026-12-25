import type { Ctx, Module } from '../../engine/src/index.ts';
import { scalingParam, type LightConeData } from '../../data/src/index.ts';
import { modState, tryDebuff } from './helpers.ts';

/** Count of debuff-like statuses currently on `target`. */
function debuffCount(ctx: Ctx, target: number): number {
  return ctx.unit(target).statuses.filter((s) => s.kind === 'debuff' || s.kind === 'dot' || s.kind === 'control').length;
}

/**
 * Fourth batch of conditional light cone passives (Nihility / Hunt / Destruction / Elation etc.).
 * Leading unconditional stats remain handled by `lightConeStaticStats`.
 */
export function additionalLightConeModules3(lc: LightConeData, superimposition: number): Module[] | null {
  const s = superimposition;
  const sp = (variant: number): number => scalingParam(lc.skill?.params, variant, s);
  switch (lc.id) {
    // 23007 雨一直下 (Nihility): EHR static; +sp(4) CR vs targets with ≥sp(3) debuffs; Basic/Skill/Ult has sp(1) base chance to mark one hit target with 乙太編碼 (+sp(2) VULN, 1 turn).
    case '23007': {
      const CODE = 'lc:23007:code';
      return [
        {
          id: 'lc:23007',
          name: lc.name,
          modifyHit: (ctx, _self, mods, target) => {
            if (ctx.isEnemy(target) && debuffCount(ctx, target) >= Math.round(sp(3))) mods.critRate += sp(4);
          },
          on: (event, ctx, self) => {
            if (event.type !== 'afterAttack' || event.unit !== self) return;
            if (event.kind !== 'basic' && event.kind !== 'skill' && event.kind !== 'ult') return;
            const candidates = event.targets.filter((t) => ctx.alive(t) && ctx.isEnemy(t) && !ctx.status(t, CODE));
            if (candidates.length === 0) return;
            const t = candidates[Math.min(candidates.length - 1, Math.floor(ctx.random() * candidates.length))];
            tryDebuff(ctx, self, t, { id: CODE, name: '乙太編碼', kind: 'debuff', stats: { VULN: sp(2) }, turns: 1, unique: true }, sp(1));
          },
        },
      ];
    }
    // 23032 唯有香如故 (Abundance): BE static; Ult attack marks targets with 忘憂 (sp(1) VULN, +sp(3) more if the wearer's BE ≥ sp(2)) for sp(4) turns.
    case '23032': {
      return [
        {
          id: 'lc:23032',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'afterAttack' || event.unit !== self || event.kind !== 'ult') return;
            const vuln = sp(1) + ((ctx.stats(self).BE ?? 0) >= sp(2) - 1e-9 ? sp(3) : 0);
            const turns = Math.max(1, Math.round(sp(4)));
            for (const t of event.targets) {
              if (ctx.alive(t) && ctx.isEnemy(t)) ctx.apply(t, { id: 'lc:23032:worry', name: '忘憂', kind: 'debuff', stats: { VULN: vuln }, turns, unique: true }, self);
            }
          },
        },
      ];
    }
    // 23033 忍法帖•繚亂破魔 (Erudition): BE static; battle start restores sp(1) Energy; after the Ultimate gain 雷遁, and after 2 Basic ATKs advance the wearer by sp(2) (Ultimate resets 雷遁).
    case '23033': {
      const id = 'lc:23033';
      interface St {
        thunder: boolean;
        basics: number;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ thunder: false, basics: 0 }),
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            if (event.type === 'battleStart') ctx.restoreEnergy(self, sp(1), lc.name);
            else if (event.type === 'ult' && event.unit === self) {
              st.thunder = true;
              st.basics = 0;
            } else if (event.type === 'afterAttack' && event.unit === self && event.kind === 'basic' && st.thunder) {
              st.basics += 1;
              if (st.basics >= 2) {
                st.thunder = false;
                st.basics = 0;
                ctx.advance(self, sp(2));
              }
            }
          },
        },
      ];
    }
    // 23035 長路終有歸途 (Nihility): BE static; when any enemy's Weakness is broken, sp(1) base chance to inflict 焚灼 (Break DMG taken +sp(2), sp(3) turns, max sp(4) stacks).
    case '23035': {
      return [
        {
          id: 'lc:23035',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'break' || event.again) return;
            tryDebuff(ctx, self, event.target, { id: 'lc:23035:burn', name: '焚灼', kind: 'debuff', stats: { BREAK_VULN: sp(2) }, turns: Math.max(1, Math.round(sp(3))), maxStacks: Math.max(1, Math.round(sp(4))), unique: true }, sp(1));
          },
        },
      ];
    }
    // 23039 血火啊，燃燒前路 (Destruction): HP/HEAL_RECEIVED static; casting Skill/Ultimate consumes sp(1)% Max HP (floored at 1 HP) and gives this attack +sp(2) DMG, +sp(4) more if the HP consumed exceeded sp(3).
    case '23039': {
      const id = 'lc:23039';
      interface St {
        bonus: number;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ bonus: 0 }),
          modifyHit: (ctx, self, mods) => {
            const b = modState<St>(ctx, self, id).bonus;
            if (b > 0) mods.dmgBoost += b;
          },
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            if (event.type === 'abilityStart' && event.unit === self && (event.kind === 'skill' || event.kind === 'ult')) {
              const amount = (ctx.stats(self).HP ?? 0) * sp(1);
              const lost = ctx.consumeHp(self, amount, self);
              st.bonus = sp(2) + (lost > sp(3) ? sp(4) : 0);
            } else if ((event.type === 'afterAttack' && event.unit === self) || (event.type === 'abilityEnd' && event.unit === self)) {
              st.bonus = 0;
            }
          },
        },
      ];
    }
    // 23041 生命當付之一炬 (Erudition): at turn start restore sp(4) Energy; +sp(2) DMG to enemies carrying a Weakness the wearer implanted; attacks lower their DEF by sp(1) for sp(3) turns.
    case '23041': {
      const id = 'lc:23041';
      interface St {
        targets: number[];
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ targets: [] }),
          modifyHit: (ctx, self, mods, target) => {
            if (modState<St>(ctx, self, id).targets.includes(target)) mods.dmgBoost += sp(2);
          },
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            if (event.type === 'turnStart' && event.unit === self) {
              ctx.restoreEnergy(self, sp(4), lc.name);
            } else if (event.type === 'weaknessImplant' && event.source === self && ctx.isEnemy(event.target)) {
              if (!st.targets.includes(event.target)) st.targets.push(event.target);
            } else if (event.type === 'afterAttack' && event.unit === self && event.kind !== 'technique') {
              for (const t of event.targets) {
                if (ctx.alive(t) && ctx.isEnemy(t)) ctx.apply(t, { id: 'lc:23041:def', name: lc.name, kind: 'debuff', stats: { DEF_P: -sp(1) }, turns: Math.max(1, Math.round(sp(3))), unique: true }, self);
              }
            } else if (event.type === 'unitDown') {
              st.targets = st.targets.filter((t) => t !== event.unit);
            }
          },
        },
      ];
    }
    // 23043 謊言在風中飄揚 (Nihility): SPD static; after attacks, sp(1) base chance to apply 茫然 (DEF −sp(2), sp(3) turns) to all enemies; with SPD ≥ sp(6), sp(4) base chance to also apply 失竊 (DEF −sp(5), sp(3) turns).
    case '23043': {
      return [
        {
          id: 'lc:23043',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'afterAttack' || event.unit !== self || event.kind === 'technique') return;
            const fast = (ctx.stats(self).SPD ?? 0) >= sp(6) - 1e-9;
            const turns = Math.max(1, Math.round(sp(3)));
            for (const t of ctx.enemiesOf(self)) {
              tryDebuff(ctx, self, t, { id: 'lc:23043:daze', name: '茫然', kind: 'debuff', stats: { DEF_P: -sp(2) }, turns, unique: true }, sp(1));
              if (fast) tryDebuff(ctx, self, t, { id: 'lc:23043:steal', name: '失竊', kind: 'debuff', stats: { DEF_P: -sp(5) }, turns, unique: true }, sp(4));
            }
          },
        },
      ];
    }
    // 23045 沒有回報的加冕 (Destruction): CD static; after the Ultimate ATK +sp(5) for sp(3) turns; if Max Energy ≥ sp(2), restore sp(4)% of Max Energy and ATK +sp(1) again for sp(3) turns.
    case '23045': {
      return [
        {
          id: 'lc:23045',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'ult' || event.unit !== self) return;
            const turns = Math.max(1, Math.round(sp(3)));
            ctx.apply(self, { id: 'lc:23045:atk1', name: lc.name, kind: 'buff', stats: { ATK_P: sp(5) }, turns }, self);
            const max = ctx.def(self).maxEnergy ?? 0;
            if (max >= sp(2) - 1e-9) {
              ctx.restoreEnergy(self, max * sp(4), lc.name);
              ctx.apply(self, { id: 'lc:23045:atk2', name: lc.name, kind: 'buff', stats: { ATK_P: sp(1) }, turns }, self);
            }
          },
        },
      ];
    }
    // 23057 歡迎來到銀河城 (Elation): SPD static; Elation DMG ignores sp(1) DEF; an Ultimate on the wearer grants sp(2) Punchlines once per sp(3) Basics.
    case '23057': {
      const id = 'lc:23057';
      interface St {
        used: boolean;
        basics: number;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ used: false, basics: 0 }),
          modifyHit: (_ctx, _self, mods, _target, hit) => {
            if (hit.kind === 'elation') mods.defIgnore += sp(1);
          },
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            if (event.type === 'ult' && event.unit === self && (event.targets.length === 0 || event.targets.includes(self))) {
              if (!st.used) {
                st.used = true;
                ctx.addPunchlines(sp(2), self);
              }
            } else if (event.type === 'afterAttack' && event.unit === self && event.kind === 'basic') {
              st.basics += 1;
              if (st.basics >= Math.max(1, Math.round(sp(3)))) {
                st.basics = 0;
                st.used = false;
              }
            }
          },
        },
      ];
    }
    // 23058 邂逅於下一個花季 (Elation): CD/ERR static; every 10 Max Energy above sp(4) adds sp(5) ERR (up to sp(6) excess energy counted); Elation Skills give enemies +sp(1) VULN for sp(2) turns.
    case '23058': {
      return [
        {
          id: 'lc:23058',
          name: lc.name,
          statsFrom: (ctx, self) => {
            const max = ctx.def(self).maxEnergy ?? 0;
            const excess = Math.min(Math.max(0, max - sp(4)), sp(6));
            const extra = (excess / 10) * sp(5);
            return extra > 0 ? { ERR: extra } : undefined;
          },
          on: (event, ctx, self) => {
            if (event.type !== 'elationSkill' || event.unit !== self) return;
            for (const t of ctx.enemiesOf(self)) {
              ctx.apply(t, { id: 'lc:23058:vuln', name: lc.name, kind: 'debuff', stats: { VULN: sp(1) }, turns: Math.max(1, Math.round(sp(2))), unique: true }, self);
            }
          },
        },
      ];
    }
    // 23062 所見即我 (Destruction): ATK/ERR static; Ultimate DMG +sp(2)% per Energy spent (cap sp(5)); battle start and Ultimate grant all allies +sp(4) CRIT DMG for sp(3) turns.
    case '23062': {
      const id = 'lc:23062';
      interface St {
        lastCost: number;
        bonus: number;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ lastCost: 0, bonus: 0 }),
          modifyHit: (ctx, self, mods, _target, hit) => {
            const st = modState<St>(ctx, self, id);
            if (hit.kind === 'ult' && st.bonus > 0) mods.dmgBoost += st.bonus;
          },
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            const king = (): void => {
              for (const a of ctx.alliesOf(self)) {
                if (ctx.alive(a)) ctx.apply(a, { id: 'lc:23062:king', name: '王之娛樂', kind: 'buff', stats: { CD: sp(4) }, turns: Math.max(1, Math.round(sp(3))) }, self);
              }
            };
            if (event.type === 'battleStart') {
              king();
            } else if (event.type === 'abilityStart' && event.unit === self && event.kind === 'ult') {
              const ability = ctx.def(self).kit.abilities[event.ability];
              st.lastCost = ability?.energyCost ?? ctx.def(self).maxEnergy ?? 0;
            } else if (event.type === 'ult' && event.unit === self) {
              const cost = st.lastCost > 0 ? st.lastCost : ctx.def(self).maxEnergy ?? 0;
              st.bonus = Math.min(cost * sp(2), sp(5));
              st.lastCost = 0;
              king();
            } else if (event.type === 'afterAttack' && event.unit === self && event.kind === 'ult') {
              st.bonus = 0;
            }
          },
        },
      ];
    }
    // 23064 向浪花擲下盛夏 (Elation): CR static; Elation Skill grants 風口 (SPD +sp(1)); a different Skill than the previous grants 潮流 (ELATION +sp(2)); every sp(3) Elation Skills or each wave start restores 1 SP.
    case '23064': {
      const id = 'lc:23064';
      interface St {
        last: string;
        count: number;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ last: '', count: 0 }),
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            if (event.type === 'waveStart') {
              ctx.changeSp(1, self);
            } else if (event.type === 'elationSkill' && event.unit === self) {
              ctx.apply(self, { id: 'lc:23064:wind', name: '風口', kind: 'buff', stats: { SPD_P: sp(1) }, durationLabel: '持續' }, self);
              if (st.last !== '' && st.last !== event.ability) {
                ctx.apply(self, { id: 'lc:23064:tide', name: '潮流', kind: 'buff', stats: { ELATION: sp(2) }, durationLabel: '持續' }, self);
              }
              st.last = event.ability;
              st.count += 1;
              if (st.count >= Math.max(1, Math.round(sp(3)))) {
                st.count = 0;
                ctx.changeSp(1, self);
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
