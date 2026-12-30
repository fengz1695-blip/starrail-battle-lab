/**
 * Build structured runtime tables from Dimbreath's official ExcelOutput JSON files:
 *   - elation.json: ElationBasicLevelDamage (Lv1–100), ElationBattleConstCommon, ElationSkill priorities, ElationBattleModifiedAvatar
 *   - servants.json (+ characterDetailShards enrichment): AvatarServantConfig + AvatarServantSkillConfig
 *   - promotionCurves.json: AvatarPromotionConfig + EquipmentPromotionConfig (1–80 ascension curves)
 *   - statusMeta.json: StatusConfig + MonsterStatusConfig (StatusType + CanDispel metadata)
 *   - monsterExtra.json: MonsterAtlasExtraPhase(s) + MonsterUniqueConfig
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseJsonPreservingHashIntegers } from '../lib/lossless-json.ts';
import { PINNED_DATA_VERSION } from '../lib/version.ts';

type JsonObj = Record<string, any>;

const ELEMENT_MAP: Record<string, string> = {
  Physical: 'Physical',
  Fire: 'Fire',
  Ice: 'Ice',
  Lightning: 'Lightning',
  Thunder: 'Lightning',
  Wind: 'Wind',
  Quantum: 'Quantum',
  Imaginary: 'Imaginary',
};

function numValue(v: unknown, fallback = 0): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : fallback;
  if (v && typeof v === 'object' && 'Value' in v) {
    const n = Number((v as { Value: unknown }).Value);
    return Number.isFinite(n) ? n : fallback;
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Skill parameters are stored as 32-bit floats (e.g. 0.004 → 0.0039999997, 0.008 → 0.007999999).
 * Six decimal places restores every authored table value (including halves like 0.40375 and
 * 1.758125) without leaving float32 tails such as 0.007999999.
 */
function paramValue(v: unknown): number {
  const n = numValue(v);
  return n === 0 ? 0 : Number(n.toFixed(6));
}

function hashKey(v: unknown): string | null {
  if (!v || typeof v !== 'object') return null;
  const h = (v as { Hash?: unknown }).Hash;
  if (h === undefined || h === null) return null;
  return String(h);
}

function resolveText(v: unknown, textMapCHT: Record<string, unknown>, textMapCHS: Record<string, unknown>): string {
  const key = hashKey(v);
  if (!key) return '';
  const cht = textMapCHT[key];
  if (typeof cht === 'string' && cht.length > 0) return cht;
  const chs = textMapCHS[key];
  if (typeof chs === 'string' && chs.length > 0) return chs;
  return '';
}

export interface ServantSkillBuildData {
  id: string;
  name: string;
  tag: string;
  typeDesc: string;
  desc: string;
  category: string;
  triggerKey: string;
  attackType: string;
  skillEffect: string;
  damageType: string | null;
  toughnessDisplay: number;
  /** Display-unit toughness list (raw ShowStanceList divided by 3). */
  showStanceList: number[];
  energyGain: number;
  spNeed: number;
  maxLevel: number;
  params: number[][];
}

export interface ServantBuildData {
  servantId: string;
  ownerIds: string[];
  name: string;
  aggro: number;
  hpInherit: { baseRef: string; inheritRef: string; skillId: string | null };
  speedInherit: { baseRef: string; inheritRef: string; skillId: string | null };
  skillIds: string[];
  skills: Record<string, ServantSkillBuildData>;
}

/** Compact tuple: [promotion, maxLevel, hpBase, hpAdd, atkBase, atkAdd, defBase, defAdd, spdBase, critRate, critDmg, aggro] */
export type CharacterPromotionTuple = [
  number, number, number, number, number, number, number, number, number, number, number, number,
];

/** Compact tuple: [promotion, maxLevel, hpBase, hpAdd, atkBase, atkAdd, defBase, defAdd] */
export type LightConePromotionTuple = [
  number, number, number, number, number, number, number, number,
];

export interface StatusMetaEntry {
  id: string;
  modifier: string;
  name: string;
  type: 'Buff' | 'Debuff' | 'Other';
  canDispel: boolean;
  sourceTable: 'avatar' | 'monster';
}

export interface ElationModifiedAvatarEntry {
  id: number;
  specialAvatarId: string;
  giftName: string;
  tag: string;
  energyCollectionDesc: string;
  energyCollectionParams: number[];
  beSkillDesc: string;
  beSkillParams: number[];
  modifiedSkillDesc: string;
  modifiedSkillParams: number[];
}

export interface ElationBuildData {
  version: string;
  revision: string;
  levelBaseDamage: Record<string, number>;
  consts: Record<string, number | string>;
  skillPriorities: Record<string, number>;
  modifiedAvatars: ElationModifiedAvatarEntry[];
}

export interface MonsterExtraPhaseEntry {
  templateGroupId: string;
  phaseId: number;
  weaknesses: string[];
  debuffResist: Record<string, number>;
  damageTypeResistance: Record<string, number>;
}

export interface MonsterUniqueBuildEntry {
  monsterId: string;
  templateId: string;
  name: string;
  eliteGroup: number;
  hardLevelGroup: number;
  weaknesses: string[];
  summonIds: string[];
  skillIds: string[];
  overrideAiPath: string;
}

export interface DimbreathOfficialBuildResult {
  loaded: boolean;
  revision: string;
  avatarIds: Set<string>;
  avatarSkillParams: Map<string, number[][]>;
  elation: ElationBuildData;
  servants: {
    version: string;
    revision: string;
    servants: Record<string, ServantBuildData>;
    byOwner: Record<string, string>;
  };
  promotionCurves: {
    version: string;
    revision: string;
    characters: Record<string, CharacterPromotionTuple[]>;
    lightCones: Record<string, LightConePromotionTuple[]>;
  };
  statusMeta: {
    version: string;
    revision: string;
    statuses: Record<string, StatusMetaEntry>;
    byModifier: Record<string, string>;
  };
  monsterExtra: {
    version: string;
    revision: string;
    extraPhases: Record<string, MonsterExtraPhaseEntry[]>;
    uniqueMonsters: Record<string, MonsterUniqueBuildEntry>;
  };
}

export function emptyDimbreathOfficialBuildResult(): DimbreathOfficialBuildResult {
  return {
    loaded: false,
    revision: '',
    avatarIds: new Set(),
    avatarSkillParams: new Map(),
    elation: {
      version: PINNED_DATA_VERSION,
      revision: '',
      levelBaseDamage: {},
      consts: {},
      skillPriorities: {},
      modifiedAvatars: [],
    },
    servants: { version: PINNED_DATA_VERSION, revision: '', servants: {}, byOwner: {} },
    promotionCurves: { version: PINNED_DATA_VERSION, revision: '', characters: {}, lightCones: {} },
    statusMeta: { version: PINNED_DATA_VERSION, revision: '', statuses: {}, byModifier: {} },
    monsterExtra: { version: PINNED_DATA_VERSION, revision: '', extraPhases: {}, uniqueMonsters: {} },
  };
}

export function buildDimbreathOfficialTables(
  revisionDir: string,
  revision: string,
  sharedTextMaps?: { cht?: Record<string, unknown>; chs?: Record<string, unknown> },
): DimbreathOfficialBuildResult {
  const out = emptyDimbreathOfficialBuildResult();
  out.revision = revision;
  out.elation.revision = revision;
  out.servants.revision = revision;
  out.promotionCurves.revision = revision;
  out.statusMeta.revision = revision;
  out.monsterExtra.revision = revision;

  const readLossless = (relative: string): any => {
    const full = path.join(revisionDir, relative);
    if (!existsSync(full)) return null;
    return parseJsonPreservingHashIntegers(readFileSync(full, 'utf8'));
  };

  const textMapCHS: Record<string, unknown> = sharedTextMaps?.chs ?? readLossless('TextMap/TextMapCHS.json') ?? {};
  const textMapCHT: Record<string, unknown> = sharedTextMaps?.cht ?? readLossless('TextMap/TextMapCHT.json') ?? {};

  // 1. AvatarConfig & AvatarSkillConfig (full-precision ParamList)
  const avatarRows = readLossless('ExcelOutput/AvatarConfig.json');
  if (Array.isArray(avatarRows)) {
    for (const row of avatarRows) {
      if (row?.AvatarID != null) out.avatarIds.add(String(row.AvatarID));
    }
  }
  const avatarSkillRows = readLossless('ExcelOutput/AvatarSkillConfig.json');
  if (Array.isArray(avatarSkillRows)) {
    const bySkill = new Map<string, JsonObj[]>();
    for (const row of avatarSkillRows) {
      const sid = String(row?.SkillID ?? '');
      if (!sid) continue;
      const list = bySkill.get(sid) ?? [];
      list.push(row);
      bySkill.set(sid, list);
    }
    for (const [sid, rows] of bySkill.entries()) {
      rows.sort((a, b) => Number(a.Level ?? 0) - Number(b.Level ?? 0));
      const params = rows.map((r) => ((r.ParamList ?? []) as unknown[]).map((p) => paramValue(p)));
      if (params.some((row) => row.length > 0)) {
        out.avatarSkillParams.set(sid, params);
      }
    }
  }

  // 2. Elation tables
  const elationLevelRows = readLossless('ExcelOutput/ElationBasicLevelDamage.json');
  if (Array.isArray(elationLevelRows)) {
    for (const row of elationLevelRows) {
      const lv = Number(row?.Level ?? 0);
      if (lv > 0) out.elation.levelBaseDamage[String(lv)] = Math.round(numValue(row.ElationBasicLevelDamage) * 1e6) / 1e6;
    }
  }
  const elationConstRows = readLossless('ExcelOutput/ElationBattleConstCommon.json');
  if (Array.isArray(elationConstRows)) {
    for (const row of elationConstRows) {
      const name = String(row?.ConstValueName ?? '');
      if (!name) continue;
      const valObj = row?.Value ?? {};
      if (typeof valObj.IntValue === 'number') out.elation.consts[name] = valObj.IntValue;
      else if (typeof valObj.FloatValue === 'number') out.elation.consts[name] = valObj.FloatValue;
      else if (typeof valObj.StringValue === 'string') out.elation.consts[name] = valObj.StringValue;
    }
  }
  const elationSkillRows = readLossless('ExcelOutput/ElationSkill.json');
  if (Array.isArray(elationSkillRows)) {
    for (const row of elationSkillRows) {
      const id = String(row?.ElationSkillID ?? '');
      if (!id) continue;
      out.elation.skillPriorities[id] = typeof row.PriorityValue === 'number' ? row.PriorityValue : 0;
    }
  }
  const elationModRows = readLossless('ExcelOutput/ElationBattleModifiedAvatar.json');
  if (Array.isArray(elationModRows)) {
    for (const row of elationModRows) {
      out.elation.modifiedAvatars.push({
        id: Number(row?.ID ?? 0),
        specialAvatarId: String(row?.SpecialAvatarID ?? ''),
        giftName: resolveText(row?.GiftName, textMapCHT, textMapCHS),
        tag: resolveText(row?.Tag, textMapCHT, textMapCHS),
        energyCollectionDesc: resolveText(row?.EnergyCollection, textMapCHT, textMapCHS),
        energyCollectionParams: ((row?.ParamList_EnergyCollection ?? []) as unknown[]).map((p) => paramValue(p)),
        beSkillDesc: resolveText(row?.BESkill, textMapCHT, textMapCHS),
        beSkillParams: ((row?.ParamList_BESkill ?? []) as unknown[]).map((p) => paramValue(p)),
        modifiedSkillDesc: resolveText(row?.ModifiedSkill, textMapCHT, textMapCHS),
        modifiedSkillParams: ((row?.ParamList_ModifiedSkill ?? []) as unknown[]).map((p) => paramValue(p)),
      });
    }
  }

  // 3. Memosprites (AvatarServantConfig + AvatarServantSkillConfig)
  const servantRows = readLossless('ExcelOutput/AvatarServantConfig.json');
  const servantSkillRows = readLossless('ExcelOutput/AvatarServantSkillConfig.json');
  const servantSkillsById = new Map<string, JsonObj[]>();
  if (Array.isArray(servantSkillRows)) {
    for (const row of servantSkillRows) {
      const sid = String(row?.SkillID ?? '');
      if (!sid) continue;
      const list = servantSkillsById.get(sid) ?? [];
      list.push(row);
      servantSkillsById.set(sid, list);
    }
  }
  if (Array.isArray(servantRows)) {
    for (const row of servantRows) {
      const servantId = String(row?.ServantID ?? '');
      if (!servantId) continue;
      const baseOwner = String(Number(servantId) - 10000);
      // Remembrance Trailblazer servant 18007 belongs to both 8007 (Caelus) and 8008 (Stelle).
      const ownerIds = baseOwner === '8007' ? ['8007', '8008'] : [baseOwner];
      const skillIds = ((row?.SkillIDList ?? []) as unknown[]).map((x) => String(x));
      const skills: Record<string, ServantSkillBuildData> = {};
      for (const sid of skillIds) {
        const sRows = servantSkillsById.get(sid);
        if (!sRows?.length) continue;
        sRows.sort((a, b) => Number(a.Level ?? 0) - Number(b.Level ?? 0));
        const first = sRows[0];
        const rawStance = ((first.ShowStanceList ?? []) as unknown[]).map((v) => Math.round((numValue(v) / 3) * 100) / 100);
        const dmgTypeRaw = String(first.StanceDamageType ?? '');
        skills[sid] = {
          id: sid,
          name: resolveText(first.SkillName, textMapCHT, textMapCHS),
          tag: resolveText(first.SkillTag, textMapCHT, textMapCHS),
          typeDesc: resolveText(first.SkillTypeDesc, textMapCHT, textMapCHS),
          desc: resolveText(first.SkillDesc, textMapCHT, textMapCHS),
          category: String(first.SkillCategory ?? 'Servant'),
          triggerKey: String(first.SkillTriggerKey ?? ''),
          attackType: String(first.AttackType ?? 'Servant'),
          skillEffect: String(first.SkillEffect ?? ''),
          damageType: ELEMENT_MAP[dmgTypeRaw] ?? null,
          toughnessDisplay: Number(first.StanceDamageDisplay ?? rawStance[0] ?? 0),
          showStanceList: rawStance,
          energyGain: numValue(first.SPBase, 0),
          spNeed: numValue(first.BPNeed, 0),
          maxLevel: Number(first.MaxLevel ?? sRows.length),
          params: sRows.map((r) => ((r.ParamList ?? []) as unknown[]).map((p) => paramValue(p))),
        };
      }
      const entry: ServantBuildData = {
        servantId,
        ownerIds,
        name: resolveText(row.ServantName, textMapCHT, textMapCHS),
        aggro: numValue(row.Aggro, 100),
        hpInherit: {
          baseRef: String(row.HPBase ?? '0'),
          inheritRef: String(row.HPInherit ?? '0'),
          skillId: row.HPSkill != null ? String(row.HPSkill) : null,
        },
        speedInherit: {
          baseRef: String(row.SpeedBase ?? '0'),
          inheritRef: String(row.SpeedInherit ?? '0'),
          skillId: row.SpeedSkill != null ? String(row.SpeedSkill) : null,
        },
        skillIds,
        skills,
      };
      out.servants.servants[servantId] = entry;
      for (const oid of ownerIds) out.servants.byOwner[oid] = servantId;
    }
  }

  // 4. Promotion curves (AvatarPromotionConfig + EquipmentPromotionConfig)
  const avatarPromoRows = readLossless('ExcelOutput/AvatarPromotionConfig.json');
  if (Array.isArray(avatarPromoRows)) {
    for (const row of avatarPromoRows) {
      const id = String(row?.AvatarID ?? '');
      if (!id) continue;
      const list = out.promotionCurves.characters[id] ?? (out.promotionCurves.characters[id] = []);
      list.push([
        Number(row.Promotion ?? 0),
        Number(row.MaxLevel ?? 20),
        Math.round(numValue(row.HPBase) * 1e6) / 1e6,
        Math.round(numValue(row.HPAdd) * 1e6) / 1e6,
        Math.round(numValue(row.AttackBase) * 1e6) / 1e6,
        Math.round(numValue(row.AttackAdd) * 1e6) / 1e6,
        Math.round(numValue(row.DefenceBase) * 1e6) / 1e6,
        Math.round(numValue(row.DefenceAdd) * 1e6) / 1e6,
        Math.round(numValue(row.SpeedBase) * 1e6) / 1e6,
        Math.round(numValue(row.CriticalChance) * 1e6) / 1e6,
        Math.round(numValue(row.CriticalDamage) * 1e6) / 1e6,
        numValue(row.BaseAggro, 100),
      ]);
    }
    for (const list of Object.values(out.promotionCurves.characters)) {
      list.sort((a, b) => a[0] - b[0]);
    }
  }
  const equipPromoRows = readLossless('ExcelOutput/EquipmentPromotionConfig.json');
  if (Array.isArray(equipPromoRows)) {
    for (const row of equipPromoRows) {
      const id = String(row?.EquipmentID ?? '');
      if (!id) continue;
      const list = out.promotionCurves.lightCones[id] ?? (out.promotionCurves.lightCones[id] = []);
      list.push([
        Number(row.Promotion ?? 0),
        Number(row.MaxLevel ?? 20),
        Math.round(numValue(row.BaseHP) * 1e6) / 1e6,
        Math.round(numValue(row.BaseHPAdd) * 1e6) / 1e6,
        Math.round(numValue(row.BaseAttack) * 1e6) / 1e6,
        Math.round(numValue(row.BaseAttackAdd) * 1e6) / 1e6,
        Math.round(numValue(row.BaseDefence) * 1e6) / 1e6,
        Math.round(numValue(row.BaseDefenceAdd) * 1e6) / 1e6,
      ]);
    }
    for (const list of Object.values(out.promotionCurves.lightCones)) {
      list.sort((a, b) => a[0] - b[0]);
    }
  }

  // 5. Status metadata (StatusConfig + MonsterStatusConfig)
  const ingestStatuses = (rows: unknown, sourceTable: 'avatar' | 'monster'): void => {
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      const id = String(row?.StatusID ?? '');
      if (!id) continue;
      const modifier = String(row?.ModifierName ?? '');
      const rawType = String(row?.StatusType ?? 'Other');
      const type: 'Buff' | 'Debuff' | 'Other' = rawType === 'Buff' || rawType === 'Debuff' ? rawType : 'Other';
      const canDispel = Boolean(row?.CanDispel);
      const name = resolveText(row?.StatusName, textMapCHT, textMapCHS);
      out.statusMeta.statuses[id] = { id, modifier, name, type, canDispel, sourceTable };
      if (modifier && !out.statusMeta.byModifier[modifier]) out.statusMeta.byModifier[modifier] = id;
    }
  };
  ingestStatuses(readLossless('ExcelOutput/StatusConfig.json'), 'avatar');
  ingestStatuses(readLossless('ExcelOutput/MonsterStatusConfig.json'), 'monster');

  // 6. Monster extra phase resistances/weaknesses & MonsterUniqueConfig
  for (const table of ['ExcelOutput/MonsterAtlasExtraPhase.json', 'ExcelOutput/MonsterAtlasExtraPhases.json']) {
    const rows = readLossless(table);
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const groupId = String(row?.TemplateGroupID ?? '');
      if (!groupId) continue;
      const phaseId = Number(row?.PhaseID ?? 1);
      const list = out.monsterExtra.extraPhases[groupId] ?? (out.monsterExtra.extraPhases[groupId] = []);
      if (list.some((e) => e.phaseId === phaseId)) continue;
      const debuffResist: Record<string, number> = {};
      for (const d of (row?.DebuffResist ?? []) as JsonObj[]) {
        if (d?.Key) debuffResist[String(d.Key)] = numValue(d.Value);
      }
      const damageTypeResistance: Record<string, number> = {};
      for (const d of (row?.DamageTypeResistance ?? []) as JsonObj[]) {
        const el = ELEMENT_MAP[String(d?.DamageType ?? '')];
        if (el) damageTypeResistance[el] = numValue(d.Value);
      }
      list.push({
        templateGroupId: groupId,
        phaseId,
        weaknesses: ((row?.StanceWeakList ?? []) as unknown[]).map((w) => ELEMENT_MAP[String(w)] ?? String(w)),
        debuffResist,
        damageTypeResistance,
      });
    }
  }
  const uniqueRows = readLossless('ExcelOutput/MonsterUniqueConfig.json');
  if (Array.isArray(uniqueRows)) {
    for (const row of uniqueRows) {
      const mid = String(row?.MonsterID ?? '');
      if (!mid) continue;
      out.monsterExtra.uniqueMonsters[mid] = {
        monsterId: mid,
        templateId: String(row?.MonsterTemplateID ?? ''),
        name: resolveText(row?.MonsterName, textMapCHT, textMapCHS),
        eliteGroup: Number(row?.EliteGroup ?? 1),
        hardLevelGroup: Number(row?.HardLevelGroup ?? 1),
        weaknesses: ((row?.StanceWeakList ?? []) as unknown[]).map((w) => ELEMENT_MAP[String(w)] ?? String(w)),
        summonIds: ((row?.SummonIDList ?? []) as unknown[]).map((x) => String(x)),
        skillIds: ((row?.SkillList ?? []) as unknown[]).map((x) => String(x)),
        overrideAiPath: String(row?.OverrideAIPath ?? ''),
      };
    }
  }

  out.loaded = out.avatarIds.size > 0 || Object.keys(out.elation.levelBaseDamage).length > 0;
  return out;
}
