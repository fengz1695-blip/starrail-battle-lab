import type { Kit } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import type { UnitDef } from '../../engine/src/index.ts';
import { loadCharacterDataForIds } from '../../data/src/index.ts';

export type KitBuilder = (char: CharacterData) => Kit;

type KitLoader = () => Promise<KitBuilder>;

/**
 * Character kits are loaded on demand. Keep this registry as a small manifest so the builder
 * can render the roster without downloading every combat script. Simulation entry points call
 * loadCharacterKits() before using the synchronous buildTeamDefs() API.
 */
const KIT_LOADERS: Record<string, KitLoader> = {
  '1402': async () => (await import('./aglaea.ts')).aglaeaKit,
  '1407': async () => (await import('./castorice.ts')).castoriceKit,
  '1409': async () => (await import('./hyacine.ts')).hyacineKit,
  '1413': async () => (await import('./evernight.ts')).evernightKit,
  '1415': async () => (await import('./cyrene.ts')).cyreneKit,
  '1512': async () => (await import('./robinSummeretto.ts')).robinSummerettoKit,
  '1514': async () => (await import('./zzz.ts')).ellenKit,
  '1515': async () => (await import('./zzz.ts')).astraYaoKit,
  '1511': async () => (await import('./aha.ts')).ahaKit,
  '1502': async () => (await import('./yaoguang.ts')).yaoguangKit,
  '1503': async () => (await import('./zhenzhu.ts')).zhenzhuKit,
  '1505': async () => (await import('./feiying.ts')).feiyingKit,
  '1506': async () => (await import('./yinlang.ts')).yinlangKit,
  '1513': async () => (await import('./shajin.ts')).shajinKit,
  '1014': async () => (await import('./saber.ts')).saberKit,
  '1015': async () => (await import('./archer.ts')).archerKit,
  '1225': async () => (await import('./fugue.ts')).fugueKit,
  '1321': async () => (await import('./dahlia.ts')).dahliaKit,
  '1220': async () => (await import('./feixiao.ts')).feixiaoKit,
  '1315': async () => (await import('./boothill.ts')).boothillKit,
  '1317': async () => (await import('./rappa.ts')).rappaKit,
  '1401': async () => (await import('./theHerta.ts')).theHertaKit,
  '1406': async () => (await import('./cipher.ts')).cipherKit,
  '1414': async () => (await import('./danhengPermansor.ts')).danhengPermansorKit,
  '1410': async () => (await import('./hysilens.ts')).hysilensKit,
  '1412': async () => (await import('./cerydra.ts')).cerydraKit,
  '1405': async () => (await import('./anaxa.ts')).anaxaKit,
  '1404': async () => (await import('./mydei.ts')).mydeiKit,
  '1504': async () => (await import('./busitu.ts')).busituKit,
  '1403': async () => (await import('./tribbie.ts')).tribbieKit,
  '1509': async () => (await import('./gilgamesh.ts')).gilgameshKit,
  '1508': async () => (await import('./rin.ts')).rinKit,
  '1507': async () => (await import('./qianye.ts')).qianyeBladeKit,
  '1408': async () => (await import('./phainon.ts')).phainonKit,
  '1501': async () => (await import('./sparxie.ts')).sparxieKit,
  '1510': async () => (await import('./himekoNova.ts')).himekoNovaKit,
  '8007': async () => (await import('./trailblazerRemembrance.ts')).trailblazerRemembranceKit,
  '8008': async () => (await import('./trailblazerRemembrance.ts')).trailblazerRemembranceKit,
  '1313': async () => (await import('./sunday.ts')).sundayKit,
  '8009': async () => (await import('./elationCharacters.ts')).trailblazerElationKit,
  '8010': async () => (await import('./elationCharacters.ts')).trailblazerElationKit,
  '8001': async () => (await import('./trailblazer.ts')).trailblazerDestructionKit,
  '8002': async () => (await import('./trailblazer.ts')).trailblazerDestructionKit,
  '8003': async () => (await import('./trailblazer.ts')).trailblazerPreservationKit,
  '8004': async () => (await import('./trailblazer.ts')).trailblazerPreservationKit,
  '8005': async () => (await import('./trailblazer.ts')).trailblazerHarmonyKit,
  '8006': async () => (await import('./trailblazer.ts')).trailblazerHarmonyKit,
  '1102': async () => (await import('./characters.ts')).seeleKit,
  '1101': async () => (await import('./characters.ts')).bronyaKit,
  '1202': async () => (await import('./characters.ts')).tingyunKit,
  '1106': async () => (await import('./characters.ts')).pelaKit,
  '1009': async () => (await import('./characters.ts')).astaKit,
  '1002': async () => (await import('./characters.ts')).danhengKit,
  '1204': async () => (await import('./characters.ts')).jingyuanKit,
  '1001': async () => (await import('./characters.ts')).march7thKit,
  '1105': async () => (await import('./characters.ts')).natashaKit,
  '1003': async () => (await import('./characters.ts')).himekoKit,
  '1013': async () => (await import('./characters.ts')).hertaKit,
  '1103': async () => (await import('./characters.ts')).servalKit,
  '1005': async () => (await import('./characters.ts')).kafkaKit,
  '1306': async () => (await import('./characters.ts')).sparkleKit,
  '1303': async () => (await import('./characters.ts')).ruanmeiKit,
  '1309': async () => (await import('./characters.ts')).robinKit,
  '1107': async () => (await import('./characters.ts')).claraKit,
  '1304': async () => (await import('./characters.ts')).aventurineKit,
  '1206': async () => (await import('./characters.ts')).sushangKit,
  '1212': async () => (await import('./characters.ts')).jingliuKit,
  '1205': async () => (await import('./characters.ts')).bladeKit,
  '1201': async () => (await import('./characters.ts')).qingqueKit,
  '1208': async () => (await import('./characters.ts')).fuxuanKit,
  '1217': async () => (await import('./characters.ts')).huohuoKit,
  '1006': async () => (await import('./characters.ts')).silverwolfKit,
  '1112': async () => (await import('./characters.ts')).topazKit,
  '1203': async () => (await import('./characters.ts')).luochaKit,
  '1211': async () => (await import('./characters.ts')).bailuKit,
  '1308': async () => (await import('./characters.ts')).acheronKit,
  '1213': async () => (await import('./characters.ts')).danhengILKit,
  '1004': async () => (await import('./characters.ts')).weltKit,
  '1307': async () => (await import('./characters.ts')).blackswanKit,
  '1310': async () => (await import('./characters.ts')).fireflyKit,
  '1305': async () => (await import('./characters.ts')).ratioKit,
  '1218': async () => (await import('./characters.ts')).jiaoqiuKit,
  '1222': async () => (await import('./characters.ts')).lingshaKit,
  '1209': async () => (await import('./characters.ts')).yanqingKit,
  '1104': async () => (await import('./characters.ts')).gepardKit,
  '1210': async () => (await import('./characters.ts')).guinaifenKit,
  '1108': async () => (await import('./characters.ts')).sampoKit,
  '1207': async () => (await import('./characters.ts')).yukongKit,
  '1109': async () => (await import('./characters.ts')).hookKit,
  '1110': async () => (await import('./characters.ts')).lynxKit,
  '1111': async () => (await import('./characters.ts')).lukaKit,
  '1215': async () => (await import('./characters.ts')).hanyaKit,
  '1214': async () => (await import('./characters.ts')).xueyiKit,
  '1301': async () => (await import('./characters.ts')).gallagherKit,
  '1312': async () => (await import('./characters.ts')).mishaKit,
  '1008': async () => (await import('./characters.ts')).arlanKit,
  '1223': async () => (await import('./characters.ts')).mozeKit,
  '1224': async () => (await import('./characters.ts')).march7thHuntKit,
  '1302': async () => (await import('./characters.ts')).argentiKit,
  '1221': async () => (await import('./characters.ts')).yunliKit,
  '1314': async () => (await import('./characters.ts')).jadeKit,
};

export const KIT_BUILDERS: Record<string, KitBuilder> = {};
export const SUPPORTED_CHARACTER_IDS = Object.keys(KIT_LOADERS);

export type TeamSummonBuilder = (masterIndex: number, level: number, char: CharacterData) => UnitDef;
export const TEAM_SUMMON_BUILDERS: Record<string, TeamSummonBuilder> = {};

/** Character-specific team helpers are imported only when that character is in the build. */
export const TEAM_FEATURE_MODULES: Record<string, Record<string, unknown>> = {};
const TEAM_FEATURE_LOADERS: Record<string, () => Promise<Record<string, unknown>>> = {
  '1402': async () => await import('./aglaea.ts') as unknown as Record<string, unknown>,
  '1407': async () => await import('./castorice.ts') as unknown as Record<string, unknown>,
  '1409': async () => await import('./hyacine.ts') as unknown as Record<string, unknown>,
  '1413': async () => await import('./evernight.ts') as unknown as Record<string, unknown>,
  '1415': async () => await import('./cyrene.ts') as unknown as Record<string, unknown>,
  '1512': async () => await import('./robinSummeretto.ts') as unknown as Record<string, unknown>,
  '1515': async () => await import('./zzz.ts') as unknown as Record<string, unknown>,
  '1502': async () => await import('./yaoguang.ts') as unknown as Record<string, unknown>,
  '1503': async () => await import('./zhenzhu.ts') as unknown as Record<string, unknown>,
  '1506': async () => await import('./yinlang.ts') as unknown as Record<string, unknown>,
  '1513': async () => await import('./shajin.ts') as unknown as Record<string, unknown>,
  '1510': async () => await import('./himekoNova.ts') as unknown as Record<string, unknown>,
  '1414': async () => await import('./danhengPermansor.ts') as unknown as Record<string, unknown>,
  '1507': async () => await import('./qianye.ts') as unknown as Record<string, unknown>,
  '8007': async () => await import('./trailblazerRemembrance.ts') as unknown as Record<string, unknown>,
  '8008': async () => await import('./trailblazerRemembrance.ts') as unknown as Record<string, unknown>,
};
const TEAM_SUMMON_LOADERS: Record<string, () => Promise<TeamSummonBuilder>> = {
  '1204': async () => (await import('./characters.ts')).lightningLordDef,
  '1309': async () => (await import('./characters.ts')).robinCountdownDef,
  '1112': async () => (await import('./characters.ts')).topazNumbyDef,
  '1310': async () => (await import('./characters.ts')).fireflyCountdownDef,
  '1222': async () => (await import('./characters.ts')).lingshaFuyuanDef,
  '1514': async () => (await import('./zzz.ts')).shayabuDef,
};

const kitLoads = new Map<string, Promise<void>>();

export async function loadCharacterKits(characterIds: readonly string[]): Promise<void> {
  await loadCharacterDataForIds(characterIds);
  await Promise.all([...new Set(characterIds.map(String))].map(async (id) => {
    if (!KIT_BUILDERS[id]) {
      const loader = KIT_LOADERS[id];
      if (!loader) return;
      let pending = kitLoads.get(id);
      if (!pending) {
        pending = loader().then((builder) => { KIT_BUILDERS[id] = builder; }).catch((error) => {
          kitLoads.delete(id);
          throw error;
        });
        kitLoads.set(id, pending);
      }
      await pending;
    }
    const summonLoader = TEAM_SUMMON_LOADERS[id];
    if (summonLoader && !TEAM_SUMMON_BUILDERS[id]) {
      TEAM_SUMMON_BUILDERS[id] = await summonLoader();
    }
    const featureLoader = TEAM_FEATURE_LOADERS[id];
    if (featureLoader && !TEAM_FEATURE_MODULES[id]) {
      TEAM_FEATURE_MODULES[id] = await featureLoader();
    }
  }));
}

export async function loadAllCharacterKits(): Promise<void> {
  await loadCharacterKits(SUPPORTED_CHARACTER_IDS);
}

type LevelKind = 'basic' | 'skill' | 'ult' | 'talent';

/**
 * Skill-level bonuses granted by eidolons (E3 and E5 nodes). The kits add these on top of the
 * base levels passed in `skillLevels`; the UI uses the same table to display the effective level.
 */
export const EIDOLON_SKILL_LEVEL_BONUS: Record<string, { e3: Partial<Record<LevelKind, number>>; e5: Partial<Record<LevelKind, number>> }> = {
  '1102': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '1014': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1015': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1313': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1225': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1321': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1220': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1315': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1317': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '1401': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '1406': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1414': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1410': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1412': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1405': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1404': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1504': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1403': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1509': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1508': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1507': { e3: { ult: 2, talent: 2 }, e5: { skill: 2, basic: 1 } },
  '1408': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1501': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1510': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1402': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1407': { e3: { ult: 2, talent: 2 }, e5: { skill: 2, basic: 1 } },
  '1409': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1413': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1415': { e3: { ult: 2, talent: 2 }, e5: { skill: 2, basic: 1 } },
  '1512': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '1514': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '1515': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '1511': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1502': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1503': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1505': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1506': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1513': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '8007': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '8008': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '8001': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '8002': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '8003': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '8004': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '8005': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '8006': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '8009': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '8010': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '1101': { e3: { ult: 2, talent: 2 }, e5: { skill: 2, basic: 1 } },
  '1202': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1106': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1009': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '1002': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1204': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1001': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1105': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1003': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1013': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1103': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1005': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1306': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1303': { e3: { ult: 2, talent: 2 }, e5: { skill: 2, basic: 1 } },
  '1309': { e3: { skill: 2, ult: 2 }, e5: { basic: 1, talent: 2 } },
  '1107': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1304': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1206': { e3: { ult: 2, talent: 2 }, e5: { skill: 2, basic: 1 } },
  '1212': { e3: { ult: 2, talent: 2 }, e5: { skill: 2, basic: 1 } },
  '1205': { e3: { ult: 2, talent: 2 }, e5: { skill: 2, basic: 1 } },
  '1201': { e3: { ult: 2, talent: 2 }, e5: { skill: 2, basic: 1 } },
  '1208': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '1217': { e3: { ult: 2, talent: 2 }, e5: { skill: 2, basic: 1 } },
  '1006': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '1112': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1203': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1211': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '1308': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1213': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1004': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1307': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '1310': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1305': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1218': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1222': { e3: { ult: 2, talent: 2 }, e5: { skill: 2, basic: 1 } },
  '1209': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1104': { e3: { ult: 2, talent: 2 }, e5: { skill: 2, basic: 1 } },
  '1210': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1108': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1207': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1109': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1110': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1111': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '1215': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1214': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1301': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1312': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1008': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1223': { e3: { ult: 2, talent: 2 }, e5: { skill: 2, basic: 1 } },
  '1224': { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } },
  '1302': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
  '1221': { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } },
  '1314': { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } },
};

/** Effective skill level in battle: base + eidolon bonuses (E3/E5), capped (Basic 10, others 15). */
export function effectiveSkillLevel(characterId: string, kind: LevelKind, base: number, eidolon: number): number {
  const bonus = EIDOLON_SKILL_LEVEL_BONUS[characterId];
  let added = 0;
  if (bonus && eidolon >= 3) added += bonus.e3[kind] ?? 0;
  if (bonus && eidolon >= 5) added += bonus.e5[kind] ?? 0;
  return Math.min(kind === 'basic' ? 10 : 15, base + added);
}
