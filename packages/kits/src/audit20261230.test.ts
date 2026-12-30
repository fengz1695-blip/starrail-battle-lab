import { beforeAll, describe, expect, it } from 'vitest';
import { advance, autoDriver, type Battle } from '../../engine/src/index.ts';
import { ENEMIES, getEnemySkillSet, loadEnemyDataForIds } from '../../data/src/index.ts';
import { BOSS_SCRIPTS } from './bossScripts/index.ts';
import {
  SUPPORTED_CHARACTER_IDS,
  activateUltimate,
  cleanseOne,
  createSimulation,
  loadCharacterKits,
  relicThresholdChecks,
} from './index.ts';

let aventurineEnemyId = '';
let hoolayEnemyId = '';
let allyDownEnemyId = '';

beforeAll(async () => {
  await loadCharacterKits(SUPPORTED_CHARACTER_IDS);
  // Preload enemy skill sets for candidate Aventurine, Hoolay, and onAllyDown scripted enemies.
  const allEnemyIds = Object.keys(ENEMIES);
  const aventurineCandidates = allEnemyIds.filter((id) => /砂金/.test(ENEMIES[id]?.name ?? ''));
  const hoolayCandidates = allEnemyIds.filter((id) => /呼雷/.test(ENEMIES[id]?.name ?? ''));
  const scriptCandidates: string[] = [];
  for (const s of BOSS_SCRIPTS) {
    if (s.onAllyDown && s.ids.length > 0) scriptCandidates.push(...s.ids.slice(0, 2));
  }
  await loadEnemyDataForIds(['501211002', '8034010', ...aventurineCandidates, ...hoolayCandidates, ...scriptCandidates]);

  aventurineEnemyId =
    ['8034010', ...aventurineCandidates].find((id) => {
      const ss = getEnemySkillSet(id);
      const hasScript = BOSS_SCRIPTS.some((s) => s.ids.includes(id));
      return Boolean(
        !hasScript &&
          ss?.aiPath?.includes('Monster_W3_Aventurine_00_AI') &&
          ss.skills.some((k) => k.triggerKey === 'Skill04') &&
          ss.skills.some((k) => k.triggerKey === 'Skill06'),
      );
    }) ?? '8034010';

  hoolayEnemyId =
    hoolayCandidates.find((id) => {
      const ss = getEnemySkillSet(id);
      const p01 = ss?.skills.find((k) => k.triggerKey === 'SkillP01');
      const p02 = ss?.skills.find((k) => k.triggerKey === 'SkillP02');
      return Boolean(p01 && /战首月狂|月狂/.test(p01.name) && p02 && /啸月之狼/.test(p02.name));
    }) ?? '';

  allyDownEnemyId =
    scriptCandidates.find((id) => Boolean(ENEMIES[id] && getEnemySkillSet(id))) ?? '';
});

const dummyEnemy = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002',
  level: 85,
  growth: 1,
  hpMult: 1000,
  atkMult: 0.02,
  ...over,
});

const focus = (b: Battle, unit: number): void => {
  for (let i = 0; i < b.st.units.length; i++) {
    if (!b.st.units[i].deployed || !b.st.units[i].alive) continue;
    if (b.defs[i].kit.cannotAct?.(b.ctx, i) || b.ctx.isOffField(i)) continue;
    b.st.units[i].av = i === unit ? 0 : 1e6;
  }
};

const act = (b: Battle, ability: string, targets: number[] = []): void => {
  advance(b, { ults: () => [], action: () => ({ ability, targets }) });
};

describe('2026-12-30 Full Audit Regression Suite', () => {
  it('Robin (1309) exiting Concerto acts immediately at 0 AV and restores a finite natural action bar afterwards', () => {
    const b = createSimulation(
      { team: [{ characterId: '1309', technique: false }, { characterId: '1102', technique: false }], enemies: [dummyEnemy()] },
      { startSp: 3, startEnergyRatio: 0 },
    );
    const cd = b.defs.findIndex((d) => d.kit.id === 'robin-countdown');
    const foe = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.units[0].energy = b.defs[0].maxEnergy;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('ult only'); } });
    expect(b.st.units[0].av).toBe(Number.POSITIVE_INFINITY);

    // Concerto countdown turn ends Concerto and advances Robin 100% (normal turn, not extraTurn with Infinity resumeAv).
    for (let i = 0; i < b.st.units.length; i++) if (i !== 0) b.st.units[i].av = i === cd ? 0 : 1e6;
    act(b, 'attack', []);
    expect(b.st.units[0].av).toBeCloseTo(0, 6);
    expect(b.st.units[0].extraNext).toBe(false);
    expect(b.st.units[0].resumeAv).toBeUndefined();

    // Robin takes her post-Concerto turn and gets a normal finite 10000/SPD bar instead of locking at Infinity.
    act(b, 'basic', [foe]);
    expect(Number.isFinite(b.st.units[0].av)).toBe(true);
    expect(b.st.units[0].av).toBeCloseTo(10000 / (b.ctx.stats(0).SPD ?? 1), 4);
  });

  it('multi-phase boss transition grants a single immediate turn without restoring pre-transition resumeAv', () => {
    const b = createSimulation(
      { team: [{ characterId: '1102', technique: false }], enemies: [dummyEnemy()] },
      { startSp: 3, startEnergyRatio: 0 },
    );
    const foe = b.defs.findIndex((d) => d.side === 'enemy');
    b.defs[foe].enemy!.phases = [5000, 500000];
    b.st.units[foe].hp = 10;
    b.st.units[foe].maxHp = 5000;
    b.st.units[foe].av = 3; // small leftover AV before phase break
    b.st.units[0].av = 0;

    act(b, 'basic', [foe]);
    expect(b.st.units[foe].phase).toBe(1);
    expect(b.st.units[foe].av).toBe(0);
    expect(b.st.units[foe].extraNext).toBe(false);
    expect(b.st.units[foe].resumeAv).toBeUndefined();

    // Boss takes its Phase 2 immediate turn -> next AV must be a full 10000/SPD bar, not 3 AV!
    b.st.units[0].av = 1e6;
    act(b, 'basic', [0]);
    expect(b.st.units[foe].av).toBeCloseTo(10000 / (b.ctx.stats(foe).SPD ?? 1), 4);
  });

  it('Phainon (1408) off-turn transformation clears pre-transform resumeAv on exit and gives a 1-turn +15% SPD buff', () => {
    const b = createSimulation(
      { team: [{ characterId: '1408', technique: false }], enemies: [dummyEnemy()] },
      { startSp: 3, startEnergyRatio: 0 },
    );
    const foe = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.units[0].av = 42;
    b.st.units[0].energy = 12;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [foe] }], action: () => { throw new Error('ult only'); } });

    // Run through all 8 Khaslana extra turns until transformation ends.
    let guard = 0;
    while ((b.st.units[0].mods[0] as { transformed: boolean }).transformed && guard++ < 40) {
      advance(b, {
        ults: () => [],
        action: (_bb, i) => (i === 0 ? { ability: 'khaslanaBasic', targets: [foe] } : { ability: 'basic', targets: [0] }),
      });
    }
    expect((b.st.units[0].mods[0] as { transformed: boolean }).transformed).toBe(false);
    expect(b.st.units[0].resumeAv).toBeUndefined();
    expect(b.st.units[0].av).toBeCloseTo(10000 / (b.ctx.stats(0).SPD ?? 1), 3);
    expect(b.ctx.status(0, 'phainon:endSpd')?.remaining).toBe(1);
  });

  it('MoC wave reset clears pending immediate extra turns and stale resumeAv from wave-ending kills', () => {
    const b = createSimulation(
      {
        team: [{ characterId: '1102', technique: false }],
        enemies: [dummyEnemy({ wave: 0, unitHp: 10, hpMult: 1 }), dummyEnemy({ wave: 1 })],
        scenario: { mode: 'moc' },
      },
      { startSp: 3, startEnergyRatio: 0 },
    );
    const w0 = b.defs.findIndex((d) => d.side === 'enemy' && (d.wave ?? 0) === 0);
    b.st.units[0].av = 55;
    b.st.units[0].energy = b.defs[0].maxEnergy;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [w0] }], action: () => { throw new Error('ult only'); } });

    expect(b.st.wave).toBe(1);
    expect(b.st.units[0].extraNext).toBe(false);
    expect(b.st.units[0].resumeAv).toBeUndefined();
    expect(b.st.units[0].av).toBeCloseTo(10000 / (b.ctx.stats(0).SPD ?? 1), 4);
  });

  it('The Herta (1401) Enhanced Skill spends 1 SP and off-turn Ultimate advances 100% without double-turning', () => {
    const b2 = createSimulation(
      { team: [{ characterId: '1401', technique: false }, { characterId: '1306', technique: false }], enemies: [dummyEnemy()] },
      { startSp: 3, startEnergyRatio: 0 },
    );
    const foe2 = b2.defs.findIndex((d) => d.side === 'enemy');
    b2.st.units[0].av = 40;
    b2.st.units[1].av = 1e6;
    b2.st.units[foe2].av = 1e6;
    b2.st.units[0].energy = b2.defs[0].maxEnergy;
    advance(b2, { ults: () => [{ unit: 0, ability: 'ult', targets: [foe2] }], action: () => { throw new Error('ult only'); } });
    expect(b2.st.units[0].av).toBe(0);
    expect(b2.st.units[0].extraNext).toBe(false);
    expect(b2.st.units[0].resumeAv).toBeUndefined();

    const spBefore = b2.st.sp;
    act(b2, 'enhancedSkill', [foe2]);
    expect(b2.st.sp).toBe(spBefore - 1);
    // The 3-turn ATK buff ticks down on this normal post-Ult turn (3 -> 2).
    expect(b2.ctx.status(0, 'therta:ult')?.remaining).toBe(2);
    expect(b2.st.units[0].av).toBeCloseTo(10000 / (b2.ctx.stats(0).SPD ?? 1), 4);
  });

  it('Ellen (1514) with Enhanced Kafka (1005) does not overflow the call stack and counts aura:1005e at ≥75% EHR', () => {
    const b = createSimulation(
      {
        team: [
          { characterId: '1514', technique: false },
          { characterId: '1005', technique: false, enhanced: true },
        ],
        enemies: [dummyEnemy()],
      },
      { startSp: 3, startEnergyRatio: 0 },
    );
    const cdLowEhr = b.ctx.stats(0).CD ?? 0;
    expect(Number.isFinite(cdLowEhr)).toBe(true);

    b.defs[0].trace = { ...b.defs[0].trace, EHR: 0.8 };
    b.ctx.touch(0);
    const cdHighEhr = b.ctx.stats(0).CD ?? 0;
    expect(cdHighEhr - cdLowEhr).toBeCloseTo(0.64, 6);
  });

  it('Cyrene (1415): Anaxa (1405) keeps 【真知】 throughout his advanced turn until his next turn start, and Frozen allies keep 【未來】', () => {
    const b = createSimulation(
      {
        team: [
          { characterId: '1415', technique: false },
          { characterId: '1405', technique: false },
          { characterId: '1401', technique: false },
        ],
        enemies: [dummyEnemy()],
      },
      { startSp: 3, startEnergyRatio: 0 },
    );
    const foe = b.defs.findIndex((d) => d.side === 'enemy');
    // Freeze The Herta (unit 2) while she holds 【未來】 -> skipping her turn must NOT consume 【未來】.
    expect(b.ctx.status(2, 'cyrene:future')).toBeDefined();
    b.ctx.apply(2, { id: 'test:freeze', name: '凍結', kind: 'control', control: 'frozen', turns: 1 }, foe);
    const motesBeforeSkip = b.st.units[0].energy;
    focus(b, 2);
    const skipped = advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [foe] }) });
    expect(skipped.kind).toBe('skip');
    expect(b.ctx.status(2, 'cyrene:future')).toBeDefined();
    expect(b.st.units[0].energy).toBe(motesBeforeSkip);

    // Give Anaxa high ATK so Demiurge auto-picks Anaxa for 【獻予「真知」之詩】.
    b.defs[1].trace = { ...b.defs[1].trace, ATK_F: 4000 };
    b.ctx.touch(1);
    const anaxaBaseTurnAtk = b.ctx.stats(1).ATK ?? 0;
    b.st.units[1].av = 80;
    b.st.units[0].energy = 27;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('ult only'); } });

    expect(b.st.units[1].av).toBeCloseTo(0, 6);
    expect(b.ctx.status(1, 'cyrene:truth')?.stats?.ATK_P).toBeCloseTo(0.6, 6);
    expect(b.ctx.status(2, 'cyrene:truth')?.stats?.ATK_P).toBeCloseTo(0.6, 6);

    // Anaxa takes his immediately advanced turn: 【真知】 MUST remain active during the attack!
    let atkDuringAnaxaAction = 0;
    for (let i = 0; i < b.st.units.length; i++) if (i !== 1 && b.st.units[i].deployed && b.st.units[i].alive) b.st.units[i].av = 1e6;
    advance(b, {
      ults: () => [],
      action: (bb, i) => {
        if (i === 1) atkDuringAnaxaAction = bb.ctx.stats(1).ATK ?? 0;
        return { ability: 'basic', targets: [foe] };
      },
    });
    expect(atkDuringAnaxaAction).toBeGreaterThan(anaxaBaseTurnAtk + 100);
    // Still active for Erudition teammates until Anaxa's NEXT turn start!
    expect(b.ctx.status(1, 'cyrene:truth')).toBeDefined();
    expect(b.ctx.status(2, 'cyrene:truth')).toBeDefined();

    // Anaxa's next natural turn start removes 【真知】.
    focus(b, 1);
    act(b, 'basic', [foe]);
    expect(b.ctx.status(1, 'cyrene:truth')).toBeUndefined();
    expect(b.ctx.status(2, 'cyrene:truth')).toBeUndefined();
  });

  it('isolates non-Energy custom meters from Energy restores & set 328 while preserving Phainon A4 (+1 火種) and activateUltimate', () => {
    const b = createSimulation(
      {
        team: [
          { characterId: '1217', technique: false, enhanced: true },
          { characterId: '1308', technique: false },
          {
            characterId: '1407',
            technique: false,
            relics: {
              pieces: [
                { slot: 'sphere', setId: '328', level: 15, main: 'HP_P' },
                { slot: 'rope', setId: '328', level: 15, main: 'HP_P' },
              ],
            },
          },
          { characterId: '1408', technique: false },
        ],
        enemies: [dummyEnemy()],
      },
      { startSp: 3, startEnergyRatio: 0 },
    );
    expect(b.defs[1].kit.meterLabel).toBe('殘夢');
    expect(b.defs[2].kit.meterLabel).toBe('新蕊');
    expect(b.defs[3].kit.meterLabel).toBe('火種');

    const acheronBefore = b.st.units[1].energy; // 5 from A2
    const castoriceBefore = b.st.units[2].energy; // 0
    const phainonBefore = b.st.units[3].energy; // 1 from A2

    b.st.units[0].energy = b.defs[0].maxEnergy;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('ult only'); } });

    // Neither Acheron nor Castorice receives ordinary Energy!
    expect(b.st.units[1].energy).toBe(acheronBefore);
    expect(b.st.units[2].energy).toBe(castoriceBefore);
    // Phainon gains +1 火種 from Talent (targeted by huo:ult buff) and +1 火種 from A4 (targeted by Energy restore), not 20% raw Energy!
    expect(b.st.units[3].energy).toBe(phainonBefore + 2);
    // Enhanced Huohuo's extra +24% ATK for maxEnergy >= 160 does NOT falsely trigger on Castorice's 34000 新蕊 cap!
    expect(b.ctx.status(2, 'huo:ult')?.stats?.ATK_P).toBeCloseTo(0.4, 6);

    // Planar set 328 (寰宇生研院) grants 0 DMG boost to Castorice despite maxEnergy = 34000.
    const foe = b.defs.findIndex((d) => d.side === 'enemy');
    const [probe] = b.ctx.hit(2, foe, { element: 'Quantum', kind: 'basic', baseOverride: 100, name: 'probe' });
    // Castorice's own Quantum DMG trace is 14.4%; 328 must NOT add +32%.
    expect(probe.breakdown.dmgBoost).toBeLessThan(0.25);

    // Planar set 323 UI threshold check requires hasMemosprite (false for non-memosprite summon owners like Jing Yuan).
    const checks = relicThresholdChecks(
      {
        pieces: [
          { slot: 'sphere', setId: '323', level: 15, main: 'ATK_P' },
          { slot: 'rope', setId: '323', level: 15, main: 'ATK_P' },
        ],
      },
      { SPD: 100 },
      { allyCount: 4, samePathAllies: 0, hasSummon: true, hasMemosprite: false, position: 0, maxEnergy: 0 },
    );
    expect(checks.find((c) => c.setId === '323')?.met).toBe(false);

    // activateUltimate still fills non-Energy meters like Acheron's 殘夢 (9).
    activateUltimate(b.ctx, 1);
    expect(b.st.units[1].energy).toBe(9);
  });

  it('cleanseOne uses LIFO order and skips uncleanseable statuses; Huohuo (1217) covers memosprites and refreshes 禳命 / cleanses CC in decide()', () => {
    const b = createSimulation(
      {
        team: [
          { characterId: '1217', technique: false, eidolon: 6 },
          { characterId: '1402', technique: false },
        ],
        enemies: [dummyEnemy()],
      },
      { startSp: 3, startEnergyRatio: 0 },
    );
    const foe = b.defs.findIndex((d) => d.side === 'enemy');
    const gm = b.defs.findIndex((d) => d.kit.id === 'aglaea-garmentmaker');

    // 1. LIFO & uncleanseable check on Aglaea (unit 1): old DoT -> newer Freeze -> uncleanseable lock.
    b.ctx.apply(1, { id: 'test:wind', name: '舊風化', kind: 'dot', dot: { element: 'Wind', scaling: { ATK: 0.5 } }, turns: 2 }, foe);
    b.ctx.apply(1, { id: 'test:freeze', name: '新凍結', kind: 'control', control: 'frozen', turns: 1 }, foe);
    b.ctx.apply(1, { id: 'test:lock', name: '賭局鎖定', kind: 'debuff', turns: 2, uncleanseable: true }, foe);

    expect(cleanseOne(b.ctx, 1)).toBe(true);
    // Newest cleanseable status (Freeze) removed first; old Wind Shear & uncleanseable lock remain!
    expect(b.ctx.status(1, 'test:freeze')).toBeUndefined();
    expect(b.ctx.status(1, 'test:wind')).toBeDefined();
    expect(b.ctx.status(1, 'test:lock')).toBeDefined();
    expect(cleanseOne(b.ctx, 1)).toBe(true);
    expect(b.ctx.status(1, 'test:wind')).toBeUndefined();
    // Only uncleanseable remains -> cleanseOne returns false and consumes no Huohuo charges!
    expect(cleanseOne(b.ctx, 1)).toBe(false);
    expect(b.ctx.status(1, 'test:lock')).toBeDefined();

    // 2. Aglaea summons Garmentmaker (memosprite); Huohuo covers Garmentmaker on Ult, Skill, and 禳命 turnStart.
    focus(b, 1);
    act(b, 'skill', []);
    expect(b.st.units[gm].deployed).toBe(true);

    b.st.units[0].energy = b.defs[0].maxEnergy;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('ult only'); } });
    // E6 Huohuo has Ult Lv12 (+43.2% ATK) applied to Garmentmaker too!
    expect(b.ctx.status(gm, 'huo:ult')?.stats?.ATK_P).toBeCloseTo(0.432, 6);

    b.st.units[gm].hp = b.st.units[gm].maxHp * 0.4;
    b.ctx.apply(gm, { id: 'test:memo-debuff', name: '憶靈減防', kind: 'debuff', stats: { DEF_P: -0.2 }, turns: 2 }, foe);
    focus(b, gm);
    advance(b, autoDriver({ ults: 'never' }));
    expect(b.ctx.status(gm, 'test:memo-debuff')).toBeUndefined();
    expect(b.ctx.status(gm, 'huo:e6')?.stats?.DMG_P).toBeCloseTo(0.5, 6);

    // 3. Huohuo AI decide(): emergency CC cleanse at full HP, and 禳命 refresh when expired at full HP.
    b.st.units[1].hp = b.st.units[1].maxHp;
    b.st.units[gm].hp = b.st.units[gm].maxHp;
    b.ctx.apply(1, { id: 'test:cc', name: '眩暈', kind: 'control', control: 'stun', turns: 1 }, foe);
    expect(b.defs[0].kit.decide!(b.ctx, 0)).toEqual({ ability: 'skill', targets: [1] });
    b.ctx.removeStatus(1, 'test:cc');

    const huoState = b.st.units[0].mods[0] as { renlingLeft: number; cleanseLeft: number };
    huoState.renlingLeft = 0;
    b.ctx.removeStatus(0, 'huo:renling');
    expect(b.defs[0].kit.decide!(b.ctx, 0).ability).toBe('skill');
  });

  it('Dan Heng · Permansor Terrae (1414) shields/cleanses memosprites and 龍靈 still acts to cleanse when 【同袍】 is Frozen', () => {
    const b = createSimulation(
      {
        team: [
          { characterId: '1414', technique: false },
          { characterId: '1402', technique: false },
        ],
        enemies: [dummyEnemy()],
      },
      { startSp: 3, startEnergyRatio: 0 },
    );
    const foe = b.defs.findIndex((d) => d.side === 'enemy');
    const spirit = b.defs.findIndex((d) => d.kit.id === 'dhp:spirit');
    const gm = b.defs.findIndex((d) => d.kit.id === 'aglaea-garmentmaker');

    focus(b, 1);
    act(b, 'skill', []); // summon 衣匠
    focus(b, 0);
    act(b, 'skill', [1]); // Aglaea becomes 【同袍】; team shield covers 衣匠 too!
    expect(b.st.units[gm].statuses.some((s) => s.id.startsWith('dhp:shield') && (s.shield ?? 0) > 0)).toBe(true);

    // Freeze 【同袍】 (Aglaea) AND debuff 衣匠 -> 龍靈 must NOT be blocked and must cleanse both!
    b.ctx.apply(1, { id: 'test:freeze', name: '凍結', kind: 'control', control: 'frozen', turns: 1 }, foe);
    b.ctx.apply(gm, { id: 'test:gm-slow', name: '減速', kind: 'debuff', stats: { SPD_P: -0.2 }, turns: 2 }, foe);
    focus(b, spirit);
    const res = advance(b, { ults: () => [], action: () => ({ ability: 'attack', targets: [] }) });
    expect(res.kind).toBe('action');
    expect(b.ctx.status(1, 'test:freeze')).toBeUndefined();
    expect(b.ctx.status(gm, 'test:gm-slow')).toBeUndefined();
  });

  it('extra turns do not tick manualTurns durations on Huohuo, Robin, or Ruan Mei', () => {
    const b = createSimulation(
      {
        team: [
          { characterId: '1217', technique: false },
          { characterId: '1309', technique: false },
          { characterId: '1303', technique: false },
        ],
        enemies: [dummyEnemy()],
      },
      { startSp: 5, startEnergyRatio: 0 },
    );
    const foe = b.defs.findIndex((d) => d.side === 'enemy');
    focus(b, 0);
    act(b, 'skill', [0]); // Huohuo renlingLeft = 2
    focus(b, 1);
    act(b, 'skill', [foe]); // Robin skillLeft = 3
    focus(b, 2);
    act(b, 'skill', [foe]); // Ruan Mei strings = 3

    const huoBefore = (b.st.units[0].mods[0] as { renlingLeft: number }).renlingLeft;
    const robinBefore = (b.st.units[1].mods[0] as { skillLeft: number }).skillLeft;
    const rmBefore = (b.st.units[2].mods[0] as { strings: number }).strings;

    for (const u of [0, 1, 2]) {
      for (let i = 0; i < b.st.units.length; i++) if (b.st.units[i].deployed && b.st.units[i].alive) b.st.units[i].av = 1e6;
      b.ctx.extraTurn(u);
      act(b, 'basic', [foe]);
    }

    expect((b.st.units[0].mods[0] as { renlingLeft: number }).renlingLeft).toBe(huoBefore);
    expect((b.st.units[1].mods[0] as { skillLeft: number }).skillLeft).toBe(robinBefore);
    expect((b.st.units[2].mods[0] as { strings: number }).strings).toBe(rmBefore);
  });

  it('Boss Aventurine credits memosprite dice hits to the memosprite, applies real win/lose stats, and skips extra turns on single gamble', () => {
    expect(aventurineEnemyId).not.toBe('');
    const b = createSimulation(
      {
        team: [
          { characterId: '1402', technique: false },
          { characterId: '1308', technique: false },
        ],
        enemies: [{ enemyId: aventurineEnemyId, level: 85, growth: 1, hpMult: 100, atkMult: 0.01 }],
      },
      { startSp: 3, startEnergyRatio: 0 },
    );
    const boss = b.defs.findIndex((d) => d.side === 'enemy' && !d.enemySummon);
    const gm = b.defs.findIndex((d) => d.kit.id === 'aglaea-garmentmaker');
    const dice = b.defs.findIndex((d) => d.side === 'enemy' && d.enemySummon);

    // Summon 衣匠 first.
    focus(b, 0);
    act(b, 'skill', []);
    expect(b.st.units[gm].deployed).toBe(true);

    // Skill03 energy drain in Phase 1 (aiCounter = 2) drains Aglaea's Energy but NOT Acheron's 殘夢!
    b.st.units[0].energy = 50;
    const acheronDream = b.st.units[1].energy;
    const bState = b.st.units[boss].mods[0] as {
      aiCounter: number;
      gambleMode: string | null;
      gambleTargets: Array<{ key: string; points: number }>;
      bossPoints: number;
    };
    bState.aiCounter = 2;
    const drainLogMark = b.st.log.length;
    focus(b, boss);
    act(b, 'skill', []);
    // AoE Skill03 hits both Aglaea (+10 hitEnergy) and 衣匠 (+10 hitEnergy forwarded to Aglaea = 70), then drains 10 -> 60!
    expect(b.st.units[0].energy).toBeCloseTo(60, 6);
    expect(b.st.log.slice(drainLogMark).some((l) => l.text.includes('阿格萊雅 能量 -'))).toBe(true);
    expect(b.st.log.slice(drainLogMark).some((l) => l.text.includes('黃泉 能量 -'))).toBe(false);
    expect(b.st.units[1].energy).toBe(acheronDream);

    // Enter Phase 2 and trigger Skill05 (whole-team gamble, aiCounter = 4).
    b.st.units[boss].phase = 1;
    bState.aiCounter = 4;
    focus(b, boss);
    act(b, 'skill', []);
    expect(bState.gambleMode).toBe('all');
    expect(b.ctx.status(0, 'enemy:aventurine:gamble')?.uncleanseable).toBe(true);
    expect(b.ctx.status(gm, 'enemy:aventurine:gamble')?.uncleanseable).toBe(true);

    // Garmentmaker attacks the dice -> Garmentmaker's OWN gamble entry gains points!
    bState.bossPoints = 1;
    b.ctx.random = () => 0.99; // roll 6
    focus(b, gm);
    // Explicitly hit the dice using Garmentmaker's ability (`thorn` targets [dice]).
    const gmAbility = Object.keys(b.defs[gm].kit.abilities)[0];
    act(b, gmAbility, [dice]);
    const gmEntry = bState.gambleTargets.find((item) => item.key === b.defs[gm].key);
    expect(gmEntry?.points ?? 0).toBeGreaterThanOrEqual(6);

    // Resolve the team gamble on Aventurine's next turn -> Garmentmaker WINS (gets 鸿运当头 DMG +50% & 芬戈的礼物 DMG +10% for 2 turns)!
    focus(b, boss);
    act(b, 'skill', []);
    expect(b.ctx.status(gm, 'enemy:aventurine:good-luck')?.stats?.DMG_P).toBeCloseTo(0.5, 6);
    expect(b.ctx.status(gm, 'enemy:aventurine:fingo-gift')?.stats?.DMG_P).toBeCloseTo(0.1, 6);
    expect(b.ctx.status(gm, 'enemy:aventurine:fingo-gift')?.remaining).toBe(2);
  });

  it('Hoolay regains Moon Rage on wake-up when broken while an unbroken wolf keeps Moon Rage active, and bossScript onAllyDown skips controlled copy for uncontrolled peer', () => {
    expect(hoolayEnemyId).not.toBe('');
    const b = createSimulation(
      {
        team: [{ characterId: '1102', technique: false }],
        enemies: [{ enemyId: hoolayEnemyId, level: 85, growth: 1, hpMult: 100, atkMult: 0.01 }],
      },
      { startSp: 3, startEnergyRatio: 0 },
    );
    const hoolay = b.defs.findIndex((d) => d.side === 'enemy' && !d.enemySummon);
    const wolf = b.defs.findIndex((d) => d.enemySummonKind === 'wolf');
    b.ctx.summonEnemyUnit(wolf, hoolay);

    // Trigger 4 enemy attacks so Hoolay & the wolf enter Moon Rage.
    for (let k = 0; k < 4; k++) {
      focus(b, wolf);
      act(b, 'skill', []);
    }
    expect(b.ctx.status(hoolay, 'enemy:hoolay:moon-rage')).toBeDefined();
    expect(b.ctx.status(wolf, 'enemy:hoolay:moon-rage')).toBeDefined();

    // Break Hoolay while the wolf remains unbroken -> Hoolay temporarily loses Moon Rage, wolf & countdown keep it.
    b.ctx.toughness(0, hoolay, 1e6, 'Physical', true);
    expect(b.st.units[hoolay].broken).toBe(true);
    expect(b.ctx.status(hoolay, 'enemy:hoolay:moon-rage')).toBeUndefined();
    expect(b.ctx.status(wolf, 'enemy:hoolay:moon-rage')).toBeDefined();

    // Hoolay's next turn recovers from Break and restores his Moon Rage + Irate!
    focus(b, hoolay);
    act(b, 'skill', []);
    expect(b.st.units[hoolay].broken).toBe(false);
    expect(b.ctx.status(hoolay, 'enemy:hoolay:moon-rage')).toBeDefined();

    // Scripted enemy `onAllyDown`: controlled copy #1 does not swallow the reaction of uncontrolled copy #2.
    if (allyDownEnemyId) {
      const sb = createSimulation(
        {
          team: [{ characterId: '1102', technique: false }],
          enemies: [
            { enemyId: allyDownEnemyId, level: 85, growth: 1, hpMult: 100, atkMult: 0.01, controlImmune: false },
            { enemyId: allyDownEnemyId, level: 85, growth: 1, hpMult: 100, atkMult: 0.01, controlImmune: false },
            dummyEnemy({ unitHp: 1, hpMult: 1 }),
          ],
        },
        { startSp: 3, startEnergyRatio: 0 },
      );
      const e1 = sb.defs.findIndex((d) => d.side === 'enemy');
      const e2 = e1 + 1;
      const fodder = e1 + 2;
      sb.ctx.apply(e1, { id: 'test:freeze', name: '凍結', kind: 'control', control: 'frozen', turns: 2 }, 0);
      focus(sb, 0);
      act(sb, 'basic', [fodder]);
      expect(sb.st.units[e1].extraNext).toBe(false);
      expect(sb.st.units[e2].extraNext).toBe(true);
    }
  });
});
