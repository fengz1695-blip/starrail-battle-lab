/**
 * Normalize Dimbreath's raw MonsterConfig + MonsterSkillConfig tables into a compact,
 * version-pinned enemy skill index. ParamList is preserved verbatim as numeric values;
 * a single ParamList value is only marked as a candidate ratio when the row clearly
 * describes a damaging attack. It is never silently promoted to a confirmed multiplier.
 */
export interface EnemySkillRecord {
  id: string;
  name: string;
  tag: string;
  desc: string;
  typeDesc: string;
  attackType: string;
  damageType: string;
  skillEffect: string;
  triggerKey: string;
  aiCd: number | null;
  aiIcd: number | null;
  phaseList: number[];
  paramList: number[];
  simpleParamList: number[];
  spHitBase: number | null;
  delayRatio: number | null;
  isThreat: boolean;
  extraEffectIds: string[];
  modifierList: unknown[];
  /** A conservative hypothesis, not a guaranteed game formula. */
  directMultiplierCandidate: number | null;
  multiplierEvidence: string;
}

export interface EnemyAIAxisSummary {
  type: string;
  skillName: string;
  initialCd: number | null;
  cd: number | null;
  checkScore: number | null;
  successScore: number | null;
}

export interface EnemyAIDecisionSummary {
  decisionName: string;
  weight: number | null;
  skillNames: string[];
  taskTypes: string[];
  targetSelectors: string[];
  axes: EnemyAIAxisSummary[];
  sequenceBased: boolean;
}

export interface EnemySkillSetRecord {
  id: string;
  name: string;
  skillIds: string[];
  summonIds: string[];
  templateId: string;
  aiPath: string;
  aiSkillSequence: unknown[];
  overrideAiSkillSequence: unknown[];
  /** Skill IDs decoded from the template/enemy AISkillSequence hash-value pairs. */
  sequenceSkillIds: string[];
  monsterStrategy: unknown[];
  overrideSkillParams: unknown[];
  dynamicValues: unknown[];
  customValues: unknown[];
  customValueTags: string[];
  aiDecisions: EnemyAIDecisionSummary[];
  skills: EnemySkillRecord[];
}

export interface EnemySkillsDatabase {
  version: string;
  source: string;
  generatedAt: string;
  enemies: Record<string, EnemySkillSetRecord>;
  aiProfiles: Record<string, unknown>;
}

type JsonObject = Record<string, unknown>;
type TableInput = Record<string, unknown> | unknown[];

function tableEntries(input: TableInput, idField: string): [string, unknown][] {
  if (Array.isArray(input)) {
    return input.map((value, index): [string, unknown] => {
      const row = object(value);
      return [String(row[idField] ?? row.ID ?? index), value];
    });
  }
  return Object.entries(input);
}

function object(value: unknown): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
}

function textHash(value: unknown, textMap: Record<string, unknown>): string {
  if (typeof value === 'string') return value;
  const data = object(value);
  const hash = data.Hash ?? data.hash ?? data.Value ?? data.value;
  if (hash == null) return '';
  const mapped = textMap[String(hash)];
  if (typeof mapped === 'string') return mapped;
  if (mapped && typeof mapped === 'object') {
    const nested = object(mapped);
    return String(nested.Text ?? nested.text ?? '');
  }
  return '';
}

function numberValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const nested = object(value);
  const candidate = nested.Value ?? nested.value;
  return typeof candidate === 'number' && Number.isFinite(candidate) ? candidate : null;
}

function numberList(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.map(numberValue).filter((n): n is number => n !== null);
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    if (typeof item === 'string' || typeof item === 'number') return String(item);
    const nested = object(item);
    const candidate = nested.Value ?? nested.value ?? nested.Name ?? nested.name;
    return typeof candidate === 'string' || typeof candidate === 'number' ? String(candidate) : '';
  }).filter(Boolean);
}

/** AISkillSequence uses opaque hashed keys whose values are MonsterSkillConfig IDs. */
function skillSequenceIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item === 'number' || (typeof item === 'string' && /^\d+$/.test(item))) {
      ids.push(String(item));
      continue;
    }
    const entry = object(item);
    for (const candidate of Object.values(entry)) {
      if (typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate > 0) ids.push(String(candidate));
      else if (typeof candidate === 'string' && /^\d+$/.test(candidate)) ids.push(candidate);
    }
  }
  return ids;
}

function walkObjects(value: unknown, visit: (entry: JsonObject) => void): void {
  if (Array.isArray(value)) {
    for (const item of value) walkObjects(item, visit);
    return;
  }
  if (!value || typeof value !== 'object') return;
  const entry = value as JsonObject;
  visit(entry);
  for (const child of Object.values(entry)) walkObjects(child, visit);
}

function typeName(value: unknown): string {
  return String(value ?? '').split('.').pop() ?? '';
}

function summarizeAiDecisions(aiConfig: JsonObject): EnemyAIDecisionSummary[] {
  const decisions = Array.isArray(aiConfig.DecisionList) ? aiConfig.DecisionList : [];
  return decisions.map((value) => {
    const decision = object(value);
    const nodes: JsonObject[] = [];
    walkObjects(decision.RootTask, (entry) => nodes.push(entry));
    const axes = (Array.isArray(decision.ConsiderAxisList) ? decision.ConsiderAxisList : []).map((axisValue) => {
      const axis = object(axisValue);
      return {
        type: typeName(axis.$type),
        skillName: String(axis.SkillName ?? ''),
        initialCd: numberValue(axis.InitialCD),
        cd: numberValue(axis.CD),
        checkScore: numberValue(axis.CheckScore),
        successScore: numberValue(axis.SuccessScore),
      };
    });
    const skillNames = [...new Set(nodes.map((node) => String(node.SkillName ?? '')).filter(Boolean))];
    const taskTypes = [...new Set(nodes.map((node) => typeName(node.$type)).filter(Boolean))];
    const targetSelectors = [...new Set(nodes.map((node) => typeName(node.$type)).filter((name) => name.endsWith('Selector')))];
    return {
      decisionName: String(decision.DecisionName ?? '未命名决策'),
      weight: numberValue(decision.Weight),
      skillNames,
      taskTypes,
      targetSelectors,
      axes,
      sequenceBased: taskTypes.includes('UseSequencedSkill') || axes.some((axis) => axis.type === 'ChoseSequencedSkillAxis'),
    };
  });
}

function rowId(row: JsonObject, fallback: string): string {
  return String(row.MonsterID ?? row.SkillID ?? row.ID ?? fallback);
}

const DAMAGE_WORDS = /(造成.{0,12}(伤害|物理|火|冰|雷|风|量子|虚数)|伤害.{0,8}(目标|敌方|我方)|deal.{0,18}damage|DMG)/i;
const DAMAGE_TYPES = new Set(['Physical', 'Fire', 'Ice', 'Thunder', 'Lightning', 'Wind', 'Quantum', 'Imaginary']);

function normalizeSkill(id: string, row: JsonObject, textCHS: Record<string, unknown>, textCHT: Record<string, unknown>): EnemySkillRecord {
  const name = textHash(row.SkillName, textCHS) || textHash(row.SkillName, textCHT);
  const tag = textHash(row.SkillTag, textCHS) || textHash(row.SkillTag, textCHT);
  const desc = textHash(row.SkillDesc, textCHS) || textHash(row.SkillDesc, textCHT);
  const typeDesc = textHash(row.SkillTypeDesc, textCHS) || textHash(row.SkillTypeDesc, textCHT);
  const paramList = numberList(row.ParamList);
  const attackType = String(row.AttackType ?? '');
  const damageType = String(row.DamageType ?? row.StanceDamageType ?? '');
  const skillEffect = String(row.SkillEffect ?? '');
  const isAttack = DAMAGE_TYPES.has(damageType) && attackType !== '' && !/Passive|Talent/i.test(attackType)
    && !/Passive|天赋|强化|被动/.test(tag) && DAMAGE_WORDS.test(desc);
  const singleCandidate = isAttack && paramList.length === 1 && paramList[0] > 0 ? paramList[0] : null;
  return {
    id,
    name,
    tag,
    desc,
    typeDesc,
    attackType,
    damageType,
    skillEffect,
    triggerKey: String(row.SkillTriggerKey ?? ''),
    aiCd: numberValue(row.AI_CD),
    aiIcd: numberValue(row.AI_ICD),
    phaseList: numberList(row.PhaseList),
    paramList,
    simpleParamList: numberList(row.SimpleParamList),
    spHitBase: numberValue(row.SPHitBase ?? row.StanceDamageDisplay),
    delayRatio: numberValue(row.DelayRatio),
    isThreat: row.IsThreat === true,
    extraEffectIds: stringList(row.ExtraEffectIDList),
    modifierList: Array.isArray(row.ModifierList) ? row.ModifierList : [],
    directMultiplierCandidate: singleCandidate,
    multiplierEvidence: singleCandidate === null
      ? '未确认：保留原始 ParamList，不将多参数或非伤害参数当作倍率。'
      : '候选值：单参数、具伤害描述及伤害属性；仍需对照实战/技能公式确认。',
  };
}

export function buildEnemySkillsDatabase(args: {
  monsterConfig: TableInput;
  monsterSkillConfig: TableInput;
  textMapCHS?: Record<string, unknown>;
  textMapCHT?: Record<string, unknown>;
  monsterTemplateConfig?: TableInput;
  aiConfigs?: Record<string, unknown>;
  /** Optional runtime enemy subset; omitted to build every enemy in the raw source. */
  selectedEnemyIds?: string[];
  revision: string;
}): EnemySkillsDatabase {
  const textCHS = args.textMapCHS ?? {};
  const textCHT = args.textMapCHT ?? {};
  const skillsById = new Map<string, EnemySkillRecord>();
  for (const [key, value] of tableEntries(args.monsterSkillConfig, 'SkillID')) {
    const row = object(value);
    const id = String(row.SkillID ?? key);
    skillsById.set(id, normalizeSkill(id, row, textCHS, textCHT));
  }

  const enemies: Record<string, EnemySkillSetRecord> = {};
  const templates = args.monsterTemplateConfig ?? {};
  const templatesById = new Map<string, JsonObject>();
  for (const [key, value] of tableEntries(templates, 'MonsterTemplateID')) {
    const row = object(value);
    const templateId = String(row.MonsterTemplateID ?? row.ID ?? key);
    templatesById.set(templateId, row);
  }
  const aiProfiles: Record<string, unknown> = {};
  const selectedIds = args.selectedEnemyIds === undefined ? null : new Set(args.selectedEnemyIds);
  for (const [key, value] of tableEntries(args.monsterConfig, 'MonsterID')) {
    const row = object(value);
    const id = rowId(row, key);
    if (selectedIds && !selectedIds.has(id)) continue;
    const skillIds = stringList(row.SkillList);
    const attached = skillIds.map((skillId) => skillsById.get(skillId)).filter((skill): skill is EnemySkillRecord => Boolean(skill));
    const templateId = String(row.MonsterTemplateID ?? '');
    const template = templatesById.get(templateId) ?? object(Array.isArray(templates) ? undefined : templates[templateId]);
    const overrideAiPath = String(row.OverrideAIPath ?? '');
    const aiPath = (overrideAiPath || String(template.AIPath ?? '')).replace(/^\/+/, '').replace(/\\/g, '/');
    const aiConfig = object((args.aiConfigs ?? {})[aiPath]);
    if (aiPath && Object.keys(aiConfig).length) aiProfiles[aiPath] = aiConfig;
    const overrideSequence = Array.isArray(row.OverrideAISkillSequence) ? row.OverrideAISkillSequence : [];
    const templateSequence = Array.isArray(template.AISkillSequence) ? template.AISkillSequence : [];
    const sequenceSource = overrideSequence.length > 0 ? overrideSequence : templateSequence;
    // Only execute sequence IDs that are also linked to this specific MonsterConfig row.
    // Some templates are shared by many variants with different per-monster skill IDs.
    const sequenceIds = skillSequenceIds(sequenceSource).filter((skillId) => skillIds.includes(skillId));
    enemies[id] = {
      id,
      name: textHash(row.MonsterName ?? row.Name, textCHS) || textHash(row.MonsterName ?? row.Name, textCHT),
      skillIds,
      summonIds: stringList(row.SummonIDList),
      templateId,
      aiPath,
      aiSkillSequence: Array.isArray(template.AISkillSequence) ? template.AISkillSequence : [],
      overrideAiSkillSequence: overrideSequence,
      sequenceSkillIds: sequenceIds,
      monsterStrategy: Array.isArray(row.MonsterStrategy) ? row.MonsterStrategy : (Array.isArray(template.MonsterStrategy) ? template.MonsterStrategy : []),
      overrideSkillParams: Array.isArray(row.OverrideSkillParams) ? row.OverrideSkillParams : [],
      dynamicValues: Array.isArray(row.DynamicValues) ? row.DynamicValues : [],
      customValues: Array.isArray(row.CustomValues) ? row.CustomValues : [],
      customValueTags: stringList(row.CustomValueTags),
      aiDecisions: summarizeAiDecisions(aiConfig),
      skills: attached,
    };
  }

  return {
    version: args.revision,
    source: 'Dimbreath/TurnBasedGameData (ExcelOutput/MonsterConfig.json, MonsterSkillConfig.json, TextMapCHS/CHT.json)',
    generatedAt: new Date().toISOString(),
    enemies,
    aiProfiles,
  };
}
