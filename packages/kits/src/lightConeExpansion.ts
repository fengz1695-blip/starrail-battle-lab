import type { Ctx, Module } from '../../engine/src/index.ts';
import { scalingParam, type LightConeData } from '../../data/src/index.ts';
import { modState, tryDebuff } from './helpers.ts';

const lowestHpAlly = (ctx: Ctx, self: number): number => {
  let best = self;
  let ratio = Number.POSITIVE_INFINITY;
  for (const a of ctx.alliesOf(self)) {
    if (!ctx.alive(a)) continue;
    const u = ctx.unit(a);
    const r = u.hp / Math.max(1, u.maxHp);
    if (r < ratio) {
      ratio = r;
      best = a;
    }
  }
  return best;
};

/**
 * Conditional / triggered passives for recommended light cones added in the equipment-expansion pass.
 * Unconditional leading stat clauses are still parsed by lightConeStaticStats and prepended by the
 * caller, so modules here only implement the conditional parts.
 */
export function extraLightConeModules(lc: LightConeData, superimposition: number): Module[] | null {
  const sp = (i: number): number => scalingParam(lc.skill?.params, i, superimposition);
  const id = `lc:${lc.id}`;

  switch (lc.id) {
    case '21000': {
      // Post-Op Conversation: ERR comes from the static parser; Ultimate healing +12–24%.
      return [{
        id,
        name: lc.name,
        on: (event, ctx, self) => {
          if (event.type === 'abilityStart' && event.unit === self && event.kind === 'ult') {
            ctx.apply(self, { id: 'lc:21000:ohb', name: lc.name, kind: 'buff', stats: { OHB: sp(1) }, durationLabel: '本次終結技' }, self);
          } else if (event.type === 'abilityEnd' && event.unit === self && event.kind === 'ult') {
            ctx.removeStatus(self, 'lc:21000:ohb');
          }
        },
      }];
    }
    case '23002': {
      // Something Irreplaceable: on kill / being attacked heal ATK×8–12% and DMG +24–36% until end of next own turn.
      return [{
        id,
        name: lc.name,
        createState: () => ({ lastTurn: -1 }),
        on: (event, ctx, self) => {
          if (!ctx.alive(self)) return;
          const isKill = event.type === 'unitDown' && event.source === self && ctx.isEnemy(event.unit);
          const isAttackedHit = event.type === 'damage' && event.target === self && event.amount > 0 && event.kind !== 'dot' && event.source >= 0 && ctx.def(event.source).side === 'enemy';
          const isAttackedAction = event.type === 'afterAttack' && ctx.def(event.unit).side === 'enemy' && event.targets.includes(self);
          if (!isKill && !isAttackedHit && !isAttackedAction) return;
          const st = modState<{ lastTurn: number }>(ctx, self, id);
          if (st.lastTurn === ctx.st.turnSeq) return;
          st.lastTurn = ctx.st.turnSeq;
          ctx.heal(self, self, { ATK: sp(1) }, 0);
          ctx.apply(self, { id: 'lc:23002:dmg', name: lc.name, kind: 'buff', stats: { DMG_P: sp(2) }, turns: ctx.st.current === self ? 2 : 1 }, self);
        },
      }];
    }
    case '23004': {
      // In the Name of the World: +24–40% DMG vs debuffed enemies; using Skill gives this attack EHR +18–30% and ATK +24–40%.
      return [{
        id,
        name: lc.name,
        modifyHit: (ctx, _self, m, target) => {
          if (!ctx.isEnemy(target)) return;
          if (ctx.unit(target).statuses.some((s) => s.kind === 'debuff' || s.kind === 'dot' || s.kind === 'control')) m.dmgBoost += sp(0);
        },
        on: (event, ctx, self) => {
          if (event.type === 'abilityStart' && event.unit === self && event.kind === 'skill') {
            ctx.apply(self, { id: 'lc:23004:ehr', name: lc.name, kind: 'buff', stats: { EHR: sp(1) }, durationLabel: '本次戰技' }, self);
            ctx.apply(self, { id: 'lc:23004:atk', name: lc.name, kind: 'buff', stats: { ATK_P: sp(2) }, durationLabel: '本次戰技' }, self);
          } else if (event.type === 'abilityEnd' && event.unit === self && event.kind === 'skill') {
            ctx.removeStatus(self, 'lc:23004:ehr');
            ctx.removeStatus(self, 'lc:23004:atk');
          }
        },
      }];
    }
    case '23005': {
      // Moment of Victory: static DEF/EHR parsed; +200% aggro; after being attacked DEF +24–40% until end of own turn.
      return [{
        id,
        name: lc.name,
        stats: () => ({ AGGRO: sp(0) }),
        on: (event, ctx, self) => {
          const hitByEnemy =
            (event.type === 'afterAttack' && ctx.def(event.unit).side === 'enemy' && event.targets.includes(self)) ||
            (event.type === 'damage' && event.target === self && event.amount > 0 && event.kind !== 'dot' && event.source >= 0 && ctx.def(event.source).side === 'enemy');
          if (!hitByEnemy) return;
          ctx.apply(self, { id: 'lc:23005:def', name: lc.name, kind: 'buff', stats: { DEF_P: sp(2) }, turns: 1 }, self);
        },
      }];
    }
    case '23008': {
      // Echoes of the Coffin: after an attack restore 3–5 Energy per distinct enemy hit (max 3 hits);
      // after Ultimate all allies gain +12–20 flat SPD for 1 turn.
      return [{
        id,
        name: lc.name,
        on: (event, ctx, self) => {
          if (event.type === 'afterAttack' && event.unit === self) {
            const n = new Set(event.targets.filter((t) => ctx.alive(t) && ctx.isEnemy(t))).size;
            if (n > 0) ctx.gainEnergy(self, sp(2) * Math.min(sp(3), n), lc.name);
          } else if (event.type === 'ult' && event.unit === self) {
            for (const a of ctx.alliesOf(self)) {
              if (ctx.alive(a)) ctx.apply(a, { id: 'lc:23008:spd', name: lc.name, kind: 'buff', stats: { SPD_C: sp(1) }, turns: a === ctx.st.current ? 2 : 1 }, self);
            }
          }
        },
      }];
    }
    case '23011': {
      // She Already Shut Her Eyes: when wearer HP decreases, team DMG +9–15% for 2 turns; each wave heals 80–100% of lost HP.
      const healWave = (ctx: Ctx, self: number): void => {
        for (const a of ctx.alliesOf(self)) {
          if (!ctx.alive(a)) continue;
          const u = ctx.unit(a);
          const lost = Math.max(0, u.maxHp - u.hp);
          if (lost > 0) ctx.heal(self, a, {}, lost * sp(2), 0);
        }
      };
      return [{
        id,
        name: lc.name,
        createState: () => ({ frames: [] as { hp: number; hit: boolean }[] }),
        on: (event, ctx, self) => {
          const st = modState<{ frames: { hp: number; hit: boolean }[] }>(ctx, self, id);
          const trigger = (): void => {
            for (const a of ctx.alliesOf(self)) {
              if (ctx.alive(a)) ctx.apply(a, { id: 'lc:23011:dmg', name: lc.name, kind: 'buff', stats: { DMG_P: sp(1) }, turns: sp(4) }, self);
            }
          };
          if (event.type === 'battleStart') {
            healWave(ctx, self);
            return;
          }
          if (event.type === 'waveStart') {
            healWave(ctx, self);
            return;
          }
          if (event.type === 'abilityStart') {
            st.frames.push({ hp: ctx.unit(self).hp, hit: false });
            return;
          }
          if (event.type === 'damage' && event.target === self && event.amount > 0) {
            const top = st.frames[st.frames.length - 1];
            if (top) top.hit = true;
            trigger();
            return;
          }
          if (event.type === 'abilityEnd') {
            const frame = st.frames.pop();
            if (frame && !frame.hit && ctx.alive(self) && ctx.unit(self).hp < frame.hp - 1e-6) trigger();
          }
        },
      }];
    }
    case '23012': {
      // Sleep Like the Dead: when Basic/Skill fails to crit, CR +36–60% for 1 turn (cooldown 3 turns).
      return [{
        id,
        name: lc.name,
        createState: () => ({ cd: 0 }),
        on: (event, ctx, self) => {
          const st = modState<{ cd: number }>(ctx, self, id);
          if (event.type === 'turnStart' && event.unit === self) {
            if (st.cd > 0) st.cd -= 1;
            return;
          }
          if (event.type !== 'afterHit' || event.source !== self || !ctx.isEnemy(event.target)) return;
          if (event.kind !== 'basic' && event.kind !== 'skill') return;
          if (st.cd > 0) return;
          const crit = ctx.critMode === 'roll' ? event.crit : ctx.random() < Math.min(1, Math.max(0, ctx.stats(self).CR ?? 0));
          if (crit) return;
          st.cd = sp(3);
          ctx.apply(self, { id: 'lc:23012:cr', name: lc.name, kind: 'buff', stats: { CR: sp(1) }, turns: sp(2) + (ctx.st.current === self ? 1 : 0) }, self);
        },
      }];
    }
    case '23013': {
      // Time Waits for No One: record healing done; after any ally attack deal 36–60% of recorded healing as additional damage (once per turn).
      return [{
        id,
        name: lc.name,
        createState: () => ({ healed: 0, lastTurn: -1 }),
        on: (event, ctx, self) => {
          if (!ctx.alive(self)) return;
          const st = modState<{ healed: number; lastTurn: number }>(ctx, self, id);
          if (event.type === 'heal' && event.source === self && event.amount > 0 && ctx.def(event.target).side === 'ally') {
            st.healed += event.amount;
            return;
          }
          if (event.type !== 'afterAttack' || ctx.def(event.unit).side !== 'ally') return;
          if (st.healed <= 0 || st.lastTurn === ctx.st.turnSeq) return;
          const foes = event.targets.filter((t) => ctx.alive(t) && ctx.isEnemy(t));
          if (!foes.length) return;
          const target = foes[Math.min(foes.length - 1, Math.floor(ctx.random() * foes.length))];
          const base = st.healed * sp(2);
          st.healed = 0;
          st.lastTurn = ctx.st.turnSeq;
          // 「該傷害不受加成影響」: no DMG boost zones and no CRIT.
          ctx.hit(self, target, { element: ctx.def(self).element, kind: 'additional', baseOverride: base, boost: 'none', canCrit: false, name: lc.name });
        },
      }];
    }
    case '23014': {
      // 23014 此身為劍: stacks 月蝕 when teammates are attacked or consume HP; next attack +14–24%/stack and (at max) ignores 12–20% DEF.
      interface Frame { hp: Record<number, number>; hit: number[] }
      const maxStacks = sp(1);
      const addStack = (ctx: Ctx, self: number, n = 1): void => {
        for (let k = 0; k < n; k++) {
          ctx.apply(self, { id: 'lc:23014:stack', name: '月蝕', kind: 'buff', maxStacks, durationLabel: '下次攻擊前' }, self);
        }
      };
      return [{
        id,
        name: lc.name,
        createState: () => ({ frames: [] as Frame[] }),
        modifyHit: (ctx, self, m, target, hit) => {
          if (!ctx.isEnemy(target) || hit.kind === 'dot') return;
          const stacks = ctx.status(self, 'lc:23014:stack')?.stacks ?? 0;
          if (stacks <= 0) return;
          m.dmgBoost += sp(2) * stacks;
          if (stacks >= maxStacks) m.defIgnore += sp(3);
        },
        on: (event, ctx, self) => {
          const st = modState<{ frames: Frame[] }>(ctx, self, id);
          if (event.type === 'abilityStart') {
            const hp: Record<number, number> = {};
            for (const a of ctx.alliesOf(self)) if (a !== self) hp[a] = ctx.unit(a).hp;
            st.frames.push({ hp, hit: [] });
            return;
          }
          if (event.type === 'afterAttack' && ctx.def(event.unit).side === 'enemy') {
            const top = st.frames[st.frames.length - 1];
            for (const t of event.targets) {
              if (t !== self && ctx.def(t).side === 'ally' && !ctx.def(t).summon && (!top || !top.hit.includes(t))) {
                if (top) top.hit.push(t);
                addStack(ctx, self);
              }
            }
            return;
          }
          if (event.type === 'damage' && event.amount > 0 && event.source >= 0 && ctx.def(event.source).side === 'enemy') {
            if (event.target !== self && ctx.def(event.target).side === 'ally' && !ctx.def(event.target).summon) {
              const top = st.frames[st.frames.length - 1];
              if (top && top.hit.includes(event.target)) return;
              if (top) top.hit.push(event.target);
              addStack(ctx, self);
            }
            return;
          }
          if (event.type === 'abilityEnd') {
            const frame = st.frames.pop();
            if (frame) {
              for (const key of Object.keys(frame.hp)) {
                const a = Number(key);
                if (!ctx.alive(a) || frame.hit.includes(a)) continue;
                if (ctx.unit(a).hp < frame.hp[a] - 1e-6) addStack(ctx, self);
              }
            }
            return;
          }
          if (event.type === 'afterAttack' && event.unit === self) ctx.removeStatus(self, 'lc:23014:stack');
        },
      }];
    }
    case '23017': {
      // Night of Fright: when any ally uses an Ultimate heal the lowest-HP ally for 10–14% of their Max HP;
      // healing an ally grants them ATK +2.4–4% per stack (max 5, 2 turns).
      return [{
        id,
        name: lc.name,
        on: (event, ctx, self) => {
          if (!ctx.alive(self)) return;
          if (event.type === 'ult' && ctx.def(event.unit).side === 'ally' && event.unit < ctx.count() && ctx.def(event.unit).master === undefined) {
            const target = lowestHpAlly(ctx, self);
            if (ctx.alive(target)) ctx.heal(self, target, {}, ctx.unit(target).maxHp * sp(1), 0);
            return;
          }
          if (event.type === 'heal' && event.source === self && event.amount > 0 && ctx.def(event.target).side === 'ally') {
            ctx.apply(event.target, { id: 'lc:23017:atk', name: lc.name, kind: 'buff', stats: { ATK_P: sp(2) }, maxStacks: sp(3), turns: sp(4) }, self);
          }
        },
      }];
    }
    case '23019': {
      // Past Self in Mirror: Ult gives team DMG +24–40% for 3 turns; at BE ≥150% recover 1 SP; each wave team gains 10–20 Energy (non-stackable across same cone).
      return [{
        id,
        name: lc.name,
        on: (event, ctx, self) => {
          if (event.type === 'ult' && event.unit === self) {
            for (const a of ctx.alliesOf(self)) {
              if (ctx.alive(a)) ctx.apply(a, { id: 'lc:23019:dmg', name: lc.name, kind: 'buff', stats: { DMG_P: sp(1) }, turns: sp(2) }, self);
            }
            if ((ctx.stats(self).BE ?? 0) >= sp(3) - 1e-9) ctx.changeSp(1, self);
          } else if (event.type === 'battleStart' || event.type === 'waveStart') {
            const firstHolder = ctx.alliesOf(self).find((a) => (ctx.def(a).modules ?? []).some((m) => m.id === id));
            if (firstHolder === self) {
              for (const a of ctx.alliesOf(self)) if (ctx.alive(a)) ctx.gainEnergy(a, sp(4), lc.name);
            }
          }
        },
      }];
    }
    case '23020': {
      // Baptism of Pure Thought: CRIT DMG static; extra CD per debuff on target (max 3);
      // when Ult attacks an enemy, gain 論辯: DMG +36–60%, FUA ignores 24–40% DEF for 2 turns.
      return [{
        id,
        name: lc.name,
        modifyHit: (ctx, self, m, target, hit) => {
          if (!ctx.isEnemy(target)) return;
          const debuffs = ctx.unit(target).statuses.filter((s) => s.kind === 'debuff' || s.kind === 'dot' || s.kind === 'control').length;
          m.critDmg += sp(1) * Math.min(sp(2), debuffs);
          if (hit.kind === 'fua' && ctx.status(self, 'lc:23020:debate')) m.defIgnore += sp(4);
        },
        on: (event, ctx, self) => {
          if (event.type === 'beforeAttack' && event.unit === self && event.kind === 'ult' && event.targets.some((t) => ctx.isEnemy(t))) {
            ctx.apply(self, { id: 'lc:23020:debate', name: '論辯', kind: 'buff', stats: { DMG_P: sp(3) }, turns: sp(5) + (ctx.st.current === self ? 1 : 0) }, self);
          }
        },
      }];
    }
    case '23023': {
      // 23023 命運從未公平:
      // when wearer provides a shield to an ally, wearer CRIT DMG +40–64% for 2 turns;
      // FUA has 100% base chance to apply VULN +10–16% for 2 turns.
      return [{
        id,
        name: lc.name,
        on: (event, ctx, self) => {
          if (event.type === 'shieldApplied' && event.source === self) {
            ctx.apply(self, { id: 'lc:23023:cd', name: lc.name, kind: 'buff', stats: { CD: sp(1) }, turns: sp(2) }, self);
            return;
          }
          if (event.type === 'afterAttack' && event.unit === self && event.kind === 'fua') {
            for (const t of event.targets) {
              if (!ctx.alive(t) || !ctx.isEnemy(t)) continue;
              if (!ctx.status(t, 'lc:23023:vuln')) {
                tryDebuff(ctx, self, t, { id: 'lc:23023:vuln', name: lc.name, kind: 'debuff', stats: { VULN: sp(4) }, turns: sp(5) }, sp(3));
              }
            }
          }
        },
      }];
    }
    case '23024': {
      // Along the Passing Shore: CRIT DMG static; hits apply 泡影 for 1 turn; +24–40% DMG vs 泡影, Ult +24–40% more.
      return [{
        id,
        name: lc.name,
        modifyHit: (ctx, _self, m, target, hit) => {
          if (!ctx.isEnemy(target) || !ctx.status(target, 'lc:23024:mist')) return;
          m.dmgBoost += sp(1);
          if (hit.kind === 'ult') m.dmgBoost += sp(2);
        },
        on: (event, ctx, self) => {
          if (event.type !== 'beforeAttack' || event.unit !== self) return;
          for (const t of event.targets) {
            if (!ctx.alive(t) || !ctx.isEnemy(t)) continue;
            if (!ctx.status(t, 'lc:23024:mist')) {
              ctx.apply(t, { id: 'lc:23024:mist', name: '泡影', kind: 'debuff', turns: 1 }, self);
            }
          }
        },
      }];
    }
    case '23026': {
      // Flowing Nightglow: allies' attacks grant 歌詠 (ERR +3–5% per stack, max 5); Ult consumes it for 華彩 (wearer ATK +48–96%, team DMG +24–40% for 1 wearer turn).
      interface St { stacks: number }
      const maxStacks = sp(1);
      const clearCadenza = (ctx: Ctx, self: number): void => {
        for (let i = 0; i < ctx.count(); i++) {
          const st = ctx.unit(i).statuses.find((s) => s.id === 'lc:23026:dmg' && s.source === self);
          if (st) {
            ctx.unit(i).statuses = ctx.unit(i).statuses.filter((s) => s !== st);
            ctx.touch(i);
          }
        }
      };
      return [{
        id,
        name: lc.name,
        createState: (): St => ({ stacks: 0 }),
        stats: (ctx, self) => {
          const st = modState<St>(ctx, self, id);
          return st.stacks > 0 ? { ERR: sp(0) * st.stacks } : undefined;
        },
        on: (event, ctx, self) => {
          const st = modState<St>(ctx, self, id);
          if (event.type === 'afterAttack' && ctx.def(event.unit).side === 'ally') {
            if (st.stacks < maxStacks) {
              st.stacks += 1;
              ctx.touch(self);
            }
            return;
          }
          if (event.type === 'ult' && event.unit === self) {
            st.stacks = 0;
            ctx.touch(self);
            const turns = sp(4) + (ctx.st.current === self ? 1 : 0);
            ctx.apply(self, { id: 'lc:23026:atk', name: lc.name, kind: 'buff', stats: { ATK_P: sp(3) }, turns }, self);
            for (const a of ctx.alliesOf(self)) {
              if (ctx.alive(a)) ctx.apply(a, { id: 'lc:23026:dmg', name: lc.name, kind: 'buff', stats: { DMG_P: sp(2) }, turns: sp(4), manualTurns: true }, self);
            }
            return;
          }
          if (event.type === 'turnEnd' && event.unit === self) {
            const own = ctx.status(self, 'lc:23026:atk');
            if (!own || (own.remaining !== undefined && own.remaining <= 1)) clearCadenza(ctx, self);
            return;
          }
          if (event.type === 'unitDown' && event.unit === self) {
            clearCadenza(ctx, self);
          }
        },
      }];
    }
    case '24003': {
      // Solitary Healing: BE static; after Ult DoT DMG +24–48% for 2 turns; when an enemy afflicted with wearer's DoT is defeated, restore 4–6 Energy.
      return [{
        id,
        name: lc.name,
        createState: () => ({ rewarded: {} as Record<number, boolean> }),
        on: (event, ctx, self) => {
          if (!ctx.alive(self)) return;
          const st = modState<{ rewarded: Record<number, boolean> }>(ctx, self, id);
          if (event.type === 'ult' && event.unit === self) {
            ctx.apply(self, { id: 'lc:24003:dot', name: lc.name, kind: 'buff', stats: { DOT_BOOST: sp(1) }, turns: sp(2) }, self);
            return;
          }
          if (event.type === 'unitDown' && ctx.isEnemy(event.unit)) {
            delete st.rewarded[event.unit];
            return;
          }
          if (event.type === 'damage' && ctx.isEnemy(event.target) && !st.rewarded[event.target]) {
            const u = ctx.unit(event.target);
            if (u.hp > 1e-9) return;
            const enemy = ctx.def(event.target).enemy;
            if (enemy?.phases && u.phase < enemy.phases.length - 1) return; // phase transition, not a kill
            if (u.statuses.some((s) => s.kind === 'dot' && s.source === self)) {
              st.rewarded[event.target] = true;
              ctx.gainEnergy(self, sp(3), lc.name);
            }
          }
        },
      }];
    }
    default:
      return null;
  }
}
