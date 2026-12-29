import { describe, expect, it } from 'vitest';
import { createSimulation, type SimConfig } from './index.ts';

const baseConfig = (enemyId = '2034010'): SimConfig => ({
  team: [{ characterId: '1102', technique: false }],
  enemies: [{ enemyId, level: 85, growth: 1, hpMult: 100, atkMult: 0.05 }],
});

function indexOf(battle: ReturnType<typeof createSimulation>, predicate: (index: number) => boolean): number {
  return battle.defs.findIndex((_def, index) => predicate(index));
}

const BLOODLUST = 'enemy:hoolay:bloodlust';
const MOON_RAGE = 'enemy:hoolay:moon-rage';
const IRATE = 'enemy:hoolay:irate';

describe('Hoolay native summon and Moon Rage mechanics', () => {
  it('activates its separate wolf summon queue at battle start and deploys wolves one at a time', () => {
    const battle = createSimulation(baseConfig());
    const hoolay = indexOf(battle, (i) => battle.defs[i].key.startsWith('enemy:2034010:'));
    const queue = indexOf(battle, (i) => battle.defs[i].enemySummonKind === 'queue');
    const countdown = indexOf(battle, (i) => battle.defs[i].enemySummonKind === 'moon-rage-countdown');
    const wolves = battle.defs.map((def, i) => def.enemySummonKind === 'wolf' ? i : -1).filter((i) => i >= 0);

    expect(hoolay).toBeGreaterThanOrEqual(0);
    expect(queue).toBeGreaterThanOrEqual(0);
    expect(countdown).toBeGreaterThanOrEqual(0);
    expect(battle.st.units[countdown].alive).toBe(false);
    expect(wolves).toHaveLength(2);
    expect(battle.st.units[queue].alive).toBe(true);
    expect(wolves.every((wolf) => !battle.st.units[wolf].alive)).toBe(true);

    battle.defs[queue].kit.abilities.queue!.use(battle.ctx, queue, []);
    expect(wolves.filter((wolf) => battle.st.units[wolf].alive)).toHaveLength(1);
    expect(battle.st.units[queue].av).toBeCloseTo(33, 4);
    battle.defs[queue].kit.abilities.queue!.use(battle.ctx, queue, []);
    expect(wolves.filter((wolf) => battle.st.units[wolf].alive)).toHaveLength(2);
  });

  it('round-robins the two predeclared wolves and reuses a defeated slot on the next queue action', () => {
    const battle = createSimulation(baseConfig());
    const queue = indexOf(battle, (i) => battle.defs[i].enemySummonKind === 'queue');
    const wolves = battle.defs.map((def, i) => def.enemySummonKind === 'wolf' ? i : -1).filter((i) => i >= 0);

    expect(wolves).toHaveLength(2);
    battle.defs[queue].kit.abilities.queue!.use(battle.ctx, queue, []);
    expect(battle.st.units[wolves[0]!].alive).toBe(true);
    expect(battle.st.units[wolves[1]!].alive).toBe(false);

    battle.defs[queue].kit.abilities.queue!.use(battle.ctx, queue, []);
    expect(wolves.every((wolf) => battle.st.units[wolf].alive)).toBe(true);

    // The next queue tick finds the first vacant slot after the round-robin cursor wraps.
    expect(battle.ctx.dismissEnemySummonUnit(wolves[0]!)).toBe(true);
    battle.defs[queue].kit.abilities.queue!.use(battle.ctx, queue, []);
    expect(battle.st.units[wolves[0]!].alive).toBe(true);
    expect(battle.st.units[wolves[1]!].alive).toBe(true);
  });

  it('applies Bloodlust from enemy attacks, enters Moon Rage at the raw threshold and transfers it to later summons', () => {
    const battle = createSimulation(baseConfig());
    const hoolay = indexOf(battle, (i) => battle.defs[i].key.startsWith('enemy:2034010:'));
    const queue = indexOf(battle, (i) => battle.defs[i].enemySummonKind === 'queue');
    const ally = 0;
    const wolves = battle.defs.map((def, i) => def.enemySummonKind === 'wolf' ? i : -1).filter((i) => i >= 0);
    const wolfBaseSpeed = battle.ctx.stats(wolves[0]!).SPD ?? 0;

    for (let n = 0; n < 4; n++) battle.ctx.emit({ type: 'afterAttack', unit: hoolay, kind: 'skill', targets: [ally] });
    expect(battle.ctx.status(hoolay, MOON_RAGE)).toBeDefined();
    expect(battle.ctx.stacks(hoolay, BLOODLUST)).toBe(0);

    battle.defs[queue].kit.abilities.queue!.use(battle.ctx, queue, []);
    const summoned = wolves.find((wolf) => battle.st.units[wolf].alive);
    expect(summoned).toBeDefined();
    expect(battle.ctx.status(summoned!, MOON_RAGE)).toBeDefined();
    expect(battle.ctx.stats(summoned!).SPD).toBeCloseTo(wolfBaseSpeed * 1.3, 6);
  });


  it('shares Bloodlust between deployed eligible wolves and uses a dedicated action-order countdown', () => {
    const battle = createSimulation(baseConfig());
    const hoolay = indexOf(battle, (i) => battle.defs[i].key.startsWith('enemy:2034010:'));
    const countdown = indexOf(battle, (i) => battle.defs[i].enemySummonKind === 'moon-rage-countdown');
    const wolf = indexOf(battle, (i) => battle.defs[i].enemySummonKind === 'wolf');

    battle.ctx.emit({ type: 'afterAttack', unit: hoolay, kind: 'skill', targets: [0] });
    battle.ctx.emit({ type: 'afterAttack', unit: hoolay, kind: 'skill', targets: [0] });
    battle.ctx.emit({ type: 'afterAttack', unit: hoolay, kind: 'skill', targets: [0] });
    expect(battle.ctx.stacks(hoolay, BLOODLUST)).toBe(3);
    battle.ctx.summonEnemyUnit(wolf, hoolay);
    expect(battle.ctx.stacks(wolf, BLOODLUST)).toBe(3);

    battle.ctx.emit({ type: 'afterAttack', unit: hoolay, kind: 'skill', targets: [0] });
    expect(battle.ctx.status(hoolay, MOON_RAGE)).toBeDefined();
    expect(battle.ctx.status(wolf, MOON_RAGE)).toBeDefined();
    expect(battle.st.units[countdown].alive).toBe(true);
    expect(battle.st.units[countdown].av).toBeGreaterThan(0);

    battle.ctx.emit({ type: 'turnStart', unit: countdown, extra: false });
    expect(battle.ctx.status(hoolay, MOON_RAGE)).toBeUndefined();
    expect(battle.ctx.status(wolf, MOON_RAGE)).toBeUndefined();
  });

  it('clears transient combat state when a defeated Hoolay wolf is summoned again', () => {
    const battle = createSimulation(baseConfig());
    const hoolay = indexOf(battle, (i) => battle.defs[i].key.startsWith('enemy:2034010:'));
    const wolf = indexOf(battle, (i) => battle.defs[i].enemySummonKind === 'wolf');

    expect(wolf).toBeGreaterThanOrEqual(0);
    expect(battle.ctx.summonEnemyUnit(wolf, hoolay)).toBe(true);
    battle.ctx.apply(wolf, { id: 'test:stale-wolf-debuff', name: '舊狀態', kind: 'debuff', turns: 3 }, hoolay);
    battle.st.units[wolf].broken = true;
    battle.st.units[wolf].extraNext = true;
    battle.st.units[wolf].scheduledExtraAv = 123;
    battle.st.units[wolf].av = 456;
    battle.st.units[wolf].mods[0] = { phaseTurns: 99, forceFinisher: true, skipNextIrateEvent: true };

    expect(battle.ctx.dismissEnemySummonUnit(wolf)).toBe(true);
    expect(battle.ctx.status(wolf, 'test:stale-wolf-debuff')).toBeDefined();
    expect(battle.ctx.summonEnemyUnit(wolf, hoolay)).toBe(true);

    // Enemy summon reuse must not carry old statuses, break state, module state or queued extra-turn timing.
    expect(battle.ctx.status(wolf, 'test:stale-wolf-debuff')).toBeUndefined();
    expect(battle.st.units[wolf].broken).toBe(false);
    expect(battle.st.units[wolf].extraNext).toBe(false);
    expect(battle.st.units[wolf].scheduledExtraAv).toBeUndefined();
    expect(battle.st.units[wolf].mods[0]).toBeNull();
    expect(battle.st.units[wolf].hp).toBeCloseTo(battle.st.units[wolf].maxHp, 6);
    expect(battle.st.units[wolf].av).toBeGreaterThan(0);
  });

  it('uses each summoned wolf passive speed for Moon Rage instead of Hoolay speed', () => {
    const battle = createSimulation(baseConfig());
    const hoolay = indexOf(battle, (i) => battle.defs[i].key.startsWith('enemy:2034010:'));
    const queue = indexOf(battle, (i) => battle.defs[i].enemySummonKind === 'queue');
    const wolf = indexOf(battle, (i) => battle.defs[i].enemySummonKind === 'wolf');
    const hoolayBaseSpeed = battle.ctx.stats(hoolay).SPD ?? 0;

    battle.defs[queue].kit.abilities.queue!.use(battle.ctx, queue, []);
    const wolfBaseSpeed = battle.ctx.stats(wolf).SPD ?? 0;
    expect(wolfBaseSpeed).toBeGreaterThan(0);

    for (let n = 0; n < 4; n++) battle.ctx.emit({ type: 'afterAttack', unit: hoolay, kind: 'skill', targets: [0] });

    // Standard Hoolay P01 uses +40% SPD; the wolf's own Skill02 uses +30% SPD.
    expect(battle.ctx.status(hoolay, MOON_RAGE)).toBeDefined();
    expect(battle.ctx.status(wolf, MOON_RAGE)).toBeDefined();
    expect(battle.ctx.stats(hoolay).SPD).toBeCloseTo(hoolayBaseSpeed * 1.4, 6);
    expect(battle.ctx.stats(wolf).SPD).toBeCloseTo(wolfBaseSpeed * 1.3, 6);

    // A wolf that returns to action after its Moon Rage status is cleared must use its own value again.
    battle.ctx.removeStatus(wolf, MOON_RAGE);
    battle.ctx.emit({ type: 'turnStart', unit: wolf, extra: false });
    expect(battle.ctx.status(wolf, MOON_RAGE)).toBeDefined();
    expect(battle.ctx.stats(wolf).SPD).toBeCloseTo(wolfBaseSpeed * 1.3, 6);
  });

  it('builds Irate from enemy attacks and inserts the special finisher at its threshold', () => {
    const battle = createSimulation(baseConfig());
    const hoolay = indexOf(battle, (i) => battle.defs[i].key.startsWith('enemy:2034010:'));
    const ally = 0;

    // Put Hoolay into Moon Rage with the configured initial Irate stacks.
    for (let n = 0; n < 4; n++) battle.ctx.emit({ type: 'afterAttack', unit: hoolay, kind: 'skill', targets: [ally] });
    expect(battle.ctx.status(hoolay, MOON_RAGE)).toBeDefined();
    expect(battle.ctx.stacks(hoolay, IRATE)).toBe(3);

    battle.ctx.emit({ type: 'afterAttack', unit: hoolay, kind: 'skill', targets: [ally] });
    battle.ctx.emit({ type: 'afterAttack', unit: hoolay, kind: 'skill', targets: [ally] });
    expect(battle.ctx.stacks(hoolay, IRATE)).toBe(7);
    expect((battle.st.units[hoolay].mods[0] as { forceFinisher?: boolean }).forceFinisher).toBe(false);
    battle.ctx.emit({ type: 'afterAttack', unit: hoolay, kind: 'skill', targets: [ally] });
    expect(battle.ctx.stacks(hoolay, IRATE)).toBe(0);
    expect((battle.st.units[hoolay].mods[0] as { forceFinisher?: boolean }).forceFinisher).toBe(true);

    battle.defs[hoolay].kit.abilities.skill!.use(battle.ctx, hoolay, []);
    expect(battle.st.log.some((entry) => entry.text.includes('贪狼逐驰，血色临照'))).toBe(true);
    // The finisher resets Irate to the raw P02 reset value (4) and its own attack does not add more.
    expect(battle.ctx.stacks(hoolay, IRATE)).toBe(4);
  });


  it('applies the Skill04 action delay from its explicit delay parameter candidate', () => {
    const battle = createSimulation(baseConfig());
    const hoolay = indexOf(battle, (i) => battle.defs[i].key.startsWith('enemy:2034010:'));
    const ally = 0;
    battle.st.units[hoolay].phase = 1;
    battle.st.units[hoolay].mods[0] = { phaseTurns: 0, forceFinisher: false, skipNextIrateEvent: false };
    const before = battle.st.units[ally].av;
    battle.defs[hoolay].kit.abilities.skill!.use(battle.ctx, hoolay, []);
    expect(battle.st.units[ally].av).toBeGreaterThan(before);
    expect(battle.st.log.some((entry) => entry.text.includes('ParamList[1]=0.3'))).toBe(true);
  });

  it('delays every living unit except Hoolay when Skill04 is used', () => {
    const battle = createSimulation({
      team: [{ characterId: '1102', technique: false }],
      enemies: [
        { enemyId: '2034010', level: 85, growth: 1, hpMult: 100, atkMult: 0.05 },
        { enemyId: '1005010', level: 85, growth: 1, hpMult: 100, atkMult: 0.05 },
      ],
    });
    const hoolay = indexOf(battle, (i) => battle.defs[i].key.startsWith('enemy:2034010:'));
    const queue = indexOf(battle, (i) => battle.defs[i].enemySummonKind === 'queue');
    const wolf = indexOf(battle, (i) => battle.defs[i].enemySummonKind === 'wolf');
    const otherBoss = indexOf(battle, (i) => battle.defs[i].key.startsWith('enemy:1005010:'));

    expect(hoolay).toBeGreaterThanOrEqual(0);
    expect(queue).toBeGreaterThanOrEqual(0);
    expect(wolf).toBeGreaterThanOrEqual(0);
    expect(otherBoss).toBeGreaterThanOrEqual(0);
    battle.defs[queue].kit.abilities.queue!.use(battle.ctx, queue, []);
    expect(battle.st.units[wolf].alive).toBe(true);

    // Skill04 is phase-two only. Its raw description says every target except Hoolay is delayed.
    battle.st.units[hoolay].phase = 1;
    const before = battle.st.units.map((unit) => unit.av);
    battle.defs[hoolay].kit.abilities.skill!.use(battle.ctx, hoolay, []);

    expect(battle.st.units[hoolay].av).toBeCloseTo(before[hoolay], 9);
    for (let unit = 0; unit < battle.defs.length; unit++) {
      if (unit === hoolay || !battle.st.units[unit].alive) continue;
      expect(battle.st.units[unit].av, battle.defs[unit].key).toBeGreaterThan(before[unit]);
    }
    expect(battle.st.units[wolf].av).toBeGreaterThan(before[wolf]);
    expect(battle.st.units[queue].av).toBeGreaterThan(before[queue]);
    expect(battle.st.units[otherBoss].av).toBeGreaterThan(before[otherBoss]);
  });

  it('reduces Irate once per ally attack and resets it to the raw reset value at zero', () => {
    const battle = createSimulation(baseConfig());
    const hoolay = indexOf(battle, (i) => battle.defs[i].key.startsWith('enemy:2034010:'));
    const ally = 0;

    // Four Hoolay attacks trigger Moon Rage with the initial 3 Irate; the triggering attack adds nothing.
    for (let n = 0; n < 4; n++) battle.ctx.emit({ type: 'afterAttack', unit: hoolay, kind: 'skill', targets: [ally] });
    expect(battle.ctx.stacks(hoolay, IRATE)).toBe(3);

    battle.ctx.emit({ type: 'afterAttack', unit: ally, kind: 'skill', targets: [hoolay] });
    expect(battle.ctx.stacks(hoolay, IRATE)).toBe(2);
    battle.ctx.emit({ type: 'afterAttack', unit: ally, kind: 'ult', targets: [hoolay] });
    expect(battle.ctx.stacks(hoolay, IRATE)).toBe(1);
    battle.ctx.emit({ type: 'afterAttack', unit: ally, kind: 'fua', targets: [hoolay] });
    expect(battle.ctx.stacks(hoolay, IRATE)).toBe(4);
    battle.ctx.emit({ type: 'afterAttack', unit: ally, kind: 'skill', targets: [hoolay] });
    expect(battle.ctx.stacks(hoolay, IRATE)).toBe(3);
  });

  it('adds one Irate stack for a deployed Hoolay wolf attack, without treating unrelated enemies as pack members', () => {
    const battle = createSimulation({
      ...baseConfig(),
      enemies: [
        { enemyId: '2034010', level: 85, growth: 1, hpMult: 100, atkMult: 0.05 },
        { enemyId: '1005010', level: 85, growth: 1, hpMult: 100, atkMult: 0.05 },
      ],
    });
    const hoolay = indexOf(battle, (i) => battle.defs[i].key.startsWith('enemy:2034010:'));
    const wolf = indexOf(battle, (i) => battle.defs[i].enemySummonKind === 'wolf');
    const unrelated = indexOf(battle, (i) => battle.defs[i].key.startsWith('enemy:1005010:'));
    const queue = indexOf(battle, (i) => battle.defs[i].enemySummonKind === 'queue');

    battle.defs[queue].kit.abilities.queue!.use(battle.ctx, queue, []);
    for (let n = 0; n < 4; n++) battle.ctx.emit({ type: 'afterAttack', unit: hoolay, kind: 'skill', targets: [0] });
    expect(battle.ctx.stacks(hoolay, IRATE)).toBe(3);

    battle.ctx.emit({ type: 'afterAttack', unit: wolf, kind: 'skill', targets: [0] });
    expect(battle.ctx.stacks(hoolay, IRATE)).toBe(4);
    battle.ctx.emit({ type: 'afterAttack', unit: unrelated, kind: 'skill', targets: [0] });
    expect(battle.ctx.stacks(hoolay, IRATE)).toBe(4);
  });

  it('allows Effect RES to resist Fear after Fear Lingering expires', () => {
    const battle = createSimulation(baseConfig());
    const hoolay = indexOf(battle, (i) => battle.defs[i].key.startsWith('enemy:2034010:'));
    const ally = 0;
    battle.ctx.apply(ally, { id: 'test:effect-res', name: '效果抵抗測試', kind: 'buff', stats: { RES: 1 } }, ally);
    const lingering = battle.ctx.apply(ally, { id: 'enemy:hoolay:fear-lingering', name: '恐懼萦繞', kind: 'debuff', turns: 2 }, hoolay);
    lingering.remaining = 1;

    battle.ctx.emit({ type: 'turnStart', unit: ally, extra: false });
    expect(battle.ctx.status(ally, 'enemy:hoolay:fear-lingering')).toBeUndefined();
    expect(battle.ctx.status(ally, 'enemy:hoolay:fear')).toBeUndefined();
    expect(battle.st.log.some((entry) => entry.text.includes('控制被效果抵抗'))).toBe(true);
  });

  it('allows an ally to remove Fear Lingering by attacking Hoolay outside Moon Rage', () => {
    const battle = createSimulation(baseConfig());
    const hoolay = indexOf(battle, (i) => battle.defs[i].key.startsWith('enemy:2034010:'));
    const ally = 0;
    battle.ctx.apply(ally, { id: 'enemy:hoolay:fear-lingering', name: '恐惧萦绕', kind: 'debuff', turns: 2 }, hoolay);
    expect(battle.ctx.status(ally, 'enemy:hoolay:fear-lingering')).toBeDefined();
    battle.ctx.emit({ type: 'afterAttack', unit: ally, kind: 'skill', targets: [hoolay] });
    expect(battle.ctx.status(ally, 'enemy:hoolay:fear-lingering')).toBeUndefined();
  });

  it('converts expired Fear Lingering into a resisted control debuff at the second turn start', () => {
    const battle = createSimulation(baseConfig());
    const hoolay = indexOf(battle, (i) => battle.defs[i].key.startsWith('enemy:2034010:'));
    const ally = 0;
    const lingering = battle.ctx.apply(ally, { id: 'enemy:hoolay:fear-lingering', name: '恐惧萦绕', kind: 'debuff', turns: 2 }, hoolay);
    lingering.remaining = 1;
    battle.ctx.emit({ type: 'turnStart', unit: ally, extra: false });
    expect(battle.ctx.status(ally, 'enemy:hoolay:fear-lingering')).toBeUndefined();
    expect(battle.ctx.status(ally, 'enemy:hoolay:fear')).toBeDefined();
  });

  it('does not count attacks from unrelated enemies toward Hoolay Bloodlust', () => {
    const battle = createSimulation({
      ...baseConfig(),
      enemies: [
        { enemyId: '2034010', level: 85, growth: 1, hpMult: 100, atkMult: 0.05 },
        { enemyId: '1005010', level: 85, growth: 1, hpMult: 100, atkMult: 0.05 },
      ],
    });
    const hoolay = indexOf(battle, (i) => battle.defs[i].key.startsWith('enemy:2034010:'));
    const unrelated = indexOf(battle, (i) => battle.defs[i].key.startsWith('enemy:1005010:'));
    for (let n = 0; n < 5; n++) battle.ctx.emit({ type: 'afterAttack', unit: unrelated, kind: 'skill', targets: [0] });
    expect(battle.ctx.stacks(hoolay, BLOODLUST)).toBe(0);
    expect(battle.ctx.status(hoolay, MOON_RAGE)).toBeUndefined();
  });

  it('uses the summon IDs from each Hoolay variant instead of a hard-coded wolf pair', () => {
    const battle = createSimulation(baseConfig('2034017'));
    const wolfKeys = battle.defs.filter((def) => def.enemySummonKind === 'wolf').map((def) => def.key);
    expect(wolfKeys.some((key) => key.includes('203201005'))).toBe(true);
    expect(wolfKeys.some((key) => key.includes('203202006'))).toBe(true);
  });

  it('does not attach classic Moon Rage queues to the separate 噬月 Lycan King encounter', () => {
    const battle = createSimulation(baseConfig('2034014'));
    expect(battle.defs.some((def) => def.enemySummonKind === 'queue' || def.enemySummonKind === 'moon-rage-countdown')).toBe(false);
  });

  it('applies the phase-three immediate Moon Rage state for the complete Hoolay variant', () => {
    const battle = createSimulation(baseConfig('2034012'));
    const hoolay = indexOf(battle, (i) => battle.defs[i].key.startsWith('enemy:2034012:'));
    const queue = indexOf(battle, (i) => battle.defs[i].enemySummonKind === 'queue');
    const countdown = indexOf(battle, (i) => battle.defs[i].enemySummonKind === 'moon-rage-countdown');

    battle.ctx.emit({ type: 'phaseChange', unit: hoolay, phase: 2 });
    expect(battle.ctx.status(hoolay, MOON_RAGE)).toBeDefined();
    expect(battle.st.units[queue].av).toBeGreaterThan(0);
    expect(battle.st.units[countdown].alive).toBe(true);
  });

  it('applies the Xuanzhao wolf Moon Rage bleed only while Moon Rage is active', () => {
    const battle = createSimulation(baseConfig());
    const wolf = indexOf(battle, (i) => battle.defs[i].enemySummonKind === 'wolf' && /玄爪狼卒/.test(battle.defs[i].name));
    const ally = 0;

    expect(wolf).toBeGreaterThanOrEqual(0);
    battle.ctx.summonEnemyUnit(wolf, indexOf(battle, (i) => battle.defs[i].key.startsWith('enemy:2034010:')));
    battle.defs[wolf].kit.abilities.skill!.use(battle.ctx, wolf, []);
    expect(battle.ctx.status(ally, 'enemy:hoolay:wolf-bleed')).toBeUndefined();

    battle.ctx.apply(wolf, { id: MOON_RAGE, name: '月狂', kind: 'buff', stats: { SPD_P: 0.3 } }, wolf);
    battle.defs[wolf].kit.abilities.skill!.use(battle.ctx, wolf, []);
    expect(battle.ctx.status(ally, 'enemy:hoolay:wolf-bleed')).toBeDefined();
  });

  it('applies the Eclipsing Moon wolf self-heal only during Moon Rage', () => {
    const battle = createSimulation(baseConfig('2034017'));
    const wolf = indexOf(battle, (i) => battle.defs[i].enemySummonKind === 'wolf' && /蚀月狼卒/.test(battle.defs[i].name));
    const hoolay = indexOf(battle, (i) => battle.defs[i].key.startsWith('enemy:2034017:'));
    expect(wolf).toBeGreaterThanOrEqual(0);

    battle.ctx.summonEnemyUnit(wolf, hoolay);
    const maxHp = battle.st.units[wolf].maxHp;
    battle.st.units[wolf].hp = maxHp * 0.5;
    battle.defs[wolf].kit.abilities.skill!.use(battle.ctx, wolf, []);
    const hpWithoutMoonRage = battle.st.units[wolf].hp;

    battle.st.units[wolf].hp = maxHp * 0.5;
    battle.ctx.apply(wolf, { id: MOON_RAGE, name: '月狂', kind: 'buff', stats: { SPD_P: 0.3 } }, hoolay);
    battle.defs[wolf].kit.abilities.skill!.use(battle.ctx, wolf, []);
    expect(battle.st.units[wolf].hp).toBeGreaterThan(hpWithoutMoonRage);
    expect(battle.st.units[wolf].hp).toBeCloseTo(maxHp * 0.8, 4);
  });

});
