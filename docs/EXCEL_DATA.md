# Character, light-cone and relic configuration data (Dimbreath ExcelOutput)

## What the crawler imports

`npm run crawl:dimbreath-excel` downloads the character, light-cone, relic and status tables
from the pinned revision of Dimbreath's `TurnBasedGameData` repository on GitLab
(<https://gitlab.com/Dimbreath/turnbasedgamedata>), plus the two TextMap files the tables'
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

## Usage

```bash
npm run crawl:dimbreath-excel            # stay on the revision recorded in the manifest
npm run crawl:dimbreath-excel -- --latest
npm run crawl:dimbreath-excel -- <40-char-commit-sha>
npm run crawl:dimbreath-excel -- --refresh
npm run validate:data                    # re-hash the manifest + character-skill cross-check
```

The crawler shares `.cache/raw/dimbreath/repo` (blobless shallow clone),
`.cache/raw/dimbreath/manifest.json` and the revision folder with the enemy-skill and endgame
crawls. It sparse-checks out only the listed paths, verifies every copied file against its git
tree blob id (SHA-256, byte size, URL and blob id are recorded in the manifest per file), and
requires `git` on `PATH`. On a fresh cache, running `crawl:all` pulls the two ~53 MB TextMaps
once for `crawl:enemy-skills` and then reuses them here.

## Local snapshot and verification (2026-12-29)

- Pinned revision `dde48a73…` (game data 4.8): 22 tables requested, 20 copied and
  blob-verified (the two TextMaps were already in the manifest from `crawl:enemy-skills` and
  came back fresh). The snapshot now holds 34 Excel tables + 2 TextMaps; the manifest lists 422
  Dimbreath files in total (386 ConfigAI documents + 34 Excel tables + 2 TextMaps).
- `npm run validate:data` re-hashes the manifest (ok 422 / bad 0 / missing 0) and runs
  `crossChecks.characterSkillParams`: every generated character skill level whose `SkillID`
  exists in `AvatarSkillConfig` is compared with the generated `params` — 5,233 levels
  compared, 5,225 agree (99.85%) within an absolute tolerance of 1e-4 (StarRailRes rounds
  parameters to 4 decimals). All 8 differences are technique rows whose `ParamList` is empty in
  Dimbreath but populated in StarRailRes (1005, 1006, 1204, 1218, 1304, 1306, 1317, 1409).
- Example: Seele 110202 skill `ParamList` Lv1 `[1.1, 0.25, 2]`, Lv10 `[2.2, 0.25, 2]` —
  identical to the generated `characters.json`.

## Known limits

1. `ParamList` values are raw game parameters, not always damage multipliers: they can mix
   damage ratios, chances, durations, stack caps and level constants.
2. Text fields are uint64 `{Hash}` references, not strings; resolve them through the TextMaps
   with the lossless parser.
3. The 4.8 snapshot includes field-name obfuscation in `RelicSetSkillConfig`:
   `PropertyList` entries use generated key names instead of `Property` / `Value` (61 of 61
   entries). Other tables in the snapshot still use readable field names.
4. `AvatarEnhancedSkill` / `AvatarEnhancedSkillTree` only carry before/after description hashes;
   enhanced numbers live in the normal skill / skill-tree tables under the enhanced IDs listed
   by `AvatarConfigEnhanced`.
5. Nothing under `.cache/raw/` is executed; the crawler only reads the JSON as data.
