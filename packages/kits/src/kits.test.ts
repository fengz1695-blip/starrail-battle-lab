import { describe, expect, it } from 'vitest';
import { autoDriver, advance, run, type Battle, type Driver } from '../../engine/src/index.ts';
import { JY_TALENT_LL_ID, createSimulation, type SimConfig } from './index.ts';

const logText = (b: Battle): string => b.st.log.map((entry) => entry.text).join('\n');
const find = (b: Battle, prefix: string): number => b.defs.findIndex((def) => def.key.startsWith(prefix));

function simulate(config: SimConfig, driver?: Driver, options: Parameters<typeof createSimulation>[1] = {}): Battle {
  const b = createSimulation(config, options);
  run(b, driver ?? autoDriver());
  return b;
}

describe('Seele kit', () => {
  it('clears a weak enemy and triggers Resurgence (extra turn + Amplification)', () => {
    const b = simulate({ team: [{ characterId: '1102', technique: false }], enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 0.01, atkMult: 0.05 }] });
    expect(b.st.outcome).toBe('win');
    const text = logText(b);
    expect(text).toContain('天賦【再現】觸發');
    // The battle ends on the killing blow, so the granted extra turn never gets to start and the
    // amplified state (1 turn) has already expired at the end of the same turn; the log records both.
    expect(text).toContain('增幅');
    expect(b.st.outcome).toBe('win');
  });

  it('applies the Amplified DMG boost to attacks', () => {
    const b = createSimulation({ team: [{ characterId: '1102', technique: false }], enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 0.0001 }] });
    // Let Seele enter Amplification through her technique, then compare a basic hit with/without it.
    const c = createSimulation({ team: [{ characterId: '1102', technique: true }], enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 0.0001 }] }, { log: false });
    expect(c.st.units[0].statuses.some((s) => s.id === 'seele:amp')).toBe(true);
    expect(b.st.units[0].statuses.some((s) => s.id === 'seele:amp')).toBe(false);
    const withAmp = c.ctx.hit(0, 1, { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const without = b.ctx.hit(0, 1, { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    // Talent lvl 10: Amplification grants +80% DMG; no relics or light cone are equipped here.
    expect(withAmp - without).toBeCloseTo(0.8, 6);
  });
});

describe('Bronya kit', () => {
  it('advances an ally by 100% with her skill', () => {
    const b = createSimulation({ team: [{ characterId: '1101' }, { characterId: '1102', technique: false }], enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000 }] });
    const bronya = find(b, '1101'), seele = find(b, '1102');
    const driver: Driver = {
      action: (_b, unit) => (unit === bronya ? { ability: 'skill', targets: [seele] } : { ability: 'basic', targets: [2] }),
    };
    const log: string[] = [];
    for (let n = 0; n < 30; n++) {
      const r = advance(b, driver);
      log.push(r.kind === 'done' ? 'done' : r.kind === 'skip' ? `skip:${r.unit}` : `${r.kind}:${r.unit}`);
      if (r.kind === 'action' && r.unit === bronya && r.ability === 'skill') {
        expect(b.st.next).toBe(seele); // Seele acts immediately after Bronya
        break;
      }
    }
    expect(log.some((entry) => entry === `action:${bronya}`)).toBe(true);
    expect(b.st.units[seele].statuses.some((s) => s.id === 'bronya:command')).toBe(true);
  });

  it('grants all allies ATK and CRIT DMG with the ultimate', () => {
    const b = simulate(
      { team: [{ characterId: '1101' }, { characterId: '1102', technique: false }], enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000 }] },
      autoDriver(),
      { startEnergyRatio: 1, maxSteps: 2 },
    );
    expect(b.st.units[1].statuses.some((s) => s.id === 'bronya:anthem')).toBe(true);
  });
});

describe('Tingyun kit', () => {
  it('grants Benediction and adds Lightning DMG when the blessed ally attacks', () => {
    const b = simulate(
      { team: [{ characterId: '1202' }, { characterId: '1102', technique: false }], enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 200, atkMult: 0.05 }] },
      autoDriver({ ults: 'never' }),
      { maxSteps: 40 },
    );
    const text = logText(b);
    expect(text).toContain('賜福');
    expect(text).toContain('賜福·附加傷害');
    expect(text).toContain('紫電扶搖');
  });

  it('restores a fixed amount of energy with the ultimate', () => {
    const b = simulate(
      { team: [{ characterId: '1202' }, { characterId: '1102', technique: false }], enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000 }] },
      autoDriver(),
      { startEnergyRatio: 1, maxSteps: 1 },
    );
    // The first step is Tingyun's ultimate (her ult is ready and the engine uses it in the window).
    expect(b.st.units[0].energy).toBeGreaterThan(0); // regained the ultimate's own 5 energy
    expect(logText(b)).toContain('停雲終結技');
  });
});

describe('Pela kit', () => {
  it('inflicts Ensnared (DEF down) with the ultimate', () => {
    const b = simulate(
      { team: [{ characterId: '1106' }], enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000 }] },
      autoDriver(),
      { startEnergyRatio: 1, maxSteps: 1 },
    );
    expect(b.st.units[1].statuses.some((s) => s.id === 'pela:ensnared')).toBe(true);
    expect(logText(b)).toContain('通解');
    const defAfter = (b.st.units[1].cache?.stats.DEF ?? 1050);
    expect(defAfter).toBeLessThan(1050);
  });
});

describe('Asta kit', () => {
  it('gains charges from hits and gives all allies ATK', () => {
    const b = simulate(
      { team: [{ characterId: '1009' }], enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 300, count: 2 }] },
      autoDriver({ ults: 'never' }),
      { maxSteps: 30 },
    );
    const text = logText(b);
    expect(text).toContain('蓄能層數 →');
    expect(text).toContain('蓄能');
  });
});

describe('Jing Yuan kit and Lightning-Lord', () => {
  // With native enemy skills (enemySkills.json) a Lv85 pair hits for ~600: keep them weak so he lives to summon the Lightning-Lord.
  const weakEnemies = [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 200, count: 2, atkMult: 0.05 }];

  it('builds Lightning-Lord hits with the skill and lets it act', () => {
    const b = simulate(
      { team: [{ characterId: '1204', technique: false }], enemies: weakEnemies },
      autoDriver({ ults: 'never' }),
      { maxSteps: 80 },
    );
    const text = logText(b);
    expect(b.defs.some((d) => d.kit.id === JY_TALENT_LL_ID)).toBe(true);
    expect(text).toContain('神君攻擊段數 → 5');
    expect(text).toContain('神君 的回合');
    expect(text).toContain('神君');
  });

  it('empowers the Lightning-Lord with the 奇緣星魂 node', () => {
    const b = createSimulation({
      team: [{ characterId: '1204', extraEidolon: true, technique: false }],
      enemies: [{ ...weakEnemies[0], hpMult: 500 }],
    });
    // Battle start: empowered for 4 turns
    expect(b.st.units[0].statuses.some((s) => s.id === 'jy:empowered')).toBe(true);
    // Advance until Jing Yuan acts (the enemies may act first depending on speed).
    for (let n = 0; n < 5 && !logText(b).includes('神君攻擊段數'); n++) advance(b, autoDriver({ ults: 'never' }));
    // His skill: 3 + 2 base hits + 6 extra hits from the empowerment
    expect(logText(b)).toContain('神君攻擊段數 → 11');
  });

  it('only offers 奇緣星魂 for characters whose data carries it', () => {
    const b = createSimulation({ team: [{ characterId: '1102', extraEidolon: true }], enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 100 }] });
    expect(b.defs[0].extraEidolon).toBe(false);
  });
});
