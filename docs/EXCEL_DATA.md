# Character, light-cone, relic, monster and mode configuration data (Dimbreath ExcelOutput)

## What the crawler imports

`npm run crawl:dimbreath-excel` downloads the character, light-cone, relic, supplementary battle
and status tables from the pinned revision of Dimbreath's `TurnBasedGameData` repository on
GitLab (<https://gitlab.com/Dimbreath/turnbasedgamedata>), plus the two TextMap files the tables'
`{ "Hash": <uint64> }` text fields resolve against. This is the same `ExcelOutput` data that
Honkai: Star Rail server emulators (DanhengServer, LunarCore) load; those servers do not ship
any game data of their own.

Characters (95 avatar rows, 10 enhanced rows in the 4.8 snapshot):

- `ExcelOutput/AvatarConfig.json` (95 rows): roster row per avatar — `AvatarID`, rarity,
  `DamageType`, `AvatarBaseType` (path), `SPNeed`, `SkillList`, `RankIDList`, `MaxRank`, `MaxPromotion`.
- `ExcelOutput/AvatarPromotionConfig.json` (665): ascension steps — `HPBase`/`HPAdd`,
  `AttackBase`/`AttackAdd`, `DefenceBase`/`DefenceAdd`, `SpeedBase`, `CriticalChance`,
  `CriticalDamage`, `BaseAggro`.
- `ExcelOutput/AvatarSkillConfig.json` (7,131): one row per skill and level — `SkillID`, `Level`,
  `MaxLevel`, `SkillCategory`, `SkillTriggerKey`, `ParamList` (the per-level parameters),
  `SPBase`, `BPNeed`, `BPAdd`, `StanceDamageDisplay`, `ShowStanceList`, `DelayRatio`, and
  `SkillDesc` / `SimpleSkillDesc` hashes.
- `ExcelOutput/AvatarSkillTreeConfig.json` (5,439): trace tree — `PointID`, `Level`, `AvatarID`,
  `PointType`, `AnchorType`, `DefaultUnlock`, `PrePoint`, `LevelUpSkillID`, `ParamList`,
  `StatusAddList`.
- `ExcelOutput/AvatarRankConfig.json` (630): eidolons — `RankID`, `Rank`, `Param`,
  `SkillAddLevelList`, `RankAbility`, `ExtraEffectIDList`.
- `ExcelOutput/AvatarConfigEnhanced.json` (10): the 10 enhanced (角色加強) avatars with their own
  `SkillList` / `RankIDList`. `AvatarEnhancedSkill.json` (32) and `AvatarEnhancedSkillTree.json`
  (25) hold the enhanced before/after description hashes keyed by `SkillID` / `SkillTreeID` +
  `AvatarID`; their numbers live in the normal skill and skill-tree tables under the enhanced IDs.
- `ExcelOutput/AvatarServantConfig.json` (7) and `AvatarServantSkillConfig.json` (480): memosprite
  (憶靈) rows and their per-level skills.

Light cones:

- `ExcelOutput/EquipmentConfig.json` (174): `EquipmentID`, rarity, `AvatarBaseType` (path),
  `SkillID`, `MaxRank` (5).
- `ExcelOutput/EquipmentPromotionConfig.json` (1,218): base HP/ATK/DEF per promotion.
- `ExcelOutput/EquipmentSkillConfig.json` (870): one row per superimposition level — `ParamList`,
  `SkillDesc` hash.

Relics:

- `ExcelOutput/RelicConfig.json` (806): piece rows — `ID`, `SetID`, `Type`, rarity,
  `MainAffixGroup`, `SubAffixGroup`, `MaxLevel`.
- `ExcelOutput/RelicSetConfig.json` (65): set rows — `SetSkillList` (piece counts), name hash.
- `ExcelOutput/RelicSetSkillConfig.json` (100): 2-piece / 4-piece bonus rows.
- `ExcelOutput/RelicSetBonusValue.json` (16): threshold bonuses — `SetID`, `Property`,
  `Threshold`, `BonusValue`.
- `ExcelOutput/RelicMainAffixConfig.json` (117) / `RelicSubAffixConfig.json` (48): main affix
  `BaseValue` / `LevelAdd`, sub affix `BaseValue` / `StepValue` / `StepNum` per group.

Statuses and text:

- `ExcelOutput/StatusConfig.json` (2,876): `StatusID`, `StatusType`, `StatusName` / `StatusDesc`
  hashes, `ReadParamList`.
- `TextMap/TextMapCHS.json` / `TextMap/TextMapCHT.json`: resolve every `{ "Hash": <uint64> }`
  field. Parse them with `parseJsonPreservingHashIntegers` (`tools/lib/lossless-json.ts`) —
  the hashes exceed `Number.MAX_SAFE_INTEGER` and plain `JSON.parse` rounds them.

Elation (歡愉) mechanics (4.8 snapshot):

- `ExcelOutput/ElationSkill.json` (73): `ElationSkillID` → `PriorityValue` mapping used when
  looking up Elation skills.
- `ExcelOutput/ElationBattleConstCommon.json` (5): `ConstValueName` / `Value` constants for the
  Elation battle module (e.g. `ElationBattle_ElationEnergy`).
- `ExcelOutput/ElationBasicLevelDamage.json` (101): `Level` → `ElationBasicLevelDamage` base
  value curve.
- `ExcelOutput/ElationBattleLevel.json` (7): Elation battle stage rows — `StageName`,
  `MonsterList`, `SpecialAvatarList`, `ModifiedAvatarIDList`, `AvailableAvatarList`, conditions.
- `ExcelOutput/ElationBattleModifiedAvatar.json` (6): special-avatar rows — `SpecialAvatarID`,
  `EnergyCollection` / `BESkill` / `ModifiedSkill` hashes and their `ParamList_*` values.

Monsters (statuses, resistances, unique mechanics, extra phases and guide text):

- `ExcelOutput/MonsterStatusConfig.json` (754): `StatusID`, `ModifierName`, `StatusName` /
  `StatusDesc` hashes, `StatusType`, `StatusEffect`, `CanDispel`, `ReadParamList`, `TagList`.
- `ExcelOutput/MonsterStatusResistanceType.json` (11): resistance-type keys such as
  `STAT_DOT_Burn`.
- `ExcelOutput/MonsterDamageResistanceType.json` (7): per-element `Resistance` /
  `HighResistance` description hashes.
- `ExcelOutput/MonsterUniqueConfig.json` (35): `MonsterID`, `EliteGroup`, `HardLevelGroup`,
  stat modify ratios, `StanceWeakList`, `DamageTypeResistance`, `DebuffResist`,
  `SummonIDList`, `OverrideAIPath`, `OverrideAISkillSequence`, `SkillList`, `OverrideSkillParams`.
- `ExcelOutput/MonsterSkillUniqueConfig.json` (103): `SkillID`, `SkillName`, `SkillTriggerKey`,
  `SkillTypeDesc`, `PhaseList`, `ParamList`, `ModifierList`, `AI_CD`, `AI_ICD`.
- `ExcelOutput/MonsterTemplateUniqueConfig.json` (29): `MonsterTemplateID`, `Rank`, base
  `AttackBase`/`HPBase`/`SpeedBase`/`StanceBase`, `AIPath`, `AISkillSequence`, `JsonConfig`.
- `ExcelOutput/MonsterAtlasExtraPhase.json` (9) / `MonsterAtlasExtraPhases.json` (13):
  `TemplateGroupID`, `PhaseID`, `StanceWeakList`, `DebuffResist`, `DamageTypeResistance`.
- `ExcelOutput/MonsterGuideSkillText.json` (59): `SkillTextID`, `Difficulty`, `SkillDescription`
  hash, `ParameterList`, `EffectIDList`.

Level scaling, stages and mode effects:

- `ExcelOutput/HardLevelGroup.json` (787): `HardLevelGroup`, `Level`, `AttackRatio`,
  `DefenceRatio`, `HPRatio`, `SpeedRatio`, `StanceRatio`, `CombatPowerList`.
- `ExcelOutput/EliteGroup.json` (1,462): `EliteGroup` → `AttackRatio`, `DefenceRatio`,
  `HPRatio`, `SpeedRatio`, `StanceRatio`.
- `ExcelOutput/DifficultyAdjustmentStage.json` (44): `ID` → `EventIDs`.
- `ExcelOutput/StageConfig.json` (29,875): `StageID`, `StageType`, `HardLevelGroup`, `Level`,
  `MonsterList`, `WinCondition`/`LoseCondition`, `TrialAvatarList` and nested stage data.
- `ExcelOutput/MazeSkill.json` (210): `MazeSkillId`, `MazeSkillName`/`Desc` hashes,
  `RelatedAvatarSkill`, `SkillTriggerKey`.
- `ExcelOutput/AvatarMazeBuff.json` (152): `ID`, `BuffSeries`, `Lv`, `ModifierName`,
  `InBattleBindingType`/`Key`, `ParamList`, name/desc hashes.
- `ExcelOutput/AvatarDefaultMazeBuff.json` (95): `ID` → `DefaultMazeBuffIDList` by `SkillIndex`.
- `ExcelOutput/StageInvasionConfig.json` (33): `StageID`, `InvasionID`, `MonsterInvasionList`.

## Usage

```bash
npm run crawl:dimbreath-excel            # stay on the revision recorded in the manifest
npm run crawl:dimbreath-excel -- --latest
npm run crawl:dimbreath-excel -- <40-char-commit-sha>
npm run crawl:dimbreath-excel -- --refresh
npm run validate:data                    # re-hash the manifest + skill-param / supplementary-table checks
```

The crawler shares `.cache/raw/dimbreath/repo` (blobless shallow clone),
`.cache/raw/dimbreath/manifest.json` and the revision folder with the enemy-skill and endgame
crawls. It sparse-checks out only the listed paths, verifies every copied file against its git
tree blob id (SHA-256, byte size, URL and blob id are recorded in the manifest per file), and
requires `git` on `PATH`. On a fresh cache, running `crawl:all` pulls the two ~53 MB TextMaps
once for `crawl:enemy-skills` and then reuses them here.

## Local snapshot and verification (2026-12-29)

- Pinned revision `dde48a73…` (game data 4.8). The crawler's table list now holds 44 entries
  (42 Excel tables + the two TextMaps). The latest run kept 22 existing tables fresh and copied
  plus blob-verified 22 new Excel tables (the Elation, monster, level/stage and mode groups
  above); the complete Dimbreath snapshot now holds **56 Excel tables + 2 TextMaps**, and the
  manifest lists **444 Dimbreath files** in total (386 ConfigAI documents + 56 Excel tables + 2
  TextMaps).
- `npm run validate:data` re-hashes the manifest (ok 444 / bad 0 / missing 0), runs the
  `characterSkillParams` cross-check (5,233 levels compared, 5,225 agree — 99.85%, tolerance
  1e-4; the 8 differences are technique rows whose `ParamList` is empty in Dimbreath but
  populated in StarRailRes: 1005, 1006, 1204, 1218, 1304, 1306, 1317, 1409), and records
  `dimbreathSupplementaryTables`: all 22 supplementary tables loaded with row counts
  (e.g. `HardLevelGroup` 787, `EliteGroup` 1,462, `StageConfig` 29,875, `MonsterStatusConfig`
  754, `ElationSkill` 73).
- Additional cross-checks: `elationBasicLevelDamage80` confirms the official
  `ElationBasicLevelDamage` Lv80 value 7,535.107 equals the simulator's `2 × breakBase(80)`
  (7,535.1066, within 1e-3); `HardLevelGroup` (787/787) and `EliteGroup` (1,462/1,462) match
  the nanoka copies within 1e-4 (only 4-decimal rounding differences, max 5.6e-5);
  `characterBaseLv80` (95/95) and `lightConeBaseLv80` (174/174) reproduce the generated
  base stats via `Base + Add × 79` from the final promotion row; `relicMainAffix5star`
  (56/56) and `relicSubAffix5star` (36/36) match the generated `mainBase` / `mainAt15` /
  `subRolls` values (5-star main groups 51–56, sub group 5).
- Example: Seele 110202 skill `ParamList` Lv1 `[1.1, 0.25, 2]`, Lv10 `[2.2, 0.25, 2]` —
  identical to the generated `characters.json`.

## Known limits

1. `ParamList` values are raw game parameters, not always damage multipliers: they can mix
   damage ratios, chances, durations, stack caps and level constants.
2. Text fields are uint64 `{Hash}` references, not strings; resolve them through the TextMaps
   with the lossless parser.
3. The 4.8 snapshot includes field-name obfuscation in `RelicSetSkillConfig`:
   `PropertyList` entries use generated key names instead of `Property` / `Value` (61 of 61
   entries). Nested keys are also obfuscated in `StageConfig.StageConfigData` (e.g.
   `BFLIFKBEOPJ` / `MNDFOPKBHKP`) and `StageInvasionConfig.MonsterInvasionList`; top-level keys
   of the other tables are readable.
4. `AvatarEnhancedSkill` / `AvatarEnhancedSkillTree` only carry before/after description hashes;
   enhanced numbers live in the normal skill / skill-tree tables under the enhanced IDs listed
   by `AvatarConfigEnhanced`.
5. `ElationSkill.json` only carries `ElationSkillID` / `PriorityValue`; the numeric curves and
   constants live in `ElationBasicLevelDamage.json` and `ElationBattleConstCommon.json`, while
   the special-avatar rows are in `ElationBattleModifiedAvatar.json`.
6. Nothing under `.cache/raw/` is executed; the crawler only reads the JSON as data.
