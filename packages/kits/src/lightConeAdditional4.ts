import type { Ctx, Module } from '../../engine/src/index.ts';
import { getCharacter, scalingParam, type LightConeData } from '../../data/src/index.ts';
import { chance, debuffChance, modState, tryDebuff } from './helpers.ts';

/**
 * Fifth batch of conditional light cone passives (DoT / Elation / Hunt / Nihility / Erudition).
 * Leading unconditional stats remain handled by `lightConeStaticStats`.
 */
export function additionalLightConeModules4(lc: LightConeData, superimposition: number): Module[] | null {
  const s = superimposition;
  const sp = (variant: number): number => scalingParam(lc.skill?.params, variant, s);
  switch (lc.id) {
    // 23022 重塑時光之憶 (Nihility): EHR static; dealing DMG to enemies suffering Wind Shear / Burn / Shock / Bleed grants 1 【先知】 per type (max sp(3), once per type per battle): ATK +sp(1) and DoT ignores sp(2)% DEF per stack.
    case '23022': {
      const id = 'lc:23022';
      interface St {
        seen: string[];
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ seen: [] }),
          modifyHit: (ctx, self, mods, _target, hit) => {
            if (hit.kind !== 'dot') return;
            const n = modState<St>(ctx, self, id).seen.length;
            if (n > 0) mods.defIgnore += sp(2) * n;
          },
          on: (event, ctx, self) => {
            if (event.type !== 'afterHit' || event.source !== self || !ctx.isEnemy(event.target)) return;
            const st = modState<St>(ctx, self, id);
            const els = new Set(ctx.unit(event.target).statuses.filter((s) => s.dot || s.kind === 'dot').map((s) => s.dot?.element));
            let changed = false;
            for (const el of ['Wind', 'Fire', 'Lightning', 'Physical']) {
              if (els.has(el as never) && !st.seen.includes(el)) {
                st.seen.push(el);
                changed = true;
              }
            }
            if (!changed) return;
            ctx.removeStatus(self, 'lc:23022:seer');
            const inst = ctx.apply(self, { id: 'lc:23022:seer', name: '先知', kind: 'buff', stats: { ATK_P: sp(1) }, maxStacks: Math.max(1, Math.round(sp(3))), durationLabel: '本場戰鬥' }, self);
            inst.stacks = st.seen.length;
          },
        },
      ];
    }
    // 23029 那無數個春天 (Nihility): EHR static; Basic/Skill/Ult attacks have sp(1) base chance to apply 卸甲 (+sp(2) VULN, sp(3) turns); against targets with the wearer's DoT, sp(4) base chance upgrades it to 窮寇 (+sp(5) more VULN, blocks 卸甲).
    case '23029': {
      const OUT = 'lc:23029:outlaw';
      return [
        {
          id: 'lc:23029',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'afterAttack' || event.unit !== self) return;
            if (event.kind !== 'basic' && event.kind !== 'skill' && event.kind !== 'ult') return;
            const turns = Math.max(1, Math.round(sp(3)));
            for (const t of event.targets) {
              if (!ctx.alive(t) || !ctx.isEnemy(t) || ctx.status(t, OUT)) continue;
              const landed = tryDebuff(ctx, self, t, { id: 'lc:23029:armor', name: '卸甲', kind: 'debuff', stats: { VULN: sp(2) }, turns, unique: true }, sp(1));
              if (!landed) continue;
              const hasOwnDot = ctx.unit(t).statuses.some((st) => st.kind === 'dot' && st.source === self);
              if (hasOwnDot && chance(ctx, debuffChance(ctx, self, t, sp(4)))) {
                ctx.removeStatus(t, 'lc:23029:armor');
                ctx.apply(t, { id: OUT, name: '窮寇', kind: 'debuff', stats: { VULN: sp(2) + sp(5) }, turns, unique: true }, self);
              }
            }
          },
        },
      ];
    }
    // 23047 海洋為何而歌 (Nihility): EHR static; when an enemy receives a debuff from the wearer, sp(1) base chance to apply 魂迷 (DOT_VULN +sp(3) per wearer debuff, max sp(4), sp(2) turns); allies hitting a 魂迷 enemy gain SPD +sp(5) for sp(6) turns.
    case '23047': {
      const SOUL = 'lc:23047:soul';
      const ownedDebuffs = (ctx: Ctx, self: number, target: number): number =>
        ctx.unit(target).statuses.filter((st) => st.source === self && st.id !== SOUL && (st.kind === 'debuff' || st.kind === 'dot' || st.kind === 'control')).length;
      const syncSoul = (ctx: Ctx, self: number, target: number): void => {
        const inst = ctx.status(target, SOUL);
        if (!inst) return;
        const want = Math.min(Math.max(1, Math.round(sp(4))), Math.max(1, ownedDebuffs(ctx, self, target)));
        if (inst.stacks !== want) {
          inst.stacks = want;
          ctx.touch(target);
        }
      };
      return [
        {
          id: 'lc:23047',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type === 'statusApplied' && event.source === self && ctx.isEnemy(event.target)) {
              const kind = ctx.status(event.target, event.id)?.kind;
              if (kind !== 'debuff' && kind !== 'dot' && kind !== 'control') return;
              if (event.id === SOUL) return;
              if (!ctx.status(event.target, SOUL)) {
                tryDebuff(ctx, self, event.target, { id: SOUL, name: '魂迷', kind: 'debuff', stats: { DOT_VULN: sp(3) }, turns: Math.max(1, Math.round(sp(2))), maxStacks: Math.max(1, Math.round(sp(4))), unique: true }, sp(1));
              }
              syncSoul(ctx, self, event.target);
            } else if (event.type === 'afterAttack' && ctx.def(event.unit).side === 'ally') {
              for (const t of event.targets) {
                if (ctx.alive(t) && ctx.isEnemy(t) && ctx.status(t, SOUL)) {
                  ctx.apply(event.unit, { id: 'lc:23047:spd', name: lc.name, kind: 'buff', stats: { SPD_P: sp(5) }, turns: Math.max(1, Math.round(sp(6))) }, self);
                }
              }
            } else if (event.type === 'unitDown') {
              if (event.unit === self) {
                for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, SOUL);
              } else {
                ctx.removeStatus(event.unit, SOUL);
              }
            }
          },
        },
      ];
    }
    // 23053 花花世界迷人眼 (Elation): CD static; while on the field each Elation character raises the SP cap by sp(1) (max sp(2)); each SP the wearer spends gives +sp(5) Elation DEF ignore (max sp(4) stacks); spending ≥ sp(6) in one turn grants all allies ELATION +sp(3).
    case '23053': {
      const id = 'lc:23053';
      interface St {
        stacks: number;
        spentTurn: number;
        spent: number;
        granted: boolean;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ stacks: 0, spentTurn: -1, spent: 0, granted: false }),
          maxSp: (ctx) => {
            let n = 0;
            for (let i = 0; i < ctx.count(); i++) {
              const d = ctx.def(i);
              if (d.side !== 'ally' || d.summon || !ctx.alive(i)) continue;
              if (getCharacter(d.key.split(':')[0])?.path === 'Elation') n++;
            }
            return Math.min(Math.round(sp(2)), n * Math.round(sp(1)));
          },
          modifyHit: (ctx, self, mods, _target, hit) => {
            if (hit.kind !== 'elation') return;
            const st = modState<St>(ctx, self, id);
            if (st.stacks > 0) mods.defIgnore += sp(5) * Math.min(Math.round(sp(4)), st.stacks);
          },
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            if (event.type !== 'sp' || event.delta >= 0 || event.unit !== self) return;
            if (st.spentTurn !== ctx.st.turnSeq) {
              st.spentTurn = ctx.st.turnSeq;
              st.spent = 0;
            }
            st.spent += -event.delta;
            st.stacks = Math.min(Math.round(sp(4)), st.stacks + (-event.delta));
            if (st.spent >= sp(6) - 1e-9 && !st.granted) {
              st.granted = true;
              for (const a of ctx.alliesOf(self)) {
                if (ctx.alive(a)) ctx.apply(a, { id: 'lc:23053:ad', name: '流量宣傳', kind: 'buff', stats: { ELATION: sp(3) }, unique: true, durationLabel: '本場戰鬥' }, self);
              }
            }
          },
        },
      ];
    }
    // 23056 一場謊言的終幕 (Hunt): CR static; battle start or every sp(1) follow-ups grants 影噬 (sp(2) turns): ATK +sp(3) and all enemies take +sp(4) DMG.
    case '23056': {
      const id = 'lc:23056';
      const SHADOW = 'lc:23056:shadow';
      const VULN = 'lc:23056:vuln';
      interface St {
        count: number;
        active: boolean;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ count: 0, active: false }),
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            const grant = (): void => {
              st.active = true;
              const turns = Math.max(1, Math.round(sp(2)));
              ctx.apply(self, { id: SHADOW, name: '影噬', kind: 'buff', stats: { ATK_P: sp(3) }, turns }, self);
              for (const t of ctx.enemiesOf(self)) ctx.apply(t, { id: VULN, name: '影噬', kind: 'debuff', stats: { VULN: sp(4) }, turns, unique: true }, self);
            };
            const expire = (): void => {
              if (!st.active || ctx.status(self, SHADOW)) return;
              st.active = false;
              for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, VULN);
            };
            if (event.type === 'battleStart') grant();
            else if (event.type === 'afterAttack' && event.unit === self && event.kind === 'fua') {
              st.count += 1;
              if (st.count >= Math.max(1, Math.round(sp(1)))) {
                st.count = 0;
                grant();
              }
              expire();
            } else if (event.type === 'waveStart' || event.type === 'enemyEnter') {
              expire();
              if (st.active) {
                for (const t of ctx.enemiesOf(self)) {
                  if (!ctx.status(t, VULN)) {
                    const rem = ctx.status(self, SHADOW)?.remaining ?? Math.round(sp(2));
                    ctx.apply(t, { id: VULN, name: '影噬', kind: 'debuff', stats: { VULN: sp(4) }, turns: Math.max(1, rem), unique: true }, self);
                  }
                }
              }
            } else if (event.type === 'turnStart' || event.type === 'turnEnd') expire();
          },
        },
      ];
    }
    // 23059 灼盡煉獄的新骸 (Nihility): HP static; once per wave at turn start restore sp(1) Energy; Skill attacks inflict 煉獄 (sp(2) turns): +sp(3) CRIT DMG taken, +sp(4) more from the wearer.
    case '23059': {
      const id = 'lc:23059';
      const HELL = 'lc:23059:hell';
      interface St {
        used: boolean;
      }
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ used: false }),
          modifyHit: (ctx, _self, mods, target) => {
            if (ctx.status(target, HELL)) mods.critDmg += sp(4);
          },
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            if (event.type === 'battleStart' || event.type === 'waveStart') {
              st.used = false;
            } else if (event.type === 'turnStart' && event.unit === self) {
              if (!st.used) {
                st.used = true;
                ctx.restoreEnergy(self, sp(1), lc.name);
              }
            } else if (event.type === 'afterAttack' && event.unit === self && event.kind === 'skill') {
              const turns = Math.max(1, Math.round(sp(2)));
              for (const t of event.targets) {
                if (ctx.alive(t) && ctx.isEnemy(t)) ctx.apply(t, { id: HELL, name: '煉獄', kind: 'debuff', stats: { CD_TAKEN: sp(3) }, turns, unique: true }, self);
              }
            }
          },
        },
      ];
    }
    // 23061 星火悄然閃耀 (Erudition): CR static; when any ally spends ≥ sp(2) SP within their own turn, the wearer gains 閃耀王冠 (sp(3) turns): all allies ignore sp(4)% DEF and the wearer's Skill DMG +sp(1).
    case '23061': {
      const id = 'lc:23061';
      interface Rec {
        turn: number;
        sum: number;
        used: boolean;
      }
      interface St {
        rec: Record<string, Rec>;
      }
      const CROWN = 'lc:23061:crown';
      return [
        {
          id,
          name: lc.name,
          createState: (): St => ({ rec: {} }),
          modifyHit: (ctx, self, mods, _target, hit) => {
            if (hit.kind === 'skill' && ctx.status(self, CROWN)) mods.dmgBoost += sp(1);
          },
          on: (event, ctx, self) => {
            const st = modState<St>(ctx, self, id);
            if (event.type !== 'sp' || event.delta >= 0 || event.unit === undefined || event.unit < 0) return;
            const key = String(event.unit);
            const prev = st.rec[key];
            const rec: Rec = prev && prev.turn === ctx.st.turnSeq ? prev : { turn: ctx.st.turnSeq, sum: 0, used: false };
            st.rec[key] = rec;
            if (rec.used) return;
            rec.sum += -event.delta;
            if (rec.sum >= sp(2) - 1e-9) {
              rec.used = true;
              const turns = Math.max(1, Math.round(sp(3)));
              for (const a of ctx.alliesOf(self)) {
                if (ctx.alive(a)) ctx.apply(a, { id: CROWN, name: '閃耀王冠', kind: 'buff', stats: { DEF_PEN: sp(4) }, turns, unique: true }, self);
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
