import { describe, expect, it } from 'vitest';
import { advance, autoDriver, createBattle, type Driver } from '../../engine/src/index.ts';
import { naturalAv, speedBreakpoints, tOfAv, turnTimes } from './analysis.ts';
import { createSimulation, type SimConfig } from './index.ts';

const logText = (b: { st: { log: { text: string }[] } }): string => b.st.log.map((e) => e.text).join('\n');

describe('March 7th kit (shields, counter, freeze)', () => {
  it('applies a DEF-scaled shield that absorbs damage before HP', () => {
    const b = createSimulation({ team: [{ characterId: '1001', technique: false }], enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000 }] }, { log: true });
    // March acts first and uses her skill (SP 3 -> 2) on herself (only ally)
    advance(b, autoDriver({ ults: 'never' }));
    const shield = b.st.units[0].statuses.find((s) => s.id === 'm7:shield');
    expect(shield).toBeTruthy();
    expect(shield!.shield).toBeGreaterThan(0);
    const def = b.ctx.stats(0).DEF ?? 0;
    // L10: 57% DEF + 760
    expect(shield!.shield!).toBeCloseTo(def * 0.57 + 760, 3);
    // 3 turns + 1 from bonus ability 加護 = 4
    expect(shield!.remaining).toBe(3); // 1 decremented at the end of her own turn
  });

  it('absorbs incoming damage with the shield and triggers the counter on shielded allies hit by enemies', () => {
    const b = createSimulation({ team: [{ characterId: '1001', technique: false }], enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000 }] }, { log: true });
    advance(b, autoDriver({ ults: 'never' })); // March skill → shield
    const shieldBefore = b.st.units[0].statuses.find((s) => s.id === 'm7:shield')!.shield!;
    const hpBefore = b.st.units[0].hp;
    // Let the enemy (next in order) attack March
    const next = advance(b, autoDriver({ ults: 'never' }));
    expect(next).toMatchObject({ kind: 'action', unit: 1 });
    const shieldAfter = b.st.units[0].statuses.find((s) => s.id === 'm7:shield')?.shield ?? 0;
    expect(shieldAfter).toBeLessThan(shieldBefore);
    // either the shield took the whole hit (HP unchanged) or HP took the excess
    expect(b.st.units[0].hp).toBeGreaterThanOrEqual(hpBefore - (shieldBefore - shieldAfter) - 1);
    expect(logText(b)).toContain('護盾吸收');
    // counter follow-up resolved right after the enemy's attack (queueFua)
    expect(logText(b)).toContain('少女的特權·反擊');
  });
});

describe('Natasha kit (heal, HoT, low-HP bonus)', () => {
  it('heals with skill, applies HoT and applies the talent bonus at low HP', () => {
    const b = createSimulation({ team: [{ characterId: '1105', technique: false }, { characterId: '1102', technique: false }], enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.1 }] }, { log: true });
    // Hurt Seele to 20% HP
    const seele = 1;
    b.st.units[seele].hp = b.st.units[seele].maxHp * 0.2;
    const hpBefore = b.st.units[seele].hp;
    // Force Natasha's skill on Seele
    const d: Driver = {
      ults: () => [],
      action: (_bb, unit) => (unit === 0 ? { ability: 'skill', targets: [seele] } : { ability: 'basic', targets: [0] }),
    };
    // Advance until Natasha acts (she may not be first; Seele speed 115 > Natasha 98)
    for (let n = 0; n < 4; n++) {
      const r = advance(b, d);
      if (r.kind === 'action' && r.unit === 0) break;
    }
    const healed = b.st.units[seele].hp - hpBefore;
    // L10: 10.5% of Natasha's Max HP + 280, ×(1 + OHB 10% from 醫者 + 50% talent at ≤30% HP)
    const natHp = b.st.units[0].maxHp;
    expect(healed).toBeGreaterThan(natHp * 0.105 + 280); // talent bonus applied
    expect(b.st.units[seele].statuses.some((s) => s.id === 'nat:hot')).toBe(true);
    // HoT ticks at the start of Seele's next turn
    const hpMid = b.st.units[seele].hp;
    for (let n = 0; n < 6; n++) {
      const r = advance(b, d);
      if (r.kind === 'action' && r.unit === seele) break;
    }
    expect(b.st.units[seele].hp).toBeGreaterThan(hpMid);
    expect(logText(b)).toContain('愛，救護與抉擇');
  });
});

describe('speed analysis helpers', () => {
  it('computes natural AV, turn times and T conversion', () => {
    expect(naturalAv(100)).toBeCloseTo(100, 9);
    expect(naturalAv(115)).toBeCloseTo(10000 / 115, 9);
    expect(turnTimes(100, 250)).toEqual([100, 200]);
    expect(turnTimes(133.34, 150)).toHaveLength(2);
    expect(tOfAv(150)).toBe(0);
    expect(tOfAv(150.01)).toBe(1);
    expect(tOfAv(250)).toBe(1);
    expect(tOfAv(250.01)).toBe(2);
    expect(tOfAv(430.2)).toBe(3);
  });

  it('gives the standard speed breakpoints (2 acts in 0T needs 133.34 SPD, etc.)', () => {
    const rows = speedBreakpoints(3, 4);
    expect(rows[0].av).toBe(150);
    expect(rows[0].need[0]).toBeCloseTo(66.67, 2); // 1 act in 0T
    expect(rows[0].need[1]).toBeCloseTo(133.34, 2); // 2 acts in 0T
    expect(rows[1].need[1]).toBeCloseTo(80, 2); // 2 acts in 1T
    expect(rows[1].need[2]).toBeCloseTo(120, 2); // 3 acts in 1T
    expect(rows[3].need[3]).toBeCloseTo(88.89, 2); // 4 acts in 3T
  });

  it('works end to end: Bronya skill advances Seele to act immediately', () => {
    const cfg: SimConfig = {
      team: [{ characterId: '1101', technique: false }, { characterId: '1102', technique: false }],
      enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000 }],
    };
    const b = createSimulation(cfg, { log: true });
    const bronya = 0, seele = 1;
    const d: Driver = {
      ults: () => [],
      action: (_bb, unit) => (unit === bronya ? { ability: 'skill', targets: [seele] } : { ability: 'basic', targets: [2] }),
    };
    for (let n = 0; n < 10; n++) {
      const r = advance(b, d);
      if (r.kind === 'action' && r.unit === bronya && r.ability === 'skill') break;
    }
    expect(b.st.next).toBe(seele); // advanced 100% → 0 AV, acts immediately
    expect(b.st.units[seele].av).toBe(0);
    void createBattle;
  });
});

describe('action-value timestamps with a 100% action advance', () => {
  it('Bronya skill (100% advance) makes the ally act at the same cumulative AV as Bronya\'s own turn', () => {
    const cfg: SimConfig = {
      team: [{ characterId: '1101', technique: false }, { characterId: '1202', technique: false }],
      enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000 }],
    };
    const b = createSimulation(cfg, { log: false });
    const driver: Driver = { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'skill', targets: [1] } : { ability: 'basic', targets: [u === 1 ? 2 : 0] }) };
    let bronyaTime = -1;
    for (let n = 0; n < 10; n++) {
      const r = advance(b, driver);
      if (r.kind === 'action' && r.unit === 0) {
        bronyaTime = b.st.totalAv;
        break;
      }
    }
    expect(bronyaTime).toBeGreaterThan(90); // Bronya's turn really happens at ~101 AV, not at the previous event's time
    expect(b.st.next).toBe(1); // Tingyun is next
    expect(b.st.units[1].av).toBe(0); // her bar was emptied by the 100% advance
    const r2 = advance(b, driver);
    expect(r2).toMatchObject({ kind: 'action', unit: 1 });
    expect(b.st.totalAv).toBeCloseTo(bronyaTime, 9); // no time passes: same cumulative AV
  });

  it('optimizer readable rows use the resolved timestamp (first action is not 0)', () => {
    const relics = (set4: string, set2: string, sphere: string, rope: string, feet: string = 'SPD') => ({
      pieces: [
        { slot: 'head' as const, setId: set4, level: 15 }, { slot: 'hands' as const, setId: set4, level: 15 },
        { slot: 'body' as const, setId: set4, level: 15, main: 'CR' as const }, { slot: 'feet' as const, setId: set4, level: 15, main: feet as never },
        { slot: 'sphere' as const, setId: set2, level: 15, main: sphere as never }, { slot: 'rope' as const, setId: set2, level: 15, main: rope as never },
      ],
    });
    const cfg: SimConfig = {
      team: [
        { characterId: '1102', technique: false, relics: relics('108', '301', 'Quantum_DMG', 'ATK_P') },
        { characterId: '1101', technique: false, relics: relics('114', '308', 'Wind_DMG', 'ERR') },
      ],
      enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 0.3 }],
    };
    // imported lazily to keep this file's main imports tidy
    const { optimizeActions } = requireOptimizer();
    const res = optimizeActions(cfg, { beamWidth: 8, maxDepth: 14 });
    expect(res.readable.length).toBe(res.plan.length);
    expect(res.readable[0].av).toBeGreaterThan(20); // Seele first turn (~71 AV at 140 SPD); the old bug reported the pre-step value 0
    for (let i = 1; i < res.readable.length; i++) expect(res.readable[i].av).toBeGreaterThanOrEqual(res.readable[i - 1].av - 1e-9);
  });
});

// Static import is cleaner than a dynamic one; hoisted helper keeps the test body above readable.
import { optimizeActions as _optimizeActions } from '../../optimizer/src/index.ts';
function requireOptimizer(): { optimizeActions: typeof _optimizeActions } {
  return { optimizeActions: _optimizeActions };
}
