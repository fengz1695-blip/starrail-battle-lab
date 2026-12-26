import type { Kit } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { trailblazerElationKit } from './elationCharacters.ts';
import { sundayKit } from './sunday.ts';
import { saberKit } from './saber.ts';
import { archerKit } from './archer.ts';
import { fugueKit } from './fugue.ts';
import { dahliaKit } from './dahlia.ts';
import { boothillKit } from './boothill.ts';
import { feixiaoKit } from './feixiao.ts';
import { rappaKit } from './rappa.ts';
import { theHertaKit } from './theHerta.ts';
import { trailblazerDestructionKit, trailblazerHarmonyKit, trailblazerPreservationKit } from './trailblazer.ts';
import { cipherKit } from './cipher.ts';
import { danhengPermansorKit } from './danhengPermansor.ts';
import { hysilensKit } from './hysilens.ts';
import { cerydraKit } from './cerydra.ts';
import { anaxaKit } from './anaxa.ts';
import { mydeiKit } from './mydei.ts';
import { busituKit } from './busitu.ts';
import { tribbieKit } from './tribbie.ts';
import { gilgameshKit } from './gilgamesh.ts';
import { rinKit } from './rin.ts';
import { qianyeBladeKit } from './qianye.ts';
import { phainonKit } from './phainon.ts';
import { sparxieKit } from './sparxie.ts';
import { himekoNovaKit } from './himekoNova.ts';
import { trailblazerRemembranceKit } from './trailblazerRemembrance.ts';
import { aglaeaKit } from './aglaea.ts';
import { castoriceKit } from './castorice.ts';
import { hyacineKit } from './hyacine.ts';
import { evernightKit } from './evernight.ts';
import { cyreneKit } from './cyrene.ts';
import { robinSummerettoKit } from './robinSummeretto.ts';
import { ahaKit } from './aha.ts';
import { yaoguangKit } from './yaoguang.ts';
import { zhenzhuKit } from './zhenzhu.ts';
import { feiyingKit } from './feiying.ts';
import { yinlangKit } from './yinlang.ts';
import { shajinKit } from './shajin.ts';
import { acheronKit, arlanKit, argentiKit, astaKit, aventurineKit, bailuKit, blackswanKit, bladeKit, bronyaKit, claraKit, danhengILKit, danhengKit, fireflyKit, fuxuanKit, gallagherKit, gepardKit, guinaifenKit, hanyaKit, hertaKit, himekoKit, hookKit, huohuoKit, jadeKit, jiaoqiuKit, jingliuKit, jingyuanKit, kafkaKit, lingshaKit, luochaKit, lukaKit, lynxKit, march7thHuntKit, march7thKit, mishaKit, mozeKit, natashaKit, pelaKit, qingqueKit, ratioKit, robinKit, ruanmeiKit, sampoKit, seeleKit, servalKit, silverwolfKit, sparkleKit, sushangKit, tingyunKit, topazKit, weltKit, xueyiKit, yanqingKit, yukongKit, yunliKit } from './characters.ts';

export type KitBuilder = (char: CharacterData) => Kit;

/** Characters whose full kits (abilities, talent, technique, eidolons, bonus abilities) are modelled. */
export const KIT_BUILDERS: Record<string, KitBuilder> = {
  '1402': aglaeaKit,
  '1407': castoriceKit,
  '1409': hyacineKit,
  '1413': evernightKit,
  '1415': cyreneKit,
  '1512': robinSummerettoKit,
  '1511': ahaKit,
  '1502': yaoguangKit,
  '1503': zhenzhuKit,
  '1505': feiyingKit,
  '1506': yinlangKit,
  '1513': shajinKit,
  '1014': saberKit,
  '1015': archerKit,
  '1225': fugueKit,
  '1321': dahliaKit,
  '1220': feixiaoKit,
  '1315': boothillKit,
  '1317': rappaKit,
  '1401': theHertaKit,
  '1406': cipherKit,
  '1414': danhengPermansorKit,
  '1410': hysilensKit,
  '1412': cerydraKit,
  '1405': anaxaKit,
  '1404': mydeiKit,
  '1504': busituKit,
  '1403': tribbieKit,
  '1509': gilgameshKit,
  '1508': rinKit,
  '1507': qianyeBladeKit,
  '1408': phainonKit,
  '1501': sparxieKit,
  '1510': himekoNovaKit,
  '8007': trailblazerRemembranceKit,
  '8008': trailblazerRemembranceKit,
  '1313': sundayKit,
  '8009': trailblazerElationKit,
  '8010': trailblazerElationKit,
  '8001': trailblazerDestructionKit,
  '8002': trailblazerDestructionKit,
  '8003': trailblazerPreservationKit,
  '8004': trailblazerPreservationKit,
  '8005': trailblazerHarmonyKit,
  '8006': trailblazerHarmonyKit,
  '1102': seeleKit,
  '1101': bronyaKit,
  '1202': tingyunKit,
  '1106': pelaKit,
  '1009': astaKit,
  '1002': danhengKit,
  '1204': jingyuanKit,
  '1001': march7thKit,
  '1105': natashaKit,
  '1003': himekoKit,
  '1013': hertaKit,
  '1103': servalKit,
  '1005': kafkaKit,
  '1306': sparkleKit,
  '1303': ruanmeiKit,
  '1309': robinKit,
  '1107': claraKit,
  '1304': aventurineKit,
  '1206': sushangKit,
  '1212': jingliuKit,
  '1205': bladeKit,
  '1201': qingqueKit,
  '1208': fuxuanKit,
  '1217': huohuoKit,
  '1006': silverwolfKit,
  '1112': topazKit,
  '1203': luochaKit,
  '1211': bailuKit,
  '1308': acheronKit,
  '1213': danhengILKit,
  '1004': weltKit,
  '1307': blackswanKit,
  '1310': fireflyKit,
  '1305': ratioKit,
  '1218': jiaoqiuKit,
  '1222': lingshaKit,
  '1209': yanqingKit,
  '1104': gepardKit,
  '1210': guinaifenKit,
  '1108': sampoKit,
  '1207': yukongKit,
  '1109': hookKit,
  '1110': lynxKit,
  '1111': lukaKit,
  '1215': hanyaKit,
  '1214': xueyiKit,
  '1301': gallagherKit,
  '1312': mishaKit,
  '1008': arlanKit,
  '1223': mozeKit,
  '1224': march7thHuntKit,
  '1302': argentiKit,
  '1221': yunliKit,
  '1314': jadeKit,
};

export const SUPPORTED_CHARACTER_IDS = Object.keys(KIT_BUILDERS);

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
