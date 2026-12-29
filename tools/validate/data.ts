/**
 * Data validation report.
 *
 * Cross-checks the generated database against the raw sources it came from, and re-verifies
 * every crawled file against the hashes recorded in the provenance manifests.
 * Writes docs/data-report.json. Exits non-zero only on integrity failures (hash mismatch).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, rawDir } from '../lib/paths.ts';

const readJson = (file: string): any => JSON.parse(readFileSync(file, 'utf8'));
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

const report: any = { generatedAt: new Date().toISOString(), integrity: {}, coverage: {}, crossChecks: {}, gaps: [] };

// 1. integrity: re-hash every file listed in each provenance manifest
const manifests: [string, string][] = [
  ['mar7th', 'manifest.json'],
  ['miyoushe', 'manifest.json'],
  ['biligame', 'manifest.json'],
  ['nanoka', 'manifest.json'],
  ['hsrtrend', 'hsr-trend-manifest.json'],
  ['dimbreath', 'manifest.json'],
];
for (const [source, manifestName] of manifests) {
  const manifestPath = rawDir(source, manifestName);
  if (!existsSync(manifestPath)) {
    report.gaps.push(`manifest missing: ${source}/${manifestName}`);
    report.integrity[source] = { ok: 0, bad: 0, missing: 0 };
    continue;
  }
  const manifest = readJson(manifestPath);
  const base = rawDir(source);
  let ok = 0;
  let bad = 0;
  let missing = 0;
  for (const entry of manifest.files) {
    const file = path.join(base, entry.file);
    if (!existsSync(file)) {
      missing++;
      continue;
    }
    const bytes = readFileSync(file);
    if (sha(bytes) === entry.sha256) ok++;
    else bad++;
  }
  report.integrity[source] = { ok, bad, missing, files: manifest.files.length };
  if (bad > 0) process.exitCode = 1;
}

// 2. coverage
const gen = path.join(ROOT, 'packages', 'data', 'src', 'generated');
const characters = readJson(path.join(gen, 'characters.json')).characters as Record<string, any>;
// eidolon / detail data lives in the characterDetailShards; merge them the way the runtime loader
// does (loadCharacterDataForIds): descriptions and eidolons come from the shard, while the index
// keeps its skill parameters — the shard copies of `skills` carry only the description texts.
const characterMeta = readJson(path.join(gen, 'characterDetails.meta.json')) as { shardCount?: number };
for (let i = 0; i < (characterMeta.shardCount ?? 0); i++) {
  const shardFile = path.join(gen, 'characterDetailShards', `${String(i).padStart(2, '0')}.json`);
  if (!existsSync(shardFile)) continue;
  for (const [id, details] of Object.entries<any>(readJson(shardFile).characters ?? {})) {
    const character = characters[id];
    if (!character) continue;
    for (const [kind, text] of Object.entries<any>(details.skills ?? {})) {
      const skill = character.skills?.[kind];
      if (skill) { skill.desc = text.desc; skill.descZhTw = text.descZhTw; }
    }
    character.bonusAbilities = details.bonusAbilities;
    character.eidolons = details.eidolons;
    character.extraEidolon = details.extraEidolon;
    character.enhanced = details.enhanced;
  }
}
const lightCones = readJson(path.join(gen, 'lightCones.json')).lightCones as Record<string, any>;
const relicSets = readJson(path.join(gen, 'relicSets.json')).relicSets as Record<string, any>;
const enemies = readJson(path.join(gen, 'enemies.json')).enemies as Record<string, any>;
// mods / weaknesses / base stats live in the enemyDataShards; merge them like the runtime loader does.
const enemyMeta = readJson(path.join(gen, 'enemyData.meta.json')) as { shardCount?: number };
for (let i = 0; i < (enemyMeta.shardCount ?? 0); i++) {
  const shardFile = path.join(gen, 'enemyDataShards', `${String(i).padStart(2, '0')}.json`);
  if (!existsSync(shardFile)) continue;
  for (const [id, details] of Object.entries<any>(readJson(shardFile).enemies ?? {})) {
    Object.assign(enemies[id] ?? (enemies[id] = { id }), details);
  }
}
const enemyWiki = readJson(path.join(gen, 'enemyWiki.json')).enemyWiki as Record<string, any>;
const chars = Object.values(characters);
report.coverage = {
  characters: chars.length,
  charactersWithSkillEnergy: chars.filter((c) => Object.values(c.skills).some((s: any) => typeof s.energy === 'number')).length,
  charactersWithEidolons6: chars.filter((c) => Array.isArray(c.eidolons) && c.eidolons.filter((e: any) => e.rank >= 1 && e.rank <= 6).length === 6).length,
  charactersWithExtraEidolon: chars.filter((c) => c.extraEidolon).map((c) => `${c.name}(${c.id})：奇緣星魂「${c.extraEidolon.name}」`),
  lightCones: Object.keys(lightCones).length,
  lightConesWithPassive: Object.values(lightCones).filter((l) => l.skill).length,
  relicSets: Object.keys(relicSets).length,
  enemies: Object.keys(enemies).length,
  enemyWikiTitles: Object.keys(enemyWiki).length,
  enemiesWithWikiEntry: Object.values(enemies).filter((e) => enemyWiki[e.name]).length,
};

// 3. cross-check: skill multipliers Lv1 — official miyoushe table vs StarRailRes params
const srSkills = readJson(path.join(rawDir('mar7th', 'index_min', 'cht', 'character_skills.json')));
const srCharsAll = readJson(path.join(rawDir('mar7th', 'index_min', 'cht', 'characters.json')));
const miyoDir = rawDir('miyoushe', 'characters');
const KIND_BY_TAG: Record<string, string> = { 普攻: 'basic', 战技: 'skill', 终结技: 'ult' };
const KIND_BY_TYPE: Record<string, string> = { Normal: 'basic', BPSkill: 'skill', Ultra: 'ult' };
let compared = 0;
let matched = 0;
const mismatches: string[] = [];
const seenRole = new Set<string>();
for (const file of readdirSync(miyoDir).filter((f) => f.endsWith('.json'))) {
  let entry: any;
  try {
    entry = readJson(path.join(miyoDir, file));
  } catch {
    continue;
  }
  if (seenRole.has(String(entry?.data?.content?.id))) continue;
  const roleKey = String(entry?.data?.content?.title ?? file);
  void roleKey;
  const rpg = entry?.data?.content?.rpg_new_tmp_content;
  if (!rpg || !Array.isArray(rpg.modules)) continue;
  let roleId: string | null = null;
  const byKind: Record<string, { percent: number; name: string }> = {};
  for (const mod of rpg.modules) {
    for (const comp of mod.components ?? []) {
      if (comp.componentId !== 'trace_graph') continue;
      const data = JSON.parse(comp.data);
      if (data.roleId != null) roleId = String(data.roleId);
      for (const p of data.points ?? []) {
        const kind = KIND_BY_TAG[p.tag];
        if (!kind || byKind[kind]) continue;
        const row = p.tableData?.rows?.[0];
        if (!row || row.length < 2) continue;
        const m = String(row[1]).match(/(\d+(?:\.\d+)?)\s*%/);
        if (m) byKind[kind] = { percent: Number(m[1]), name: p.name };
      }
    }
  }
  if (!roleId || seenRole.has(roleId)) continue;
  seenRole.add(roleId);
  const srChar = srCharsAll[roleId];
  if (!srChar) continue;
  const doneKind = new Set<string>();
  for (const sid of srChar.skills ?? []) {
    const s = srSkills[sid];
    const kind = KIND_BY_TYPE[s?.type];
    if (!kind || doneKind.has(kind) || !byKind[kind] || !s?.params?.[0]?.[0]) continue;
    doneKind.add(kind);
    compared++;
    const expected = s.params[0][0] * 100;
    const got = byKind[kind].percent;
    if (Math.abs(expected - got) <= Math.max(0.6, expected * 0.01)) matched++;
    else if (mismatches.length < 15) mismatches.push(`${roleId} ${kind}: 米遊社 ${got}% vs StarRailRes ${expected.toFixed(1)}%`);
  }
}
report.crossChecks.skillMultiplierLevel1 = { compared, matched, rate: compared ? matched / compared : 0, mismatches };

// 4. cross-check: enemy toughness display = StanceBase × StanceModify ÷ 3 vs Bilibili wiki 韌性
const toughnessByName = new Map<string, Set<number>>();
for (const e of Object.values(enemies)) {
  const display = Math.round(((e.stanceBase * e.mods.stance) / 3) * 100) / 100;
  if (!toughnessByName.has(e.name)) toughnessByName.set(e.name, new Set());
  toughnessByName.get(e.name)!.add(display);
}
let tCompared = 0;
let tMatched = 0;
const tMismatch: string[] = [];
for (const [name, wiki] of Object.entries<any>(enemyWiki)) {
  if (typeof wiki.toughness !== 'number') continue;
  const set = toughnessByName.get(name);
  if (!set) continue;
  tCompared++;
  if (set.has(wiki.toughness)) tMatched++;
  else if (tMismatch.length < 15) tMismatch.push(`${name}: wiki=${wiki.toughness}, config=${[...set].join('/')}`);
}
report.crossChecks.enemyToughness = { compared: tCompared, matched: tMatched, rate: tCompared ? tMatched / tCompared : 0, mismatches: tMismatch };

// 5. cross-check: enemy weaknesses — config (nanoka) vs wiki (biligame)
let wCompared = 0;
let wMatched = 0;
const wMismatch: string[] = [];
for (const e of Object.values(enemies) as any[]) {
  const wiki = enemyWiki[e.name];
  if (!wiki || !Array.isArray(wiki.weaknesses) || !wiki.weaknesses.length) continue;
  wCompared++;
  const a = [...e.weaknesses].sort().join(',');
  const b = [...wiki.weaknesses].sort().join(',');
  if (a === b) wMatched++;
  else if (wMismatch.length < 15) wMismatch.push(`${e.name}(${e.id}): config=${a} wiki=${b}`);
}
report.crossChecks.enemyWeaknesses = { compared: wCompared, matched: wMatched, rate: wCompared ? wMatched / wCompared : 0, mismatches: wMismatch };

// 6. cross-check: character skill params per level — Dimbreath AvatarSkillConfig vs generated characters
// Dimbreath carries the full-precision ParamList; StarRailRes rounds to 4 decimals, hence 1e-4 absolute tolerance.
let dimCompared = 0;
let dimMatched = 0;
const dimMismatch: string[] = [];
const dimManifestFile = rawDir('dimbreath', 'manifest.json');
const dimRevision = existsSync(dimManifestFile) ? (readJson(dimManifestFile) as { revision?: string }).revision : '';
const dimSkillFile = dimRevision ? rawDir('dimbreath', dimRevision, 'ExcelOutput', 'AvatarSkillConfig.json') : '';
if (dimSkillFile && existsSync(dimSkillFile)) {
  const dimRows = readJson(dimSkillFile) as any[];
  const dimRowsBySkill = new Map<number, any[]>();
  for (const row of dimRows) {
    const list = dimRowsBySkill.get(row.SkillID) ?? [];
    list.push(row);
    dimRowsBySkill.set(row.SkillID, list);
  }
  for (const [id, character] of Object.entries<any>(characters)) {
    for (const [kind, skill] of Object.entries<any>(character.skills ?? {})) {
      const rows = dimRowsBySkill.get(Number(skill.id));
      if (!rows?.length || !Array.isArray(skill.params)) continue;
      const dimLevels = [...rows].sort((a, b) => a.Level - b.Level).map((row) => (row.ParamList ?? []).map((param: any) => param?.Value));
      const levels = Math.min(dimLevels.length, skill.params.length);
      for (let i = 0; i < levels; i++) {
        dimCompared++;
        const a: number[] = dimLevels[i];
        const b: number[] = skill.params[i];
        if (a.length === b.length && a.every((value, index) => Math.abs(value - b[index]) <= 1e-4)) dimMatched++;
        else if (dimMismatch.length < 15) dimMismatch.push(`${id} ${kind} ${skill.id} Lv${i + 1}: Dimbreath ${JSON.stringify(a)} vs generated ${JSON.stringify(b)}`);
      }
    }
  }
} else if (!dimRevision) {
  report.gaps.push('Dimbreath manifest missing: run npm run crawl:enemy-skills (or crawl:dimbreath-excel)');
} else {
  report.gaps.push('Dimbreath character skill table missing: run npm run crawl:dimbreath-excel');
}
report.crossChecks.characterSkillParams = { compared: dimCompared, matched: dimMatched, rate: dimCompared ? dimMatched / dimCompared : 0, mismatches: dimMismatch };

// 6b. supplementary Dimbreath tables (Elation / monster / level / stage / maze) — load sanity and row counts
const dimSupplementaryTables = [
  'ElationSkill', 'ElationBattleConstCommon', 'ElationBasicLevelDamage', 'ElationBattleLevel', 'ElationBattleModifiedAvatar',
  'MonsterStatusConfig', 'MonsterStatusResistanceType', 'MonsterDamageResistanceType', 'MonsterUniqueConfig',
  'MonsterSkillUniqueConfig', 'MonsterTemplateUniqueConfig', 'MonsterAtlasExtraPhase', 'MonsterAtlasExtraPhases', 'MonsterGuideSkillText',
  'HardLevelGroup', 'EliteGroup', 'DifficultyAdjustmentStage', 'StageConfig',
  'MazeSkill', 'AvatarMazeBuff', 'AvatarDefaultMazeBuff', 'StageInvasionConfig',
];
const supplementaryRows: Record<string, number> = {};
const supplementaryMissing: string[] = [];
for (const name of dimSupplementaryTables) {
  const file = dimRevision ? rawDir('dimbreath', dimRevision, 'ExcelOutput', `${name}.json`) : '';
  if (!file || !existsSync(file)) {
    supplementaryMissing.push(name);
    continue;
  }
  const rows = readJson(file) as any[];
  if (!Array.isArray(rows) || rows.length === 0) supplementaryMissing.push(name);
  else supplementaryRows[name] = rows.length;
}
report.dimbreathSupplementaryTables = {
  tables: dimSupplementaryTables.length,
  loaded: dimSupplementaryTables.length - supplementaryMissing.length,
  missing: supplementaryMissing,
  rows: supplementaryRows,
};
if (supplementaryMissing.length) report.gaps.push(`Dimbreath supplementary tables missing/empty: ${supplementaryMissing.join(', ')}`);

// 6c. cross-check: Dimbreath Elation base curve and HardLevelGroup / EliteGroup vs nanoka tables
const numValue = (value: any): number => (value && typeof value === 'object' && 'Value' in value ? Number(value.Value) : Number(value));
{
  const elationFile = dimRevision ? rawDir('dimbreath', dimRevision, 'ExcelOutput', 'ElationBasicLevelDamage.json') : '';
  const elationRows = elationFile && existsSync(elationFile) ? (readJson(elationFile) as any[]) : [];
  const lv80 = elationRows.find((row) => row.Level === 80);
  const official = lv80 ? numValue(lv80.ElationBasicLevelDamage) : NaN;
  const formula = 2 * 3767.5533; // 2 × breakBase(80) used by the simulator for all level-80 units
  const ok = Number.isFinite(official) && Math.abs(official - formula) <= 1e-3;
  report.crossChecks.elationBasicLevelDamage80 = { compared: 1, matched: ok ? 1 : 0, rate: ok ? 1 : 0, official, formula };
}
for (const name of ['HardLevelGroup', 'EliteGroup']) {
  const dimFile = dimRevision ? rawDir('dimbreath', dimRevision, 'ExcelOutput', `${name}.json`) : '';
  const nanokaFile = rawDir('nanoka', 'hsr-4.8', `${name}.json`);
  if (!dimFile || !existsSync(dimFile) || !existsSync(nanokaFile)) {
    report.gaps.push(`${name} cross-check skipped (Dimbreath or nanoka file missing)`);
    continue;
  }
  const dimRows = readJson(dimFile) as any[];
  const nanokaRows = readJson(nanokaFile) as any[];
  const keyOf = name === 'HardLevelGroup' ? (row: any) => `${row.HardLevelGroup}:${row.Level}` : (row: any) => String(row.EliteGroup);
  const byKey = new Map(nanokaRows.map((row) => [keyOf(row), row]));
  let compared = 0;
  let matched = 0;
  const mismatches: string[] = [];
  for (const row of dimRows) {
    const other = byKey.get(keyOf(row));
    if (!other) continue;
    compared++;
    const same = ['AttackRatio', 'DefenceRatio', 'HPRatio', 'SpeedRatio', 'StanceRatio'].every((field) => {
      if (row[field] === undefined && other[field] === undefined) return true;
      if (row[field] === undefined || other[field] === undefined) return false;
      return Math.abs(numValue(row[field]) - numValue(other[field])) <= 1e-4;
    });
    if (same) matched++;
    else if (mismatches.length < 5) mismatches.push(`${keyOf(row)}: Dimbreath vs nanoka differ`);
  }
  report.crossChecks[name] = { compared, matched, rate: compared ? matched / compared : 0, mismatches };
}

// 7. sanity: some known values
report.knownValues = {
  'Seele Lv80 base ATK (fribbels)': characters['1102']?.stats.ATK,
  'Seele skill Lv10 multiplier (StarRailRes)': characters['1102']?.skills.skill?.params?.[9]?.[0],
  'Seele skill energy (official wiki tag)': characters['1102']?.skills.skill?.energy,
  'Seele skill toughness tag': characters['1102']?.skills.skill?.toughness,
  'Enemy 501211002 Lv85 growth5 HP (compute: 372×1.5×188.263594×5)': Math.round(372 * 1.5 * 188.263594 * 5),
  'In the Night S1 CR parameter': lightCones['23001']?.skill?.params?.[0]?.[0],
};

mkdirSync(path.join(ROOT, 'docs'), { recursive: true });
writeFileSync(path.join(ROOT, 'docs', 'data-report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ integrity: report.integrity, coverage: report.coverage, crossChecks: Object.fromEntries(Object.entries(report.crossChecks).map(([k, v]: any) => [k, { compared: v.compared, matched: v.matched, rate: Number(v.rate.toFixed(4)) }])) }, null, 1));
