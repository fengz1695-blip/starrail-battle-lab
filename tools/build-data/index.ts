/**
 * Build the simulator's database from the verified crawls in `.cache/raw/`.
 *
 * Inputs (all re-verifiable with `npm run crawl:all`):
 *   fribbels-sparse/repo/src/data/game_data.json   MIT – level-80 stats, traces, light-cone stats
 *   mar7th/index_min/cht/*.json                    MIT – official zh-TW names/text, skill params, eidolons
 *   miyoushe/**.json                               official wiki – skill energy / SP / toughness tags
 *   biligame/{characters,enemies}/*.json           Bilibili wiki – eidolons incl. 奇缘星魂, enemy resistances
 *   nanoka/hsr-4.8/*.json                          game config tables – enemy base stats & growth tables
 *
 * Output: packages/data/src/generated/*.json + tools/../docs/data-report.json (cross-source checks).
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, rawDir } from '../lib/paths.ts';
import { parseJsonPreservingHashIntegers } from '../lib/lossless-json.ts';
import { PINNED_DATA_VERSION } from '../lib/version.ts';
import { buildScenarios } from './scenarios.ts';
import { buildEnemySkillsDatabase } from './enemy-skills.ts';
import { buildEndgame, type EndgameData } from './endgame.ts';
import { buildDimbreathOfficialTables, emptyDimbreathOfficialBuildResult, type ServantBuildData } from './dimbreath-tables.ts';

const outDir = path.join(ROOT, 'packages', 'data', 'src', 'generated');
mkdirSync(outDir, { recursive: true });

type JsonObj = Record<string, any>;
const readJson = (file: string): any => JSON.parse(readFileSync(file, 'utf8'));
const listJson = (dir: string): JsonObj[] => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json') && !f.startsWith('_')).map((f) => readJson(path.join(dir, f))) : []);
const writeJson = (name: string, data: unknown): number => {
  const text = JSON.stringify(data) + '\n';
  writeFileSync(path.join(outDir, name), text);
  return text.length;
};

const ENEMY_SKILL_SHARD_COUNT = 32;
function enemySkillShardIndex(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return (hash >>> 0) % ENEMY_SKILL_SHARD_COUNT;
}

const CHARACTER_DETAIL_SHARD_COUNT = 16;
const ENEMY_DATA_SHARD_COUNT = 32;
function stableShardIndex(id: string, count: number): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return (hash >>> 0) % count;
}
function writeHashedDataShards(
  directory: string,
  key: 'characters' | 'enemies',
  records: Record<string, unknown>,
  count: number,
): number {
  const shardDir = path.join(outDir, directory);
  mkdirSync(shardDir, { recursive: true });
  for (const file of readdirSync(shardDir)) if (file.endsWith('.json')) rmSync(path.join(shardDir, file));
  const shards: Record<string, unknown>[] = Array.from({ length: count }, () => ({}));
  for (const [id, record] of Object.entries(records)) shards[stableShardIndex(id, count)][id] = record;
  let total = 0;
  for (let i = 0; i < shards.length; i++) {
    const text = JSON.stringify({ [key]: shards[i] }) + '\n';
    writeFileSync(path.join(shardDir, `${String(i).padStart(2, '0')}.json`), text);
    total += Buffer.byteLength(text);
  }
  return total;
}
function writeCharacterData(characters: JsonObj): { indexBytes: number; detailBytes: number } {
  const index: JsonObj = {};
  const details: JsonObj = {};
  for (const [id, character] of Object.entries<any>(characters)) {
    const skills: JsonObj = {};
    const compactSkills: JsonObj = {};
    for (const [kind, skill] of Object.entries<any>(character.skills ?? {})) {
      const { desc = '', descZhTw = '', ...combatFields } = skill;
      compactSkills[kind] = { ...combatFields, desc: '', descZhTw: '' };
      skills[kind] = { desc, descZhTw };
    }
    details[id] = {
      skills,
      bonusAbilities: character.bonusAbilities ?? [],
      eidolons: character.eidolons ?? [],
      extraEidolon: character.extraEidolon ?? null,
      enhanced: character.enhanced ?? null,
      servant: character.servant ?? null,
    };
    index[id] = {
      ...character,
      skills: compactSkills,
      bonusAbilities: [], eidolons: [], extraEidolon: null, enhanced: null, servant: null,
    };
  }
  const detailBytes = writeHashedDataShards('characterDetailShards', 'characters', details, CHARACTER_DETAIL_SHARD_COUNT);
  writeJson('characterDetails.meta.json', { version: PINNED_DATA_VERSION, shardCount: CHARACTER_DETAIL_SHARD_COUNT, characterCount: Object.keys(characters).length });
  const indexBytes = writeJson('characters.json', { version: PINNED_DATA_VERSION, characters: index });
  return { indexBytes, detailBytes };
}
function writeEnemyData(enemies: JsonObj): { indexBytes: number; detailBytes: number } {
  const index: JsonObj = {};
  const details: JsonObj = {};
  for (const [id, enemy] of Object.entries<any>(enemies)) {
    index[id] = {
      id: enemy.id, parent: enemy.parent, name: enemy.name, nameEn: enemy.nameEn,
      rank: enemy.rank, maxPhase: enemy.maxPhase, phases: enemy.phases ?? null,
    };
    details[id] = {
      weaknesses: enemy.weaknesses ?? [], hpBase: enemy.hpBase ?? 0, atkBase: enemy.atkBase ?? 0,
      defBase: enemy.defBase ?? 0, spdBase: enemy.spdBase ?? 0, stanceBase: enemy.stanceBase ?? 0,
      statusResBase: enemy.statusResBase ?? 0, mods: enemy.mods,
    };
  }
  const detailBytes = writeHashedDataShards('enemyDataShards', 'enemies', details, ENEMY_DATA_SHARD_COUNT);
  writeJson('enemyData.meta.json', { version: PINNED_DATA_VERSION, shardCount: ENEMY_DATA_SHARD_COUNT, enemyCount: Object.keys(enemies).length });
  const indexBytes = writeJson('enemies.json', { version: PINNED_DATA_VERSION, enemies: index });
  return { indexBytes, detailBytes };
}

function writeEnemySkillShards(database: JsonObj): number {
  const shardDir = path.join(outDir, 'enemySkillShards');
  mkdirSync(shardDir, { recursive: true });
  for (const file of readdirSync(shardDir)) if (file.endsWith('.json')) rmSync(path.join(shardDir, file));
  const shards: Record<string, unknown>[] = Array.from({ length: ENEMY_SKILL_SHARD_COUNT }, () => ({}));
  for (const [id, record] of Object.entries(database.enemies ?? {})) {
    shards[enemySkillShardIndex(id)][id] = record;
  }
  let total = 0;
  for (let i = 0; i < shards.length; i++) {
    const text = JSON.stringify({ enemies: shards[i] }) + '\n';
    writeFileSync(path.join(shardDir, `${String(i).padStart(2, '0')}.json`), text);
    total += Buffer.byteLength(text);
  }
  writeJson('enemySkills.meta.json', {
    version: database.version,
    source: database.source,
    generatedAt: database.generatedAt,
    coverage: database.coverage,
    shardCount: ENEMY_SKILL_SHARD_COUNT,
    enemyCount: Object.keys(database.enemies ?? {}).length,
  });
  return total;
}

const measures: Record<string, any> = { sources: {}, checks: [], gaps: [] };

// ---------------------------------------------------------------------------------------------
// shared maps
// ---------------------------------------------------------------------------------------------
const ELEMENT_MAP: Record<string, string> = {
  Physical: 'Physical', Fire: 'Fire', Ice: 'Ice', Lightning: 'Lightning', Thunder: 'Lightning', Wind: 'Wind', Quantum: 'Quantum', Imaginary: 'Imaginary',
};
const CN_ELEMENT: Record<string, string> = { 物理: 'Physical', 火: 'Fire', 冰: 'Ice', 雷: 'Lightning', 风: 'Wind', 量子: 'Quantum', 虚数: 'Imaginary' };
const STAT_FROM_FRIBBELS: Record<string, string> = {
  HP: 'HP', ATK: 'ATK', DEF: 'DEF', SPD: 'SPD', 'CRIT Rate': 'CR', 'CRIT DMG': 'CD',
  'ATK%': 'ATK_P', 'HP%': 'HP_P', 'DEF%': 'DEF_P', 'SPD%': 'SPD_P', 'Effect Hit Rate': 'EHR', 'Effect RES': 'RES',
  'Break Effect': 'BE', 'Energy Regeneration Rate': 'ERR', 'Outgoing Healing Boost': 'OHB',
  'Physical DMG Boost': 'Physical_DMG', 'Fire DMG Boost': 'Fire_DMG', 'Ice DMG Boost': 'Ice_DMG', 'Lightning DMG Boost': 'Lightning_DMG',
  'Wind DMG Boost': 'Wind_DMG', 'Quantum DMG Boost': 'Quantum_DMG', 'Imaginary DMG Boost': 'Imaginary_DMG',
};
/** StarRailRes / game property names → engine stat keys. */
const PROP_TO_STAT: Record<string, string> = {
  HPDelta: 'HP_F', AttackDelta: 'ATK_F', DefenceDelta: 'DEF_F', SpeedDelta: 'SPD',
  HPAddedRatio: 'HP_P', AttackAddedRatio: 'ATK_P', DefenceAddedRatio: 'DEF_P',
  CriticalChanceBase: 'CR', CriticalDamageBase: 'CD', StatusProbabilityBase: 'EHR', StatusResistanceBase: 'RES',
  BreakDamageAddedRatioBase: 'BE', EnergyRegenerationRate: 'ERR', HealRatioBase: 'OHB',
  SpeedAddedRatio: 'SPD_P', SPRatioBase: 'ERR',
  PhysicalAddedRatio: 'Physical_DMG', FireAddedRatio: 'Fire_DMG', IceAddedRatio: 'Ice_DMG', ThunderAddedRatio: 'Lightning_DMG',
  WindAddedRatio: 'Wind_DMG', QuantumAddedRatio: 'Quantum_DMG', ImaginaryAddedRatio: 'Imaginary_DMG',
};

/** Trace stat bonuses: flat HP/ATK/DEF/SPD become pre-flat (equipment-style) additions. */
function convertStats(src: JsonObj | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(src ?? {})) {
    if (typeof value !== 'number') continue;
    // Flat stats come first: SPD (etc.) must become a pre-flat addition, not a result key.
    if (key === 'HP') out.HP_F = value;
    else if (key === 'ATK') out.ATK_F = value;
    else if (key === 'DEF') out.DEF_F = value;
    else if (key === 'SPD') out.SPD_F = value;
    else {
      const mapped = STAT_FROM_FRIBBELS[key];
      if (mapped) out[mapped] = value;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// 1. characters
// ---------------------------------------------------------------------------------------------
const fb = readJson(path.join(rawDir('fribbels-sparse', 'repo', 'src', 'data', 'game_data.json')));
const srCht = rawDir('mar7th', 'index_min', 'cht');
const srChars = readJson(path.join(srCht, 'characters.json'));
const srSkills = readJson(path.join(srCht, 'character_skills.json'));
const srRanks = readJson(path.join(srCht, 'character_ranks.json'));
const srLc = readJson(path.join(srCht, 'light_cones.json'));
const srLcRanks = readJson(path.join(srCht, 'light_cone_ranks.json'));
const srRelicSets = readJson(path.join(srCht, 'relic_sets.json'));
const srSubAffixes = readJson(path.join(srCht, 'relic_sub_affixes.json'));

const miyoChars = listJson(rawDir('miyoushe', 'characters'));

interface MiyoEnhancedSkill {
  name: string;
  desc: string;
  params: number[][];
  subs: { name: string; desc: string }[];
  tags: string[];
}
interface MiyoParse {
  roleId: string | null;
  title: string;
  points: { name: string; kind: string; tag: string; subTags: string[]; desc: string; tableData?: { headers?: unknown[]; rows?: unknown[][] } }[];
  rich: string;
  /** 角色加強 (enhanced) data from the official wiki's 加強後 section, when present. */
  enhanced: {
    skills: Record<string, MiyoEnhancedSkill>;
    bonusAbilities: { name: string; desc: string; req: string }[];
    changes: { title: string; detail: string }[];
  } | null;
}
function htmlToPlain(html: string): string {
  return String(html ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{2,}/g, '\n')
    .trim();
}
function parseMiyoTable(tableData: { headers?: unknown[]; rows?: unknown[][] } | undefined): number[][] {
  const cols = Math.max(0, (tableData?.headers?.length ?? 1) - 1);
  const rows = tableData?.rows ?? [];
  if (cols <= 0) return [];
  // Some rows omit the unit on repeated values (e.g. basic ATK 50 / 60 / 70 / 80 then 90%): a column that
  // ever carries "%" is a percentage column, so its unit-less cells are divided by 100 as well.
  const pctCol: boolean[] = [];
  for (const row of rows) {
    for (let c = 1; c <= cols; c++) if (String(row?.[c] ?? '').includes('%')) pctCol[c] = true;
  }
  return rows.map((row) => {
    const out: number[] = [];
    for (let c = 1; c <= cols; c++) {
      const raw = row?.[c];
      if (raw == null) {
        out.push(0);
        continue;
      }
      const n = parseFloat(String(raw).trim());
      out.push(Number.isNaN(n) ? 0 : pctCol[c] ? n / 100 : n);
    }
    return out;
  });
}
function parseMiyoEnhanced(data: JsonObj): MiyoParse['enhanced'] {
  if (!data.isEnhanced || !Array.isArray(data.pointsEnhanced)) return null;
  const skills: Record<string, MiyoEnhancedSkill> = {};
  const bonusAbilities: { name: string; desc: string; req: string }[] = [];
  for (const point of data.pointsEnhanced as JsonObj[]) {
    const tag = String(point.tag ?? '');
    const kind = KIND_BY_POINT_TAG[tag];
    const subs = ((point.subList ?? []) as JsonObj[]).map((s) => ({
      name: htmlToPlain(String(s.subTitle ?? '')).trim(),
      desc: htmlToPlain(String(s.subDesc ?? '')),
    }));
    if (kind) {
      skills[kind] = {
        name: String(point.name ?? kind),
        desc: subs[0]?.desc ?? '',
        params: parseMiyoTable(point.tableData as JsonObj),
        subs,
        tags: ((point.subList?.[0] as JsonObj | undefined)?.subTag ?? []) as string[],
      };
    } else if (tag === '额外能力') {
      const req = (((point.subList?.[0] as JsonObj | undefined)?.subTag ?? []) as string[])[0] ?? '';
      bonusAbilities.push({ name: String(point.name ?? ''), desc: subs[0]?.desc ?? '', req });
    }
  }
  const changes = ((data.enhancements ?? []) as JsonObj[]).map((e) => ({ title: String(e.title ?? ''), detail: htmlToPlain(String(e.detail ?? '')) }));
  return { skills, bonusAbilities, changes };
}
function parseMiyoChar(entry: JsonObj): MiyoParse {
  const content = entry.data.content;
  const rpg = content.rpg_new_tmp_content;
  const out: MiyoParse = { roleId: null, title: content.title, points: [], rich: '', enhanced: null };
  if (!rpg || !Array.isArray(rpg.modules)) return out;
  for (const mod of rpg.modules) {
    for (const comp of mod.components ?? []) {
      if (comp.componentId === 'trace_graph') {
        try {
          const data = JSON.parse(comp.data);
          out.roleId = data.roleId != null ? String(data.roleId) : null;
          for (const p of data.points ?? []) {
            const sub = p.subList?.[0];
            out.points.push({
              name: p.name ?? '',
              kind: p.kind ?? '',
              tag: p.tag ?? '',
              subTags: sub?.subTag ?? [],
              desc: String(sub?.subDesc ?? '').replace(/<[^>]+>/g, '').trim(),
              tableData: p.tableData as { headers?: unknown[]; rows?: unknown[][] } | undefined,
            });
          }
          out.enhanced = parseMiyoEnhanced(data);
        } catch (error) {
          measures.gaps.push(`miyoushe trace_graph parse failed: ${content.title}`);
        }
      } else if (comp.componentId === 'character_rich' && mod.name === '角色星魂') {
        try {
          out.rich = String(JSON.parse(comp.data).richText ?? '');
        } catch {}
      }
    }
  }
  return out;
}

const KIND_BY_POINT_TAG: Record<string, string> = { 普攻: 'basic', 战技: 'skill', 终结技: 'ult', 天赋: 'talent', 秘技: 'technique' };
const KIND_BY_SR_TYPE: Record<string, string> = { Normal: 'basic', BPSkill: 'skill', Ultra: 'ult', Talent: 'talent', Maze: 'technique', MazeNormal: 'technique' };

function parseSkillTags(tags: string[]): { energy?: number; sp?: number; toughness?: number; maxEnergy?: number } {
  const out: { energy?: number; sp?: number; toughness?: number; maxEnergy?: number } = {};
  for (const tag of tags) {
    let m = tag.match(/^回能\s*(-?\d+)/);
    if (m) out.energy = Number(m[1]);
    m = tag.match(/^(?:战技点|技能点)\s*([+-]?\d+)/);
    if (m) out.sp = Number(m[1]);
    m = tag.match(/^削韧值?\s*(\d+)/);
    if (m) out.toughness = Number(m[1]);
    m = tag.match(/^(?:消耗)?能量\s*(\d+)/);
    if (m) out.maxEnergy = Number(m[1]);
  }
  return out;
}

/** Parse 【1】..【6】 and 【奇缘星魂】 sections out of the eidolon rich text (fallback source). */
function parseRichEidolons(rich: string): { eidolons: { rank: number; name: string; desc: string }[]; extra: { name: string; desc: string } | null } {
  const plain = rich.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
  const eidolons: { rank: number; name: string; desc: string }[] = [];
  let extra: { name: string; desc: string } | null = null;
  const extraAt = plain.search(/【奇缘星魂】/);
  const main = extraAt >= 0 ? plain.slice(0, extraAt) : plain;
  const tail = extraAt >= 0 ? plain.slice(extraAt + '【奇缘星魂】'.length).trim() : '';
  if (tail) {
    const nl = tail.search(/\s|【/);
    extra = nl > 0 ? { name: tail.slice(0, nl).trim(), desc: tail.slice(nl).replace(/^【/, '【').trim() } : { name: tail.trim(), desc: '' };
  }
  const parts = main.split(/【(\d)】/);
  for (let i = 1; i + 1 < parts.length; i += 2) {
    const rank = Number(parts[i]);
    const body = parts[i + 1].trim();
    const nl = body.search(/\s/);
    eidolons.push({ rank, name: nl > 0 ? body.slice(0, nl) : '', desc: nl > 0 ? body.slice(nl).trim() : body });
  }
  return { eidolons, extra };
}

const biligameChars = listJson(rawDir('biligame', 'characters'));
const bgCharByName = new Map<string, string>();
for (const entry of biligameChars) {
  const m = entry.wikitext.match(/\|名称=([^\n|]*)/);
  if (m) bgCharByName.set(m[1].trim(), entry.wikitext);
}
function bgField(wikitext: string, key: string): string | undefined {
  const m = wikitext.match(new RegExp(`\\|${key}=([^\\n]*)`));
  return m ? m[1].trim() : undefined;
}
function cleanWiki(text: string | undefined): string {
  if (!text) return '';
  return text
    .replace(/\{\{颜色\|[^|]*\|([^}]*)\}\}/g, '$1')
    .replace(/\{\{效果说明\|([^}]*)\}\}/g, '$1')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();
}

const miyoByRole = new Map<string, MiyoParse>();
const miyoTitleToRole = new Map<string, string>();
for (const entry of miyoChars) {
  const parsed = parseMiyoChar(entry);
  if (parsed.roleId) {
    if (!miyoByRole.has(parsed.roleId)) miyoByRole.set(parsed.roleId, parsed);
    miyoTitleToRole.set(parsed.title, parsed.roleId);
  }
}

const characters: JsonObj = {};
let bgMatched = 0;
for (const [id, c] of Object.entries<any>(fb.characters)) {
  const sr = srChars[id];
  const miyo = miyoByRole.get(id);
  const skills: JsonObj = {};
  const srChar = sr ?? null;
  // StarRailRes skill params for this character (base id; enhanced variants are prefixed with '1')
  const srSkillIds: string[] = srChar?.skills ?? [];
  const srByKind = new Map<string, JsonObj>();
  for (const sid of srSkillIds) {
    const s = srSkills[sid];
    if (!s) continue;
    const kind = KIND_BY_SR_TYPE[s.type];
    if (kind && !srByKind.has(kind)) srByKind.set(kind, { ...s, sid });
    else if (kind === 'technique' && s.icon?.includes('_maze')) srByKind.set(kind, { ...s, sid });
  }
  const miyoPoints = miyo?.points ?? [];
  for (const kind of ['basic', 'skill', 'ult', 'talent', 'technique']) {
    const point = miyoPoints.find((p) => KIND_BY_POINT_TAG[p.tag] === kind);
    const srSkill = srByKind.get(kind);
    const tagInfo = parseSkillTags(point?.subTags ?? []);
    if (!point && !srSkill) continue;
    const miyoParams = parseMiyoTable(point?.tableData);
    skills[kind] = {
      id: srSkill?.sid ?? null,
      name: srSkill?.name ?? point?.name ?? kind,
      tag: point?.tag ?? kind,
      desc: point?.desc || srSkill?.desc || '',
      descZhTw: srSkill?.desc ?? '',
      ...tagInfo,
      params: srSkill?.params?.length ? srSkill.params : miyoParams,
      maxLevel: srSkill?.max_level ?? (kind === 'basic' ? 10 : 15),
    };
  }
  const bonusAbilities = miyoPoints.filter((p) => p.tag === '额外能力').map((p) => ({ name: p.name, desc: p.desc, req: p.subTags[0] ?? '' }));
  const bg = bgCharByName.get(miyo?.title ?? '');
  let eidolons: { rank: number; name: string; desc: string; nameZhTw?: string; descZhTw?: string }[] = [];
  let extraEidolon: { name: string; desc: string } | null = null;
  // Bilibili wiki is the only source that carries 奇缘星魂; it also carries all six normal eidolons.
  if (bg) {
    bgMatched++;
    for (let rank = 1; rank <= 6; rank++) {
      const name = bgField(bg, `星魂${rank}`);
      const desc = cleanWiki(bgField(bg, `星魂${rank}描述`));
      if (name || desc) eidolons.push({ rank, name: name ?? '', desc });
    }
    const exName = bgField(bg, '奇缘星魂1');
    const exDesc = cleanWiki(bgField(bg, '奇缘星魂1描述'));
    if (exName || exDesc) extraEidolon = { name: exName ?? '', desc: exDesc };
  }
  // StarRailRes names (zh-TW) preferred for the six normal eidolons; fill from miyoushe rich text otherwise.
  const richParsed = parseRichEidolons(miyo?.rich ?? '');
  const srRankIds: string[] = srChar?.ranks ?? [];
  for (let i = 0; i < srRankIds.length; i++) {
    const r = srRanks[srRankIds[i]];
    if (!r) continue;
    const existing = eidolons.find((e) => e.rank === r.rank);
    if (existing) {
      existing.nameZhTw = r.name;
      existing.descZhTw = r.desc;
    } else {
      eidolons.push({ rank: r.rank, name: r.name, desc: r.desc });
    }
  }
  if (eidolons.length === 0 && richParsed.eidolons.length) eidolons = richParsed.eidolons;
  if (!extraEidolon && richParsed.extra) extraEidolon = richParsed.extra;
  eidolons.sort((a, b) => a.rank - b.rank);

  // Technique category from the official description:
  //  attack: 「立即攻击敌人，进入战斗后…」 (only the initiator can trigger theirs)
  //  field:  「製造…領域／一定區域…」 (at most one field effect exists at a time)
  //  buff:  every other technique
  const techniqueDesc = skills.technique?.desc ?? '';
  const techniqueType: 'attack' | 'field' | 'buff' = /立即攻击敌人|立即攻擊敵人/.test(techniqueDesc) ? 'attack' : /领域|領域|结界|結界|一定区域|一定區域|力场|力場|场地|場地/.test(techniqueDesc) ? 'field' : 'buff';
  characters[id] = {
    id,
    techniqueType,
    name: srChar?.name ?? miyo?.title ?? c.name,
    nameEn: c.name,
    rarity: c.rarity,
    path: c.path,
    element: c.element,
    maxSp: c.max_sp ?? 120,
    stats: { ...c.stats },
    traces: convertStats(c.traces),
    skills,
    bonusAbilities,
    eidolons,
    extraEidolon,
    enhanced: miyo?.enhanced ?? null,
    hasMiyousheData: Boolean(miyo),
  };
}
measures.checks.push({ check: 'characters: biligame page matched by name', value: bgMatched, of: Object.keys(characters).length });

// ---------------------------------------------------------------------------------------------
// 2. light cones
// ---------------------------------------------------------------------------------------------
// 4.8 collab cones 23066 / 23067 are not in mar7th's index_min yet; their passive text and S1–S5
// parameters are transcribed from the cached Bilibili wiki pages (44166 / 44167.json).
const MANUAL_LIGHT_CONES: Record<string, { name: string; skill: { name: string; desc: string; params: number[][] } }> = {
  '23066': {
    name: '雨天請勿排班',
    skill: {
      name: '摸魚',
      desc: '使裝備者的暴擊傷害提高#1[i]%，能量恢復效率提高#2[i]%。裝備者施放普攻時，獲得【零食】，持續2回合。持有【零食】時，裝備者的攻擊力提高#3[i]%。裝備者戰鬥開始時或施放終結技時，獲得【冰飲】，持續3回合。持有【冰飲】時，裝備者造成的普攻和終結技傷害無視目標#4[i]%的防禦力。同時持有【零食】和【冰飲】時，額外獲得【好心情】，造成的普攻和終結技傷害額外無視目標#5[i]%的防禦力。',
      params: [
        [0.24, 0.12, 0.2, 0.12, 0.12],
        [0.28, 0.14, 0.23, 0.14, 0.14],
        [0.32, 0.16, 0.26, 0.16, 0.16],
        [0.36, 0.18, 0.28, 0.18, 0.18],
        [0.4, 0.2, 0.32, 0.2, 0.2],
      ],
    },
  },
  '23067': {
    name: '閃亮如她',
    skill: {
      name: '詠唱',
      desc: '使裝備者的攻擊力提高#1[i]%，裝備者施放終結技後，使我方全體行動提前#2[i]%，同時裝備者獲得【你我的旋律】，使我方全體的暴擊傷害提高#3[i]%，持續#4[i]回合。',
      params: [
        [0.36, 0.24, 0.4, 4],
        [0.45, 0.24, 0.5, 4],
        [0.54, 0.24, 0.6, 4],
        [0.63, 0.24, 0.7, 4],
        [0.72, 0.24, 0.8, 4],
      ],
    },
  },
};
const lightCones: JsonObj = {};
for (const [id, lc] of Object.entries<any>(fb.lightCones)) {
  const sr = srLc[id];
  const rank = srLcRanks[id];
  const manual = MANUAL_LIGHT_CONES[id];
  lightCones[id] = {
    id,
    name: sr?.name ?? manual?.name ?? lc.name,
    nameEn: lc.name,
    rarity: lc.rarity,
    path: lc.path,
    stats: { ...lc.stats },
    skill: rank ? { name: rank.skill, desc: rank.desc, params: rank.params ?? [] } : manual ? { ...manual.skill } : undefined,
  };
}
let lcMissingSkill = 0;
for (const id of Object.keys(lightCones)) if (!lightCones[id].skill) lcMissingSkill++;

// ---------------------------------------------------------------------------------------------
// 3. relic sets + affixes
// ---------------------------------------------------------------------------------------------
const relicSets: JsonObj = {};
for (const [id, set] of Object.entries<any>(srRelicSets)) {
  const planar = Number(id) >= 300;
  relicSets[id] = {
    id,
    name: set.name,
    type: planar ? 'planar' : 'cavern',
    effects: (set.desc ?? []).map((text: string, i: number) => ({ pieces: planar ? 2 : (i + 1) * 2, desc: text, stats: convertPropertyList((set.properties ?? [])[i]) })),
  };
}
function convertPropertyList(list: JsonObj[] | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of list ?? []) {
    const key = PROP_TO_STAT[p?.type];
    if (key) out[key] = (out[key] ?? 0) + Number(p.value ?? 0);
  }
  return out;
}

/** 5★ main stat values at +15 (base & per-level increment from fribbels constants, percent stats divided by 100). */
const MAIN_5 = {
  'HP': [112.896, 39.5136], 'ATK': [56.448, 19.7568], 'HP_P': [0.06912, 0.024192], 'ATK_P': [0.06912, 0.024192], 'DEF_P': [0.0864, 0.03024],
  'SPD': [4.032, 1.4], 'CR': [0.05184, 0.018144], 'CD': [0.10368, 0.036288], 'EHR': [0.06912, 0.024192], 'BE': [0.10368, 0.036288],
  'ERR': [0.031104, 0.010886], 'OHB': [0.055296, 0.019354],
  'Physical_DMG': [0.062208, 0.021773], 'Fire_DMG': [0.062208, 0.021773], 'Ice_DMG': [0.062208, 0.021773], 'Lightning_DMG': [0.062208, 0.021773],
  'Wind_DMG': [0.062208, 0.021773], 'Quantum_DMG': [0.062208, 0.021773], 'Imaginary_DMG': [0.062208, 0.021773],
} as const;
const mainAt15: Record<string, number> = {};
for (const [key, [base, inc]] of Object.entries(MAIN_5)) {
  mainAt15[key] = Math.round((base + inc * 15) * 10000) / 10000;
}
const slots: Record<string, string[]> = {
  head: ['HP'], hands: ['ATK'], body: ['HP_P', 'ATK_P', 'DEF_P', 'CR', 'CD', 'OHB', 'EHR'], feet: ['HP_P', 'ATK_P', 'DEF_P', 'SPD'],
  sphere: ['HP_P', 'ATK_P', 'DEF_P', 'Physical_DMG', 'Fire_DMG', 'Ice_DMG', 'Lightning_DMG', 'Wind_DMG', 'Quantum_DMG', 'Imaginary_DMG'],
  rope: ['HP_P', 'ATK_P', 'DEF_P', 'ERR', 'BE'],
};
const subRolls: Record<string, number[]> = {};
for (const affix of Object.values<any>(srSubAffixes['5'].affixes)) {
  const key = PROP_TO_STAT[affix.property];
  if (!key) continue;
  const values = [0, 1, 2, 3].map((i) => affix.base + affix.step * Math.min(i, affix.step_num ?? 1));
  subRolls[key] = [values[0], values[1], values[2]].map((v) => Math.round(v * 1e6) / 1e6);
}
// SPD from StarRailRes sub affixes uses "SpeedDelta"; fix integer display
if (subRolls.SPD) subRolls.SPD = [2, 2.3, 2.6];

// ---------------------------------------------------------------------------------------------
// 4. enemies: game config tables (nanoka) + Bilibili wiki numeric fields
// ---------------------------------------------------------------------------------------------
const nk = rawDir('nanoka', `hsr-${PINNED_DATA_VERSION}`);
const monsters = readJson(path.join(nk, 'monster.json'));
const monsterValues = readJson(path.join(nk, 'monstervalue.json'));
const hardLevel = readJson(path.join(nk, 'HardLevelGroup.json')) as JsonObj[];
const eliteGroup = readJson(path.join(nk, 'EliteGroup.json')) as JsonObj[];
const infiniteElite = readJson(path.join(nk, 'InfiniteEliteGroup.json')) as JsonObj[];

const hardTable: Record<string, JsonObj> = {};
for (const row of hardLevel) {
  hardTable[`${row.HardLevelGroup}:${row.Level}`] = {
    atk: row.AttackRatio, def: row.DefenceRatio, hp: row.HPRatio, spd: row.SpeedRatio, stance: row.StanceRatio,
    statusRes: row.StatusResistance, statusProb: row.StatusProbability,
  };
}
const eliteTable: Record<string, JsonObj> = {};
for (const row of [...eliteGroup, ...infiniteElite]) {
  eliteTable[String(row.EliteGroup)] = { atk: row.AttackRatio, def: row.DefenceRatio, hp: row.HPRatio, spd: row.SpeedRatio, stance: row.StanceRatio };
}

// Bilibili wiki enemies → numeric fields keyed by simplified Chinese title
const bgEnemyByTitle = new Map<string, JsonObj>();
for (const entry of listJson(rawDir('biligame', 'enemies'))) {
  const w: string = entry.wikitext;
  const name = (bgField(w, '名称') ?? entry.title ?? '').trim();
  if (!name) continue;
  const res: Record<string, number> = {};
  const RES_KEY: Record<string, string> = { 物抗: 'Physical', 火抗: 'Fire', 冰抗: 'Ice', 雷抗: 'Lightning', 风抗: 'Wind', 量子抗: 'Quantum', 虚数抗: 'Imaginary' };
  for (const [cnField, element] of Object.entries(RES_KEY)) {
    const raw = bgField(w, cnField);
    const m = raw?.match(/(-?\d+(?:\.\d+)?)\s*%/);
    if (m) res[element] = Number(m[1]) / 100;
  }
  const skills: { name: string; tag: string; desc: string }[] = [];
  const skillCount = Number(bgField(w, '技能数') ?? 0);
  for (let i = 1; i <= Math.min(10, skillCount); i++) {
    const sName = bgField(w, `技能${i}名称`);
    if (!sName) continue;
    skills.push({ name: sName, tag: bgField(w, `技能${i}TAG`) ?? '', desc: cleanWiki(bgField(w, `技能${i}描述`)) });
  }
  // Later phases of multi-phase bosses have their own skill sets (阶段2技能N名称/TAG/描述...).
  const skillPhases: { phase: number; skills: { name: string; tag: string; desc: string }[] }[] = [];
  for (let phase = 2; phase <= 5; phase++) {
    const count = Number(bgField(w, `阶段${phase}技能数`) ?? 0);
    const list: { name: string; tag: string; desc: string }[] = [];
    for (let i = 1; i <= Math.min(12, count); i++) {
      const sName = bgField(w, `阶段${phase}技能${i}名称`);
      if (!sName) continue;
      list.push({ name: sName, tag: bgField(w, `阶段${phase}技能${i}TAG`) ?? '', desc: cleanWiki(bgField(w, `阶段${phase}技能${i}描述`)) });
    }
    if (list.length) skillPhases.push({ phase, skills: list });
  }
  bgEnemyByTitle.set(name, {
    type: cleanWiki(bgField(w, '类型')),
    series: bgField(w, '系列') ?? '',
    weaknesses: (bgField(w, '弱点') ?? '').split(/[、,，]/).map((s) => CN_ELEMENT[s.trim()]).filter(Boolean),
    speed: bgField(w, '速度') ?? '',
    toughness: Number((bgField(w, '韧性') ?? '').replace(/[^\d.]/g, '')) || undefined,
    resistances: res,
    statusRes: bgField(w, '状态抵抗') ?? '',
    attackElement: CN_ELEMENT[(bgField(w, '攻击属性') ?? '').split(/[、,，]/)[0]?.trim() ?? ''] ?? 'Physical',
    skills,
    skillPhases,
  });
}

const enemies: JsonObj = {};
const enemyWiki: JsonObj = {};
let enemyWikiMatched = 0;
for (const [pid, mon] of Object.entries<any>(monsters)) {
  const mv = monsterValues[pid];
  if (!mv) continue;
  for (const child of mv.child ?? []) {
    const cid = String(child.Id);
    const name: string = mon.zh ?? '';
    const bg = bgEnemyByTitle.get(name);
    const weakEn: string[] = (child.StanceWeakList ?? mon.weak ?? []).map((w: string) => ELEMENT_MAP[w] ?? w);
    if (bg && (bg.weaknesses as string[]).length) {
      const bgSet = new Set(bg.weaknesses as string[]);
      const same = weakEn.length === bgSet.size && weakEn.every((w) => bgSet.has(w));
      if (!same) measures.gaps.push(`weakness mismatch ${name} (${cid}): config=${weakEn.join('/')} wiki=${(bg.weaknesses as string[]).join('/')}`);
    }
    if (bg) enemyWikiMatched++;
    enemies[cid] = {
      id: cid,
      parent: pid,
      name,
      nameEn: mon.en ?? '',
      rank: mon.rank,
      weaknesses: weakEn,
      hpBase: mv.HPBase, atkBase: mv.AttackBase, defBase: mv.DefenceBase, spdBase: mv.SpeedBase, stanceBase: mv.StanceBase,
      statusResBase: mv.StatusResistanceBase ?? 0, maxPhase: mv.MaxMonsterPhase ?? 1, phases: mv.PhaseList ?? null,
      mods: {
        hp: child.HPModifyRatio ?? 1, atk: child.AttackModifyRatio ?? 1, def: child.DefenceModifyRatio ?? 1,
        spd: child.SpeedModifyRatio ?? 1, spdAdd: child.SpeedModifyValue ?? 0, stance: child.StanceModifyRatio ?? 1,
        eliteGroup: child.EliteGroup ?? 1, hardLevelGroup: child.HardLevelGroup ?? 1,
      },
    };
    if (bg && !enemyWiki[name]) enemyWiki[name] = { type: bg.type, series: bg.series, weaknesses: bg.weaknesses, speed: bg.speed, toughness: bg.toughness, resistances: bg.resistances, attackElement: bg.attackElement, skills: bg.skills, skillPhases: bg.skillPhases };
  }
}
measures.checks.push({ check: 'enemies: bilibili wiki page matched by name', value: enemyWikiMatched, of: Object.keys(enemies).length });

// ---------------------------------------------------------------------------------------------
// 5. enemy skill data & official Dimbreath ExcelOutput tables
// ---------------------------------------------------------------------------------------------
const SPECIAL_ENERGY_GAUGES: Record<string, { label: string; threshold: number; maxCap: number }> = {
  '1308': { label: '殘夢', threshold: 9, maxCap: 9 },
  '1220': { label: '飛黃', threshold: 6, maxCap: 12 },
  '1407': { label: '新蕊', threshold: 34000, maxCap: 34000 },
  '1408': { label: '火種', threshold: 12, maxCap: 12 },
  '1415': { label: '追憶', threshold: 24, maxCap: 27 },
  '1506': { label: '隱藏分', threshold: 60, maxCap: 300 },
  '1511': { label: '願力', threshold: 8, maxCap: 10 },
};

const dimbreathRoot = rawDir('dimbreath');
const dimbreathManifestPath = path.join(dimbreathRoot, 'manifest.json');
let officialDimbreath = emptyDimbreathOfficialBuildResult();
let enemySkillsDatabase = {
  version: 'not-crawled',
  source: 'Dimbreath/TurnBasedGameData (run npm run crawl:enemy-skills)',
  generatedAt: '',
  enemies: {} as Record<string, any>,
  aiProfiles: {} as Record<string, unknown>,
};
if (existsSync(dimbreathManifestPath)) {
  try {
    const dimManifest = readJson(dimbreathManifestPath) as { revision?: string };
    const revision = dimManifest.revision;
    if (revision) {
      const revisionDir = path.join(dimbreathRoot, revision);
      const readDimbreathJson = (file: string): any =>
        parseJsonPreservingHashIntegers(readFileSync(file, 'utf8'));
      const textMapCHSPath = path.join(revisionDir, 'TextMap/TextMapCHS.json');
      const textMapCHTPath = path.join(revisionDir, 'TextMap/TextMapCHT.json');
      const sharedTextMapCHS: Record<string, unknown> = existsSync(textMapCHSPath) ? readDimbreathJson(textMapCHSPath) : {};
      const sharedTextMapCHT: Record<string, unknown> = existsSync(textMapCHTPath) ? readDimbreathJson(textMapCHTPath) : {};

      officialDimbreath = buildDimbreathOfficialTables(revisionDir, revision, {
        cht: sharedTextMapCHT,
        chs: sharedTextMapCHS,
      });

      const required = [
        'ExcelOutput/MonsterConfig.json',
        'ExcelOutput/MonsterTemplateConfig.json',
        'ExcelOutput/MonsterSkillConfig.json',
      ].map((relative) => path.join(revisionDir, relative));
      if (required.every(existsSync) && existsSync(textMapCHSPath)) {
        enemySkillsDatabase = buildEnemySkillsDatabase({
          monsterConfig: readDimbreathJson(required[0]) as any,
          monsterTemplateConfig: readDimbreathJson(required[1]) as any,
          monsterSkillConfig: readDimbreathJson(required[2]) as any,
          textMapCHS: sharedTextMapCHS,
          textMapCHT: sharedTextMapCHT,
          selectedEnemyIds: Object.keys(enemies),
          aiConfigs: (() => {
            const configs: Record<string, unknown> = {};
            const monsterRows = Object.values(readDimbreathJson(required[0]) as Record<string, any>) as Record<string, any>[];
            const templatesRaw = readDimbreathJson(required[1]) as Record<string, any> | Record<string, any>[];
            const templateRows = Array.isArray(templatesRaw) ? templatesRaw : Object.values(templatesRaw);
            const templates = new Map<string, Record<string, any>>();
            for (const row of templateRows) templates.set(String(row.MonsterTemplateID ?? row.ID ?? ''), row);
            for (const row of monsterRows) {
              const template = templates.get(String(row.MonsterTemplateID ?? '')) ?? {};
              const aiPath = String(row.OverrideAIPath || template.AIPath || '').replace(/^\/+/, '').replace(/\\/g, '/');
              if (!aiPath || !aiPath.startsWith('Config/ConfigAI/')) continue;
              const file = path.join(revisionDir, aiPath);
              if (existsSync(file) && !configs[aiPath]) configs[aiPath] = readDimbreathJson(file);
            }
            return configs;
          })(),
          revision,
        });
        const missingIds = Object.keys(enemies).filter((id) => !enemySkillsDatabase.enemies[id]);
        measures.checks.push({ check: 'enemy skills: raw config linked to generated enemy IDs', value: Object.keys(enemies).length - missingIds.length, of: Object.keys(enemies).length });
        if (missingIds.length) measures.gaps.push(`enemy skill config missing for ${missingIds.length} generated enemy IDs (examples: ${missingIds.slice(0, 8).join(', ')})`);
      } else {
        measures.gaps.push('Dimbreath enemy skill crawl incomplete: MonsterConfig / MonsterSkillConfig / TextMapCHS missing');
      }
    }
  } catch (error) {
    measures.gaps.push(`Dimbreath enemy skill data could not be parsed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
if (enemySkillsDatabase.version === 'not-crawled') {
  measures.gaps.push('Enemy per-skill game config not imported; run npm run crawl:enemy-skills then npm run build:data');
}

// ---------------------------------------------------------------------------------------------
// 6. endgame mode config: Dimbreath stage + MazeBuff tables (MoC / Pure Fiction / Doom / Peak)
// ---------------------------------------------------------------------------------------------
let endgameData: EndgameData = {
  version: 'not-crawled',
  source: { project: 'Dimbreath / TurnBasedGameData', revision: '', url: 'https://gitlab.com/Dimbreath/turnbasedgamedata', license: '' },
  generatedAt: '',
  buffs: [],
  stages: { moc: [], fiction: [], doom: [] },
  peak: { levels: [], groups: [], bosses: [], consts: { mobTurnLimit: 0, bossTurnLimit: 0, hardBossTurnLimit: 0 } },
  invasions: [],
};
if (existsSync(dimbreathManifestPath)) {
  try {
    const revision = (readJson(dimbreathManifestPath) as { revision?: string }).revision;
    if (revision) {
      const revisionDir = path.join(dimbreathRoot, revision);
      const tableNames = [
        'MazeBuff', 'ChallengeMazeConfig', 'ChallengeStoryMazeConfig', 'ChallengeStoryMazeExtra',
        'ChallengeBossMazeConfig', 'ChallengeBossMazeExtra', 'ChallengePeakConfig',
        'ChallengePeakGroupConfig', 'ChallengePeakBossConfig', 'ChallengePeakCommonConst', 'StageInvasionBuff',
      ];
      const required = [...tableNames.map((name) => `ExcelOutput/${name}.json`), 'TextMap/TextMapCHS.json']
        .map((relative) => path.join(revisionDir, relative));
      if (required.every(existsSync)) {
        // Same lossless hash parsing as the enemy skill tables: TextMap references are uint64.
        const readDimbreathJson = (file: string): any => parseJsonPreservingHashIntegers(readFileSync(file, 'utf8'));
        endgameData = buildEndgame({
          mazeBuff: readDimbreathJson(required[0]),
          challengeMazeConfig: readDimbreathJson(required[1]),
          challengeStoryMazeConfig: readDimbreathJson(required[2]),
          challengeStoryMazeExtra: readDimbreathJson(required[3]),
          challengeBossMazeConfig: readDimbreathJson(required[4]),
          challengeBossMazeExtra: readDimbreathJson(required[5]),
          challengePeakConfig: readDimbreathJson(required[6]),
          challengePeakGroupConfig: readDimbreathJson(required[7]),
          challengePeakBossConfig: readDimbreathJson(required[8]),
          challengePeakCommonConst: readDimbreathJson(required[9]),
          stageInvasionBuff: readDimbreathJson(required[10]),
          textMapCHS: readDimbreathJson(required[11]) as Record<string, unknown>,
          revision,
        });
      } else {
        measures.gaps.push('Dimbreath endgame crawl incomplete: run npm run crawl:endgame');
      }
    }
  } catch (error) {
    measures.gaps.push(`Dimbreath endgame tables could not be parsed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
if (endgameData.version === 'not-crawled') {
  measures.gaps.push('Endgame mode config tables not imported; run npm run crawl:endgame then npm run build:data');
}

// ---------------------------------------------------------------------------------------------
// 5. scenario (endgame mode) metadata from the nanoka config tables
// ---------------------------------------------------------------------------------------------
const modes: JsonObj = {};
for (const [key, file] of [['moc', 'maze.json'], ['fiction', 'maze_extra.json'], ['doom', 'maze_boss.json'], ['peak', 'maze_peak.json']] as const) {
  const raw = readJson(path.join(nk, file));
  modes[key] = Object.values<any>(raw).map((m) => ({ id: String(m.id), name: m.zh ?? '', nameEn: m.en ?? '', begin: m.begin ?? '', end: m.end ?? '' })).sort((a, b) => Number(a.id) - Number(b.id));
}

// Enrich characters & light cones with Dimbreath ExcelOutput official data & field-level provenance
const characterFieldSources: Record<string, 'dimbreath_excel' | 'miyoushe_official' | 'starrailres'> = {};
const lightConeFieldSources: Record<string, 'dimbreath_excel' | 'starrailres' | 'manual_override'> = {};
for (const [id, char] of Object.entries<any>(characters)) {
  const inDimbreath = officialDimbreath.avatarIds.has(id);
  const source: 'dimbreath_excel' | 'miyoushe_official' | 'starrailres' = inDimbreath
    ? 'dimbreath_excel'
    : char.hasMiyousheData
      ? 'miyoushe_official'
      : 'starrailres';
  characterFieldSources[id] = source;
  char.dataSource = source;
  // Prefer full-precision Dimbreath AvatarSkillConfig ParamList whenever present and non-empty.
  for (const skill of Object.values<any>(char.skills ?? {})) {
    if (!skill?.id) continue;
    const officialParams = officialDimbreath.avatarSkillParams.get(String(skill.id));
    if (officialParams && officialParams.length > 0 && officialParams[0].length > 0) {
      skill.params = officialParams;
      skill.maxLevel = officialParams.length;
    }
  }
  // Skill tables from every source are authored float32 decimals (0.008 → 0.007999999) or doubles with
  // accumulated error (0.027999999999999997); 6 decimal places restores the authored value without
  // leaving float tails (values such as 0.40375 / 1.758125 stay exact).
  for (const table of [char.skills, char.enhanced?.skills]) {
    for (const skill of Object.values<any>(table ?? {})) {
      if (!Array.isArray(skill?.params)) continue;
      skill.params = skill.params.map((row: unknown) =>
        Array.isArray(row) ? row.map((v) => (typeof v === 'number' && v !== 0 && Number.isFinite(v) ? Number(v.toFixed(6)) : v)) : row,
      );
    }
  }
  const special = SPECIAL_ENERGY_GAUGES[id];
  char.energyGauge = special
    ? { kind: 'special', label: special.label, threshold: special.threshold, maxCap: special.maxCap }
    : { kind: 'standard', maxEnergy: char.maxSp };
  const servantId = officialDimbreath.servants.byOwner[id];
  const servant: ServantBuildData | null = servantId ? officialDimbreath.servants.servants[servantId] ?? null : null;
  char.servant = servant;
  char.servantId = servantId ?? null;
}
for (const [id, lc] of Object.entries<any>(lightCones)) {
  const inDimbreath = Boolean(officialDimbreath.promotionCurves.lightCones[id]?.length);
  const source: 'dimbreath_excel' | 'starrailres' | 'manual_override' = MANUAL_LIGHT_CONES[id]
    ? 'manual_override'
    : inDimbreath
      ? 'dimbreath_excel'
      : 'starrailres';
  lightConeFieldSources[id] = source;
  lc.dataSource = source;
}

// ---------------------------------------------------------------------------------------------
// 6. write outputs
// ---------------------------------------------------------------------------------------------
const enemySkillShardBytes = writeEnemySkillShards(enemySkillsDatabase);
const characterDataBytes = writeCharacterData(characters);
const enemyDataBytes = writeEnemyData(enemies);
const sizes = {
  characters: characterDataBytes.indexBytes,
  characterDetailShards: characterDataBytes.detailBytes,
  scenarios: writeJson('scenarios.json', buildScenarios()),
  lightCones: writeJson('lightCones.json', { version: PINNED_DATA_VERSION, lightCones }),
  relicSets: writeJson('relicSets.json', { relicSets, mainAt15, mainBase: Object.fromEntries(Object.entries(MAIN_5).map(([key, [base, inc]]) => [key, { base, inc }])), slots, subRolls }),
  enemies: enemyDataBytes.indexBytes,
  enemyDataShards: enemyDataBytes.detailBytes,
  enemyWiki: writeJson('enemyWiki.json', { enemyWiki }),
  enemySkills: writeJson('enemySkills.json', enemySkillsDatabase),
  enemySkillShards: enemySkillShardBytes,
  enemyTables: writeJson('enemyTables.json', { hardTable, eliteTable }),
  modes: writeJson('modes.json', { modes }),
  endgame: writeJson('endgame.json', endgameData),
  elation: writeJson('elation.json', officialDimbreath.elation),
  servants: writeJson('servants.json', officialDimbreath.servants),
  promotionCurves: writeJson('promotionCurves.json', officialDimbreath.promotionCurves),
  statusMeta: writeJson('statusMeta.json', officialDimbreath.statusMeta),
  monsterExtra: writeJson('monsterExtra.json', officialDimbreath.monsterExtra),
  provenance: writeJson('provenance.json', {
    version: PINNED_DATA_VERSION,
    builtAt: new Date().toISOString(),
    sources: [
      { id: 'mar7th', name: 'Mar-7th/StarRailRes (index_min/cht)', license: 'MIT', manifest: '.cache/raw/mar7th/manifest.json', url: 'https://github.com/Mar-7th/StarRailRes', commit: '03907e798b46f9eb109a1f882055cdf49ce3d374' },
      { id: 'fribbels', name: 'fribbels/hsr-optimizer (src/data/game_data.json)', license: 'MIT', url: 'https://github.com/fribbels/hsr-optimizer', commit: 'd777202f0eaf414736e0886db18d78117f374c77' },
      { id: 'miyoushe', name: '米游社·崩坏：星穹铁道WIKI（开拓者笔记）官方 wiki', license: '© miHoYo / HoYoverse; official wiki text with attribution', manifest: '.cache/raw/miyoushe/manifest.json', url: 'https://bbs.mihoyo.com/sr/wiki/' },
      { id: 'biligame', name: 'wiki.biligame.com/sr（Bilibili 崩坏：星穹铁道 WIKI）', license: '© Bilibili; community wiki with attribution', manifest: '.cache/raw/biligame/manifest.json', url: 'https://wiki.biligame.com/sr/' },
      { id: 'nanoka', name: 'static.nanoka.cc (game config tables, referenced by hsr-trend.cduyzh.top)', license: 'No license stated by the host; game config data © miHoYo / HoYoverse, republished by nanoka.cc', manifest: '.cache/raw/nanoka/nanoka-manifest.json', url: 'https://static.nanoka.cc/manifest.json' },
      { id: 'dimbreath', name: 'Dimbreath/TurnBasedGameData (MonsterConfig, MonsterSkillConfig, TextMap)', license: 'Upstream does not state an explicit data licence; game configuration and localized text © miHoYo / HoYoverse; source attribution retained.', manifest: '.cache/raw/dimbreath/manifest.json', url: 'https://gitlab.com/Dimbreath/turnbasedgamedata' },
      { id: 'hsrtrend', name: 'hsr-trend.cduyzh.top (endgame statistics site; formula reference, no data copied)', url: 'https://hsr-trend.cduyzh.top/trends/fiction' },
    ],
    coverage: {
      characters: Object.keys(characters).length,
      charactersWithMiyoushe: Object.values<any>(characters).filter((c) => c.hasMiyousheData).length,
      lightCones: Object.keys(lightCones).length,
      lightConesWithoutSkillText: lcMissingSkill,
      relicSets: Object.keys(relicSets).length,
      enemies: Object.keys(enemies).length,
      enemiesWithWiki: enemyWikiMatched,
      enemySkillSets: Object.keys(enemySkillsDatabase.enemies).length,
      enemySkillRecords: Object.values<any>(enemySkillsDatabase.enemies).reduce((sum, item) => sum + (item.skills?.length ?? 0), 0),
      enemyAiProfiles: Object.keys(enemySkillsDatabase.aiProfiles).length,
      enemyAiDecisions: Object.values<any>(enemySkillsDatabase.enemies).reduce((sum, item) => sum + (item.aiDecisions?.length ?? 0), 0),
      enemiesWithNativeSkillSequence: Object.values<any>(enemySkillsDatabase.enemies).filter((item) => item.sequenceSkillIds?.length > 0).length,
      servants: Object.keys(officialDimbreath.servants.servants).length,
      elationLevels: Object.keys(officialDimbreath.elation.levelBaseDamage).length,
      characterPromotionCurves: Object.keys(officialDimbreath.promotionCurves.characters).length,
      lightConePromotionCurves: Object.keys(officialDimbreath.promotionCurves.lightCones).length,
      statusMetaEntries: Object.keys(officialDimbreath.statusMeta.statuses).length,
      monsterExtraPhaseTemplates: Object.keys(officialDimbreath.monsterExtra.extraPhases).length,
    },
    fieldSources: {
      characters: characterFieldSources,
      lightCones: lightConeFieldSources,
    },
    gaps: measures.gaps,
  }),
};
console.log('generated sizes (bytes):', JSON.stringify(sizes));
console.log('coverage:', JSON.stringify(JSON.parse(readFileSync(path.join(outDir, 'provenance.json'), 'utf8')).coverage));
console.log('sample character 1102:', JSON.stringify(characters['1102']).slice(0, 1100));
console.log('sample enemy:', JSON.stringify(enemies['501211002']).slice(0, 700));
console.log('enemyWiki names:', Object.keys(enemyWiki).length, JSON.stringify(enemyWiki[Object.keys(enemyWiki)[0]]).slice(0, 500));
console.log('sample mainAt15:', JSON.stringify(mainAt15));
