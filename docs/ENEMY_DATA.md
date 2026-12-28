# Enemy skill and AI data pipeline

## What can be imported

The enemy data crawler reads a pinned revision of Dimbreath's `TurnBasedGameData` repository:

- `ExcelOutput/MonsterConfig.json`: enemy-to-skill links, summon IDs, per-enemy AI override path, phase-related overrides, dynamic/custom values.
- `ExcelOutput/MonsterTemplateConfig.json`: enemy template, default AI path, template skill sequence and strategy fields.
- `ExcelOutput/MonsterSkillConfig.json`: per-skill `ParamList`, `SimpleParamList`, `PhaseList`, `DamageType`, `AttackType`, `SPHitBase`, `DelayRatio`, `AI_CD`, `AI_ICD`, `SkillTriggerKey`, `ModifierList` and extra-effect IDs.
- `TextMap/TextMapCHS.json` and `TextMap/TextMapCHT.json`: localized skill names, tags and descriptions.
- `Config/ConfigAI/*.json`: AI documents referenced by relevant enemy overrides/templates. By default the crawler follows templates used by the simulator's current enemy table and their listed summons. `--all-ai` follows every AI path in the source tables.

The crawler records the full Git commit SHA, each file's git blob id and SHA-256 hashes in `.cache/raw/dimbreath/manifest.json`. Build the compact runtime dataset after crawling:

```bash
npm run crawl:enemy-skills
npm run build:data
```

To fetch all AI documents (larger crawl):

```bash
npm run crawl:enemy-skills -- --all-ai
npm run build:data
```

To refresh files already in the cache at the same pinned revision:

```bash
npm run crawl:enemy-skills -- --refresh
```

Files come over git, not HTTP. GitLab.com allows an unauthenticated IP only 60 API and web requests per hour and serves `/-/raw/` behind a Cloudflare challenge, so a crawl of several hundred files cannot be fetched one file at a time. The crawler keeps a blobless shallow clone in `.cache/raw/dimbreath/repo`, checks out only `Config/ConfigAI/` and the five tables through `git sparse-checkout` (one batched request), and verifies every copied file against the blob id in the commit's tree. `git` must therefore be installed, as for the StarRailRes crawl.

Without an argument the crawler stays on the revision already recorded in the manifest, so an interrupted crawl resumes instead of restarting on a newer upstream commit; `--latest` moves to the newest commit on `main`. A specific 40-character commit SHA may be supplied as the first argument to reproduce an earlier data snapshot.

## How the simulator currently uses the imported data

- Enemy skill IDs are linked to each `MonsterConfig` row.
- `MonsterConfig.SkillList` is the primary list of skills attached to an enemy. `MonsterSkillConfig.PhaseList` (1-based) decides which linked skills are eligible in each phase; the wiki is used only to enrich localized tags/descriptions when names can be matched.
- `DamageType`, `SPHitBase`, skill text, `AI_CD` / `AI_ICD`, trigger key and raw parameters are exposed in the enemy skill inspector.
- A single `ParamList` value is labelled a **candidate direct multiplier** only when the record has a damage type and localized damage description. That candidate is used by the generic enemy skill simulator and is explicitly labelled uncalibrated in combat logs. Multi-parameter skills are never flattened into a guessed multiplier; their raw parameter list is displayed and a category-based estimate is used instead.
- AI paths, `AISkillSequence`, `MonsterStrategy`, per-enemy overrides and downloaded `ConfigAI` documents are preserved in the generated data. The builder extracts a readable summary of each `DecisionList` entry: decision weight, referenced skill trigger keys, task nodes, target-selector node types, and `CheckSkillUsabilityAxis` cooldowns. The simulator prefers the game's `MonsterConfig.SkillList` + `MonsterSkillConfig.PhaseList` link when selecting the active phase skill pool, using wiki text only to enrich names/tags/descriptions. For AI profiles consisting of one `UseSequencedSkill` decision, it decodes the opaque key/value entries in `AISkillSequence` into skill IDs, cross-checks them against that monster's own `SkillList`, and follows the configured sequence turn by turn. Mixed or conditional decision graphs are not forced into this shortcut. The battle engine does **not yet execute arbitrary ConfigAI decision graphs**; decisions with target predicates, dynamic values, modifiers or script-side effects remain metadata. AI graphs that use arbitrary predicates, dynamic values, target selectors or special scripts still use the simulator's transparent generic cadence rather than pretending to reproduce the full game policy.

## Local raw snapshot (verified 2026-12-28)

`.cache/raw/dimbreath/` holds the pinned crawler snapshot plus a full clone of the same commit:

- `manifest.json` + `dde48a73…/`: the crawler's file set — **402 / 402 files verified against the manifest's SHA-256 and byte sizes** (386 `ConfigAI` documents, the 14 Excel tables and both TextMaps).
- `repo/`: a blobless partial clone checked out at the same commit `dde48a73` (remote `gitlab.com/Dimbreath/turnbasedgamedata`). 391 of its files are byte-identical to the snapshot; the other 1,097 are `Config/ConfigAI/*.json` documents **not referenced by any `MonsterConfig` / `MonsterTemplateConfig` row** (the 2,791 monsters use 387 distinct AI paths, all already in the snapshot), so they add nothing to the enemy skill index.
- With the snapshot present, `npm run build:data` runs end to end locally and reproduces the committed `packages/data/src/generated/` data; the only differences are the `generatedAt` timestamps (7 files). `docs/data-report.json` reports **0 gaps** ("enemy skills: raw config linked to generated enemy IDs" = 2,791 / 2,791).
- Skill rows whose `ParamList` is empty upstream stay empty in the import. Example: 虛構集合體 8003060 → skill 800306001 has no name, no description and no parameters in `MonsterSkillConfig`; its numbers most likely live in the un-crawled `Config/ConfigCharacter/Monster/Monster_XP_MonsterGroup_00_Config.json`. Such enemies cannot be scripted from this dataset and keep the generic AI.
- The raw directory is read as data only: nothing under `.cache/raw/` is executed and no `git` command is run inside the untrusted clone.

## Known limits

1. `ParamList` values are game parameters, not universally damage multipliers. Multi-parameter skills can mix damage, chance, stack count, action delay and other effects. Even a single-parameter candidate needs in-game output calibration before it should be considered verified.
2. Some skills use `ExtraEffectIDList`, `DynamicValues`, `CustomValues`, `OverrideSkillParams` or script-side effects. These are preserved as metadata (including the raw `ModifierList`) but are not all executed by the simulator.
3. A phase list describes skill applicability, not necessarily the exact skill priority or turn order. `ConfigAI` is a decision graph: score evaluators, predicates, skill cooldowns, target selectors and scripted task nodes all matter. The current parser summarizes these; it does not interpret every node.
4. `SummonIDList` gives possible summon IDs; it does not alone reveal when a summon is spawned, its action bar schedule, or its targeting behavior.
5. Upstream game data is not published under an explicit open-data licence in the source repository. Keep source attribution and respect the game's and upstream project's terms; do not redistribute the full raw tables as a standalone data dump.

## Source references

- [Dimbreath / TurnBasedGameData](https://gitlab.com/Dimbreath/turnbasedgamedata)
- [Ghost: Hoolay enemy record](https://ghost.mwb.moe/en/starrail/enemy/203401003)
- [Ghost: enemy skill records](https://ghost.mwb.moe/en/starrail/enemy_skill)
- [Ghost: enemy template records](https://ghost.mwb.moe/en/starrail/enemy_template)
- [Example raw ConfigAI document](https://gitlab.com/Dimbreath/turnbasedgamedata/-/raw/main/Config/ConfigAI/Monster_W1_Soldier01_03_AI.json)
- [Community parser example](https://github.com/Zhong-ba/srw-tools/blob/main/parseMonster.py)
