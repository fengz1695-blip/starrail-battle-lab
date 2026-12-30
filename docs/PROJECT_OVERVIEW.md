# 星穹鐵道 戰鬥實驗室（Honkai: Star Rail Battle Lab）— 專案全景脈絡與架構總覽

> **快照基準日期**：2026-12-30（開發分支 `dev/v15.1-baseline-v16`）  
> **最新本機驗證基線**：
> - `npm test`：**96 個測試檔／1,025 項測試**全數通過（Vitest）
> - `npm run typecheck`：**0 錯誤**（全工作區 TypeScript `strict`）
> - `npm run build`：**通過**（Vite 7 雙入口共享分包產出 `dist/web`，227 modules）
> - `npm run validate:data`：**1,866 / 1,866 原始檔** SHA-256／git blob SHA 通過（含 Dimbreath 444 檔：386 份 `ConfigAI` + 56 張 `ExcelOutput` 官方表 + 2 份 `TextMap`）

本文件為《星穹鐵道 戰鬥實驗室》（`starrail-battle-lab`）的**專案全景脈絡留檔**，系統性梳理專案從創立至今的演進歷程、設計哲學、Monorepo 拓撲、五大核心子系統內部機制，以及目前「已精確建模 vs 近似／未建模」的真實邊界。關於從目前狀態推進至 **v1.0 完整完成態** 的工程規劃，請參閱姊妹文件 [COMPLETION_SPEC.md](COMPLETION_SPEC.md)。

---

## 1. 專案定位與四大核心工程原則

本專案是一套**端到端可重現**的《崩壞：星穹鐵道》確定性戰鬥模擬與行動軸尋優平台，貫穿四個層次：

1. **可溯源資料庫（Verifiable Data Pipeline）**：多來源爬蟲擷取官方設定表、官方 Wiki 與終局觀測資料，逐檔釘選版本並寫入雜湊清單。
2. **零依賴確定性戰鬥引擎（Deterministic Combat Engine）**：純 TypeScript 實作的回合／行動值（AV）狀態機，涵蓋 9 大常規傷害乘區與 4.x 擊破／超擊破／真實傷害／歡愉傷害／憶靈體系。
3. **全量戰鬥行為建模層（Domain Kits & Endgame Scenarios）**：將角色、加強版、奇緣星魂、光錐、遺器、首領 AI 與四大終局模式賽季規則轉譯為宣告式／模組化腳本。
4. **Beam Search 最優行動尋優與互動回放介面（Optimizer & Web Lab）**：在完整複製狀態上搜尋最少 AV 通關／最高輸出行動序列，並在 Web 介面提供逐擊乘區拆解與逐步回放。

全專案嚴格遵守以下**四大工程原則**：

| 原則 | 具體規範 |
|---|---|
| **1. 誠實邊界，絕不臆造參數** | 官方不提供戰鬥日誌 API，專案亦不宣稱未經證實的「99% 準確」。凡缺乏 `ExcelOutput` 設定表或可靠技能表佐證的機制，一律顯式標記為 `unmodelled`（UI 直接顯示未建模條款），或作為可覆寫的推定常數集中登記於 [VALIDATION.md](VALIDATION.md) 與 `V8`／`V9` 發行紀錄，**絕不從自由文本猜測數字混充精確模型**。 |
| **2. 資料來源可重現與交叉校驗** | 每個外部下載檔均記錄來源 URL、SHA-256 與 git blob SHA 於 `manifest.json`；建置後透過 `tools/validate/data.ts` 將社群資料（fribbels、StarRailRes、nanoka）與遊戲原始 `ExcelOutput` 表交叉比對，確保基礎屬性、倍率與詞條零靜默漂移。 |
| **3. 純狀態機與低成本分支複製** | 戰鬥中所有可變資料集中於純 JSON 結構 `BattleState`（`b.st`），不含閉包或類別實例；`cloneBattle` 僅需 `structuredClone(b.st)`，相同 `seed` 與決策序列保證位元級一致（bit-exact determinism），讓模擬回放與 Beam Search 共用同一核心。 |
| **4. 本機實測品質門檻** | 本專案**不採用 GitHub Actions** 作為驗證門檻；所有變更必須在本機實際通過 `npm test`、`npm run typecheck` 與 `npm run build`（資料變更另加 `npm run validate:data`），並如實記錄實測數據，禁止以歷史結果推定當前分支通過。 |

---

## 2. 專案演進脈絡（V1 → V16 + 2026-12-30 稽核基線）

專案經歷了從「核心公式驗證原型」到「全角色／全裝備／四大終局全賽季／首領腳本化」的六個主要演進階段：

| 階段 | 版本範圍 | 核心里程碑與架構突破 | 相關留檔文件 |
|---|---|---|---|
| **第一階段：核心骨架期** | V1 – V3 | 建立多源爬蟲與 `packages/{data,engine,kits,optimizer}` + `apps/web` Monorepo；實作行動值（AV）輪軌、9 乘區傷害公式、基礎狀態／護盾／DoT、首批角色／光錐／遺器、Beam Search 尋優器與 React 戰鬥回放頁。 | [VALIDATION.md](VALIDATION.md) §1–§45 |
| **第二階段：敵方精度與原生首領期** | V4 | 對齊敵人真實面板公式（`HPBase × HPModifyRatio × HardLevelGroup × EliteGroup × 成長倍率`）；支援 166 個 `PhaseList` 多階段血條與轉階段清狀態／回韌／立即行動；實作首套原生複雜首領家族（呼雷＋狼卒召喚佇列＋嗜血／月狂／怒意／恐懼控制），以及詭弈砂金賭局、可可利亞冰槍、傑帕德反擊。 | [RELEASE_NOTES_V4.md](RELEASE_NOTES_V4.md) |
| **第三階段：4.x 命途與全量角色裝備期** | V5 – V7 | 引擎擴充 **4.x 七屬性擊破／超擊破溢出轉換**、**記憶命途（憶靈召喚／消失／面板繼承／界外單位）** 與 **歡愉命途（歡愉度 `ELATION`／增笑 `MERRYMAKE`／笑點 `punchlines`／好活當賞／阿哈時刻／命途升格）**；逐步補齊 10 名「角色加強（`b1`）」、3 名「奇緣星魂」、Fate 聯動角、64 套遺器動態門檻與光錐被動模組鏈。 | [VALIDATION.md](VALIDATION.md) §46–§82、[COVERAGE.md](COVERAGE.md) |
| **第四階段：四大終局實戰規則與前端分包期** | V8 – V10 | 接入 Dimbreath `endgame.json`（208 條 `MazeBuff` 設定列），實作四大終局模式賽季規則：**混沌回憶**（30/38 期記憶紊流與齊射）、**虛構敘事**（7 大主題家族戰意機制＋36 個具名附加效果）、**末日幻影**（24 期堅防守備＋擊破獎勵＋激活終結技）、**異相仲裁**（103/103 行關卡機制＋27 個賽季插件＋三騎士→王棋→絕境連續挑戰）；完成 Vite 主頁與 Worker 雙入口共享分包（`dist/web` JS 由 34.9 MB 降至 17.7 MB，首屏 gzip 由 494 KB 降至 ~341 KB）。 | [V8_RELEASE_NOTES.md](V8_RELEASE_NOTES.md)、[V9_RELEASE_NOTES.md](V9_RELEASE_NOTES.md)、[V10_RELEASE_NOTES.md](V10_RELEASE_NOTES.md) |
| **第五階段：敵人宣告式行為腳本體系期** | V11 – V15 | 設計 `bossScript.ts` 宣告式腳本框架：技能參數逐字複製原始 `ParamList`，啟動前由 `verifyBossScript` 自動比對，失配即退回通用 AI；分 5 批擴充至 **78 份腳本（覆蓋 151 個終局怪物 ID）**，並在 V15 補齊分攤傷害、行動延後、敵方給笑點與「隊友被消滅時立即行動（`onAllyDown`）」反應。 | [V11](V11_RELEASE_NOTES.md) / [V12](V12_RELEASE_NOTES.md) / [V13](V13_RELEASE_NOTES.md) / [V14](V14_RELEASE_NOTES.md) / [V15_RELEASE_NOTES.md](V15_RELEASE_NOTES.md) |
| **第六階段：官方表對標、全量收官與深度稽核期** | V15.1 – V16（至 2026-12-30） | 固定本機驗證基線；建立 `auditBossScriptAI` 對照 386 份 `ConfigAI`；補齊 4.8 ZZZ 聯動（1514 艾蓮／1515 耀嘉音／鯊牙布／光錐 23066 & 23067）、昔漣全部 13 名黃金裔詩篇、晴歌【特邀嘉賓】拉條攔截，達成 **101/101 可玩角色、174/174 光錐、64/64 遺器 100% 建模**；納入 **56 張 Dimbreath 官方 `ExcelOutput` 表**完成角色／光錐／遺器／等級成長／歡愉基底交叉驗證；完成全角色官方文本稽核與 **2026-12-29～12-30 多輪深度 Bug 修復**；Sprint 1 完成 **M1 官方表接入 `build-data`＋M2 戰鬥引擎原語**（`elation.json`／`servants.json`／`promotionCurves.json`／`statusMeta.json`／`monsterExtra.json`、雙向驅散、`statusRemoved`、憶靈／反擊易傷、多源弱點、動態刷怪、助戰窗口、`SpecialGaugeSpec`、Monte Carlo；測試達 **96 檔／1,025 項**）。 | [V15_1_BASELINE.md](V15_1_BASELINE.md)、[V16_DEVELOPMENT_PLAN.md](V16_DEVELOPMENT_PLAN.md)、[EXCEL_DATA.md](EXCEL_DATA.md)、[TEXT_AUDIT_2026-12-29.md](TEXT_AUDIT_2026-12-29.md)、[VALIDATION.md](VALIDATION.md) §83–§95 |

---

## 3. Monorepo 架構拓撲與資料流

### 3.1 系統全景資料流圖

```mermaid
flowchart TD
  subgraph Sources["外部可溯源資料源（8 大來源）"]
    S1["Mar-7th/StarRailRes (MIT, 繁中文本/倍率/圖示)"]
    S2["fribbels/hsr-optimizer (MIT, 滿級面板/詞條/公式基準)"]
    S3["米遊社官方 Wiki (回能/戰技點/削韌/秘技文本)"]
    S4["Bilibili Wiki (星魂/奇緣星魂/敵人抗性與技能描述)"]
    S5["static.nanoka.cc (怪物基礎值/HardLevelGroup/EliteGroup)"]
    S6["hsr-trend.cduyzh.top (103 期終局逐波陣容與單體 HP)"]
    S7["Dimbreath/TurnBasedGameData (56 張 ExcelOutput + 386 份 ConfigAI)"]
  end

  subgraph Pipeline["離線爬蟲與建置校驗管線 (tools/)"]
    CRAWL["tools/crawl/* (9 支爬蟲腳本 + manifest.json SHA-256/blob 釘選)"]
    RAW[".cache/raw/* (1,866 個原始快取檔)"]
    BUILD["tools/build-data/index.ts (多源合併與 16/32 分片切分)"]
    VAL["tools/validate/data.ts (雜湊重驗 + 官方 Excel 交叉對標)"]
  end

  subgraph Runtime["執行期核心套件 (packages/)"]
    DATA["packages/data (型別化索引 + 按需分片載入器 + 面板成長計算)"]
    ENG["packages/engine (零依賴確定性戰鬥狀態機 + 9 乘區/擊破/歡愉/憶靈)"]
    KITS["packages/kits (101 角色 + 10 加強 + 174 光錐 + 64 遺器 + 78 首領腳本 + 4 終局規則)"]
    OPT["packages/optimizer (Beam Search + 狀態指紋去重 + Auto Rollout 保底)"]
  end

  subgraph WebApp["前端互動實驗室 (apps/web/)"]
    UI["App.tsx (隊伍/遺器/終局場景配置 + 配速斷點 + 行動軸舞台回放 + 乘區明細)"]
    WK["optimizerWorker.ts (Web Worker 背景尋優，與主頁共享 Rollup Chunk)"]
  end

  S1 & S2 & S3 & S4 & S5 & S6 & S7 --> CRAWL --> RAW
  RAW --> BUILD --> DATA
  RAW --> VAL
  DATA --> VAL
  DATA --> KITS
  ENG <--> KITS
  ENG --> OPT
  KITS --> OPT
  DATA --> UI
  ENG --> UI
  KITS --> UI
  UI <--> WK
  OPT --> WK
```

### 3.2 目錄與套件職責總表

| 路徑 | 層級 | 核心檔案與職責說明 |
|---|---|---|
| `tools/crawl/` | 離線資料擷取 | `mar7th.ts`、`fribbels.ts`、`miyoushe.ts`、`biligame.ts`、`nanoka.ts`、`scenarios.ts`、`enemy-skills.ts`、`endgame.ts`、`dimbreath-excel.ts` 及共用下載／雜湊記錄器 `util.ts`。 |
| `tools/build-data/` | 資料合併與分片 | `index.ts`：整合各源資料，產出 `packages/data/src/generated/` 下的核心 JSON 與按 ID 雜湊切分的 `characterDetailShards`（16 片）、`enemyDataShards`（32 片）、`enemySkillShards`（32 片）；`dimbreath-tables.ts` 由官方 `ExcelOutput` 建置 `elation.json`、`servants.json`、`promotionCurves.json`、`statusMeta.json`、`monsterExtra.json`。 |
| `tools/validate/` | 資料完整性校驗 | `data.ts`：重算 1,866 個原始檔 SHA-256／git blob SHA，並執行 Dimbreath 官方表與生成資料的逐項數值交叉驗證，輸出 [data-report.json](data-report.json)。 |
| `packages/data/` | 型別化資料層 | `src/index.ts`：匯出同步基礎目錄（角色、光錐、遺器、敵人、模式、103 期終局場景、208 條 `MazeBuff`）與非同步分片載入 API（`loadCharacterDataForIds`、`loadEnemyDataForIds`、`loadEnemySkillDataForIds`、`loadEnemyWikiData`、`loadServantCatalog`、`loadStatusMeta`、`loadMonsterExtra`），官方表查詢（`elationLevelBaseDamage`、`getElationSkillPriority`）與角色／光錐 1–80 成長曲線（`computeCharacterBaseStats`／`computeCharacterStats`、`computeLightConeBaseStats`）。 |
| `packages/engine/` | 確定性戰鬥引擎 | **零外部依賴**。`types.ts`（資料結構）、`state.ts`（狀態建立與 `statsEpoch` 快取）、`stats.ts`（面板匯總）、`status.ts`（Buff/Debuff/DoT/護盾/控制與 LIFO 淨化）、`damage.ts`（9 大乘區＋擊破／超擊破／真實／歡愉公式）、`combat.ts`（`Ctx` 戰鬥動作原語與事件派發、雙向驅散、多源弱點、動態刷怪）、`battle.ts`（開戰、窗口期終結技／助戰技、回合推進、波次與輪次管理）、`kit.ts`（模組與技能擴充契約、`SpecialGaugeSpec`）、`monteCarlo.ts`（多種子統計評估）、`rng.ts`（可重現 xorshift32 PRNG）。 |
| `packages/kits/` | 戰鬥行為建模層 | `registry.ts`（101 角色按需載入註冊表、星魂技能等級加成、召喚物綁定）、`characters.ts` 及各專檔（`theHerta.ts`、`phainon.ts`、`cyrene.ts`、`evernight.ts`、`robinSummeretto.ts`、`aha.ts`、`yinlang.ts`、`zzz.ts` 等）、`elation.ts`（阿哈時刻與好活當賞框架）、`equipment.ts` + `lightCone*` + `relic*`（174 光錐與 64 遺器）、`enemies.ts` + `bossScript.ts` + `bossScripts/setA..setF.ts`（原生首領 AI、78 份宣告式腳本與通用 AI）、`scenario{Endgame,Moc,Fiction,FictionExtras,Doom,Peak}.ts`（四大終局模式規則）、`team.ts`（組隊組裝、秘技互斥、全隊光環）、`analysis.ts`（配速與斷點計算）。 |
| `packages/optimizer/` | 最優行動尋優器 | `src/index.ts`：`optimizeActions`（Beam Search 主迴圈、語意指紋去重、`keepTurn` 回合內連續決策展開、尾段 Auto Rollout 與完整 Auto 保底比較）、`planDriver`、`simulatePlan`。 |
| `apps/web/` | Web 互動實驗室 | `src/App.tsx`（React 19 單頁工作台）、`src/optimizerWorker.ts` & `src/optimizer.worker.ts`（背景尋優 Worker 橋接）、`src/styles.css`、`vite.config.ts`（雙入口共享 chunk 與開發期動態 JSON MIME 外掛）。 |
| `docs/` | 稽核與規格文件 | `PROJECT_OVERVIEW.md`（本文）、`COMPLETION_SPEC.md`、`COVERAGE.md`、`GAPS.md`、`VALIDATION.md`、`EXCEL_DATA.md`、`TEXT_AUDIT_2026-12-29.md`、`V15_1_BASELINE.md`、`V16_DEVELOPMENT_PLAN.md`、`V4`–`V15` 發行紀錄、`data-report.json`。 |

---

## 4. 五大核心子系統深度剖析

### 4.1 資料爬蟲、分片建置與官方表交叉驗證管線

1. **多源互補設計**：
   - **StarRailRes + fribbels**：提供繁體中文正式譯名、圖示資源、滿級角色／光錐三圍、行跡總加成與 5★ 遺器主副詞條基準。
   - **米遊社官方 Wiki + Bilibili Wiki**：補齊 StarRailRes 未收錄的技能回能、戰技點消耗／回復、削韌值、秘技描述、奇緣星魂、10 名「角色加強」前後差異，以及 4.8 ZZZ 聯動角色（1514 艾蓮／1515 耀嘉音）與光錐（23066／23067）參數。
   - **nanoka + hsr-trend**：提供 2,791 個敵人原型基礎數值、`HardLevelGroup`／`EliteGroup` 成長曲線，以及 103 期終局關卡（混沌 38、虛構 29、末日 24、異相 12）每節點每波敵人陣容與校準後單體 HP。
   - **Dimbreath `TurnBasedGameData`（GitLab `dde48a73`，4.8 快照）**：提供與遊戲客戶端一致的 **56 張 `ExcelOutput` 設定表**、**386 份 `ConfigAI`** 與中英 `TextMap`。
2. **官方表交叉驗證成果（`tools/validate/data.ts`）**：
   - 角色 Lv80 基礎屬性：`AvatarPromotionConfig` 重算 vs `characters.json` → **95 / 95 完全一致**（容差 `1e-3`）。
   - 光錐 Lv80 基礎屬性：`EquipmentPromotionConfig` 重算 vs `lightCones.json` → **174 / 174 完全一致**。
   - 5★ 遺器主／副詞條：`RelicMainAffixConfig` **56 / 56**、`RelicSubAffixConfig` **36 / 36** 完全一致。
   - 角色技能逐級倍率：`AvatarSkillConfig` 交叉比對 **5,225 / 5,233 項一致**（僅 8 項秘技在官方表 `ParamList` 為空，由 StarRailRes 補值）。
   - 敵人等級與精英曲線：`HardLevelGroup` **787 / 787**、`EliteGroup` **1,462 / 1,462** 一致。
   - 歡愉等級基礎傷害：`ElationBasicLevelDamage` Lv80 官方值 `7535.107` 與引擎 `2 × breakBase(80) = 7535.1066` 一致（容差 `1e-3`）。
3. **建置期官方表接入（M1，2026-12-30）**：
   - `dimbreath-tables.ts` 直接讀取 `AvatarSkillConfig`／`AvatarConfig`／`AvatarServantConfig`／`AvatarServantSkillConfig`／`AvatarPromotionConfig`／`EquipmentPromotionConfig`／`StatusConfig`／`MonsterStatusConfig`／`MonsterAtlasExtraPhase(s)`／`MonsterUniqueConfig`／`Elation*`，產出 `elation.json`（101 級曲線＋常數＋優先度＋6 個特殊頭像）、`servants.json`（7 名憶靈、技能逐級 `ParamList`、繼承公式引用與韌性／回能）、`promotionCurves.json`（95 角色／174 光錐）、`statusMeta.json`（3,630 條 `CanDispel`／`StatusType`）、`monsterExtra.json`（10 組額外階段與 35 個怪物專屬設定），並寫入 `provenance.json` 的角色／光錐欄位來源層級。
   - 角色技能 `ParamList` 優先採用官方 `AvatarSkillConfig`，並將 float32 尾數以 6 位小數還原（如 `0.007999999 → 0.008`、`0.40375`／`1.758125` 保持精確）；角色索引新增 `energyGauge`、`dataSource`、`servantId`，憶靈明細隨角色詳情分片載入。
4. **執行期分片架構**：
   - 為避免把數十 MB 的角色逐級倍率表與 2,791 名敵人技能表一次性塞入前端與 Worker 記憶體，`build-data` 以穩定雜湊將重型明細切為 16／32 片 JSON chunk；執行模擬或尋優前僅呼叫 `loadCharacterDataForIds` 與 `loadEnemyDataForIds` 載入當場參戰單位所需分片。

### 4.2 零依賴確定性戰鬥引擎（`packages/engine`）

1. **戰鬥推進生命週期（Step-by-Step Decision Loop）**：
   - `createBattle(defs, options, rules)`：部署首波敵人與我方角色／初始召喚物 → 初始化全體 HP 並迭代計算面板直到 `statsEpoch` 收斂 → 依秘技規則（**領域類全隊最多生效 1 個、後者覆蓋前者；攻擊開場類僅指定先手觸發**；未生效者不扣秘技點）結算秘技 → 派發 `battleStart`／`waveStart` → 計算初始 AV。
   - `advance(battle, driver)`：**每次呼叫只推進一個決策點**——先詢問 `driver.ults(b, nextUnit)` 是否在當前窗口期插入終結技（並排空隨之觸發的追加攻擊佇列 `fuaQueue` 與額外回合佇列 `extraQueue`）；M2 另支援 `driver.assists(b, nextUnit)` 手動助戰技窗口與 `legalAssists`；若無插入，才將行動軸推進至最小 AV 單位（跨越輪次邊界時派發 `cycleStart`，首輪 150 AV、後續每輪 100 AV），執行回合開始 DoT／HoT → `driver.action(b, unit)`（受控／凍結則跳過行動並解凍拉條）→ 排空追擊 → 回合結束狀態倒數與 AV 重設。
2. **行動軸（AV）與四種特殊行動語意**：
   - **常規拉條／推條（`ctx.advance` / `ctx.delay`）**：等待中單位直接按當前速度扣減／增加 `av`；單位在**自身常規回合內**獲得的拉條寫入 `nextAdvance`，於回合結束重設自然 AV 時扣減；若目標有排定中的 `scheduledExtraAv`，`delay` 同步延後排定值避免被覆寫。
   - **回合外立即額外回合（`ctx.extraTurn`）**：推入 `extraQueue` 並以 `UnitState.resumeAv` 保存原本的自然行動條位置；額外回合不消耗狀態持續回合，結束後精確還原 `resumeAv`（額外回合期間的變速／拉條亦按比例反映於暫存值）。
   - **排程型額外行動（`ctx.scheduleExtraTurn`）**：供呼雷召集狼群佇列等固定 AV 間隔機制使用。
   - **回合不結束連段（`Ability.keepTurn`）**：供青雀【海底撈月】、刃【地獄變】、丹恆•飲月【龍力自在】、Archer【回路連接】在同一回合內連續決策而不推進回合數或倒數狀態。
   - **拉條攔截歸因（`Module.preventActionAdvance`）**：透過 `battle.trace.effectOwner` 精確追蹤效果擁有者，實現知更鳥•晴歌【特邀嘉賓】「持有者及其召喚物無法使其他友方行動提前，但不阻擋隊友自身被動拉條」的細緻規則。
3. **全域面板快取與動態跨單位收斂（`statsEpoch`）**：
   - 支援 `Module.stats`（單純自身加成）與 `Module.statsFrom`（跨單位依賴，例如阿格萊雅 A2 速度轉攻擊、爻光結界歡愉度共享、憶靈動態生命上限）。任一單位狀態變動呼叫 `touch` 或 `MaxHP` 變動協調當前 `HP` 時，遞增全域 `statsEpoch` 使相關快取自動失效重算。
4. **完整傷害與治療結算管線**：
   - **常規 9 大乘區**：`基礎傷害區 (倍率×屬性 + 固定附加)` × `暴擊區 (擲骰或期望值)` × `增傷區 (1 + 屬性增傷 + 全增傷 + 類型增傷)` × `防禦區 ((200+10×Lv) / (DEF×(1−無視−穿防) + 200+10×Lv))` × `抗性區 (1 − clamp(RES−RES_PEN, −1, 0.9))` × `易傷區 (1 + 全易傷 + 屬性/類型易傷)` × `減傷區 (∏(1 − DR_i))` × `虛弱區 (1 − Weaken)` × `韌性區 (未擊破 0.9 / 已擊破 1.0)` × `終傷獨立乘區`。
   - **4.x 擊破與超擊破**：7 屬性擊破係數、擊破延後 25%、裂傷／灼燒／凍結／觸電／風化／量子糾纏／虛數禁錮完整後續效果，以及攻擊削韌溢出轉超擊破（流螢、同諧開拓者、忘歸人、亂破、大理花）。
   - **真實傷害（`trueDamage`）**：跳過暴擊、增傷、防禦、抗性、減傷與韌性折減，作為獨立最終傷害結算（昔漣結界、迷迷聲援、賽飛兒大招、星神★阿哈滿月、知更鳥•晴歌 E1、耀嘉音 E1、混沌記憶紊流齊射）。
   - **歡愉傷害（`elation`）與阿哈時刻**：以官方等級表 `elationLevelBaseDamage(80) = 7535.107`（未載入時後備 `2 × breakBase(80) = 7535.1066`）× 技能倍率 × `(1 + 歡愉度 ELATION)` × 笑點係數 × `(1 + 增笑 MERRYMAKE)` × 暴擊／防禦／抗性／歡愉易傷 `ELATION_VULN` 結算；完整支援笑點累積、阿哈行動條單位、阿哈時刻依序觸發全隊歡愉技、好活當賞（Certified Banger）與命途升格。
   - **生存、分攤與淨化**：護盾疊加與耗盡自動清理、符玄／Boss 分攤傷害、`absorbExcessHpLoss`（遐蝶死龍 500% 超額承傷）、`preventDeath` 免死與復活、`minimumHp`（詭弈砂金骰子最低 1 血保護）、以及**由新到舊（LIFO）且跳過 `uncleanseable` 不可解除狀態**的淨化機制；M2 加入對稱的 `ctx.dispelBuff`（佩拉／E2、羅剎、盧卡、光錐 21031）、`statusRemoved` 事件、記憶／額外回合與多階段轉階段修正。
   - **M2 新增原語**：`statusRemoved`（expire／cleanse／dispel／clear／replace）、`MEMOSPRITE_DMG_P`／`MEMOSPRITE_VULN`、`COUNTER_DMG_P`／`COUNTER_VULN`、`SKILL_VULN`；`manualWeaknesses` 與 `StatusSpec.implantedElements` 雙路推導 `extraWeaknesses`；`ctx.spawnDynamicEnemy`（copy-on-write defs/mods，clone 隔離）；`SpecialGaugeSpec` 統一 7 名非能量計量角色；`ctx.drainEnergy`；`runMonteCarlo` 多種子統計。`stats()` 加入重入保護以避免隊伍光環互探遞迴溢出。

### 4.3 戰鬥行為建模層（`packages/kits`）

1. **角色、加強版、奇緣星魂與召喚／憶靈（100% 註冊覆蓋）**：
   - **101 / 101 可玩角色 ID**（含開拓者毀滅／存護／同諧／記憶／歡愉 5 命途共 10 個性別 ID、Fate 聯動 4 名、ZZZ 聯動 2 名）、**10 / 10 角色加強（`b1`）**、**3 / 3 奇緣星魂**（景元、丹恆•飲月、黃泉）全數實作並由 `registry.ts` 按需載入。
   - **雙軌召喚體系**：區分**憶靈（Memosprites）**（迷迷、衣匠、死龍、小伊卡、「長夜」、界外德謬歌、三位晴空樂手；透過 `ctx.teamTargetsOf` 與 `memospriteSummon` 事件自動繼承角色全隊光環與隊伍型遺器加成）與**非憶靈獨立召喚物／倒數單位**（神君、帳帳、浮元、龍靈、鯊牙布、協奏倒數、完全燃燒倒數、至高之姿倒數、Fever 倒數、阿哈時刻標記；嚴格排除於角色全隊速度／增益光環之外）。
   - **特殊計量隔離（`hasEnergyGauge`／`SpecialGaugeSpec`）**：對無常規能量條的 7 名特殊計量角色（黃泉殘夢、飛霄飛黃、白厄火種、遐蝶新蕊、昔漣追憶、星神★阿哈願力、銀狼LV.999隱藏分）隔離外部常規能量回復／扣減（如藿藿大招、停雲大招、光錐／終局環境回能與吸能），而「激活終結技」（昔漣大招、末日幻影擊破獎勵、詭弈砂金賭局勝利）則透過 `activateUltimate` 按 `activateFillAmount` 正確補滿特殊計量。長夜月【憶質】與知更鳥•晴歌【氣氛值】為 kit 內獨立資源，終結技仍使用一般能量。
2. **光錐與遺器（174 / 174 光錐、64 / 64 遺器套裝）**：
   - **光錐**：嚴格檢核裝備者命途（跨命途僅計基礎 HP/ATK/DEF，不啟用被動）；`lightConeStaticStats` 解析開頭無條件詞條，13 批行為模組鏈實作全部 174 支光錐條件被動、疊層、團隊光環與助戰技聯動。
   - **遺器**：支援頭／手／軀幹／腳／位面球／連結繩 6 部位逐件配置（主詞條、4 副詞條、2+2／4+2 自動結算），64 套特殊效果全數建模，並提供 `relicThresholdChecks` 即時計算戰鬥內動態門檻（如速度 ≥120/135/145/160/180、效果命中、效果抵抗、暴擊率 ≥70%、護盾持有、召喚物／憶靈在場人數）。
3. **敵方三層 AI 架構（2,791 個敵人原型）**：
   - **第一層：原生專屬首領 AI（`enemies.ts`）**：針對機制最複雜的 4 大首領家族（**呼雷＋狼群／召集佇列／月狂倒數**、**詭弈砂金＋本體隱藏 `untargetable` 與骰子賭局**、**可可利亞 P2＋冰槍召喚與蓄力打斷**、**傑帕德＋鎖定／反擊架勢防重入**）編寫完整狀態機。
   - **第二層：宣告式行為腳本（`bossScript.ts` + `bossScripts/setA..setF.ts`）**：**78 份腳本覆蓋 151 個終局高頻首領／精英／小怪 ID**。每份腳本逐字聲明原始 `ParamList`，執行前由 `verifyBossScript` 自動比對爬取資料（失配即安全退回第三層），支援單體／擴散／全體／彈射／橫掃／分攤、蓄力（含弱點擊破打斷）、行動延後、賦予笑點、有數值 Debuff 與隊友倒下立即行動（`onAllyDown`），並具備 `auditBossScriptAI` 與 `ConfigAI` 原始決策交叉稽核能力。
   - **第三層：資料驅動通用 AI（`enemyKit`）**：其餘 2,600+ 原型使用官方基礎三圍／韌性／弱點／Wiki 抗性，並依 Wiki 技能 TAG（單攻／擴散／群攻／減速／灼燒）與多階段技能組執行標準週期出招。
4. **四大終局模式規則引擎（103 期場景＋208 條 `MazeBuff`）**：
   - 由 `scenario{Endgame,Moc,Fiction,FictionExtras,Doom,Peak}.ts` 按 `MazeBuff` ID 或「名稱＋經核對固定措辭」精確匹配，參數一律讀取 `endgame.json` 的 `ParamList`，並輸出結構化的 `ScenarioEffectSupportInfo`（已建模／部分建模／未建模條款明細）供前端透明展示。

### 4.4 Beam Search 最優行動尋優器（`packages/optimizer`）

- **搜尋空間與深度控制**：以玩家決策點（回合內戰技／普攻＋目標選擇，以及窗口期終結技插入）為展開節點；預設 `beamWidth = 24`、`maxDepth = 60`、`maxAv = 20000`。敵方回合、召喚物自動行動與終結技插入不消耗玩家回合深度（由 `autoBudget = 40` 防護無限迴圈）。
- **`keepTurn` 回合內展開（`turnContinuations`）**：針對青雀抽牌、飲月強化、刃地獄變、Archer 連射等「不結束回合」技能，在單一搜尋層內做局部展開（上限 `MAX_KEEP_TURN_STEPS = 8`）直到產生真正推進回合的終止動作，避免耗盡全域搜尋深度。
- **語意狀態指紋去重（`stateFingerprint`）**：將當前 AV、SP、笑點、雙方各單位量化後的 HP／能量／韌性／階段／AV／狀態與護盾、以及各角色模組專屬 `state` 序列化為緊湊指紋（忽略純統計與日誌欄位），合併不同操作順序抵達的等價戰鬥狀態。
- **尾段 Auto Rollout 與保底契約**：搜尋觸及深度上限仍未結束戰鬥時，對 Beam 內候選方案執行 `simulatePlan` 自動尾段推演，並始終與開場就交由 `autoDriver()` 跑完的 `autoBaseline` 比對——**從演算法上保證尋優輸出的方案絕不會比全自動模擬更慢或總傷更低**。

### 4.5 Web 互動實驗室與雙入口分包（`apps/web`）

- **一站式配置與診斷工作台**：提供角色搜尋與「已保存配置（`localStorage`）」管理、E0–E6／奇緣星魂／角色加強一鍵切換、逐件遺器編輯、屬性來源逐列拆解、**配速斷點分析面板**（單次自然 AV、前 4 次自然行動時刻、0T–3T 速度斷點表、拉條／推條係數參考）、**套裝門檻即時綠勾檢核**，以及四大終局模式 103 期一鍵匯入（含異相仲裁「三騎士 → 將殺王棋 → 絕境」連續挑戰）。
- **星穹風格行動軸舞台與逐擊乘區明細**：左側即時行動軸、中央對戰舞台（HP／能量／韌性／階段／Buff 圖標）、下方可跳步行動方案表與逐步回放器；點擊任一單位或傷害記錄即可展開完整面板與 **9 大傷害乘區逐項數值明細**。
- **雙入口共享分包與非阻塞 Worker**：`vite.config.ts` 將主頁 `index.html` 與 `optimizerWorker.ts` 設為同一次 Rollup 建置的兩個入口，共用引擎、資料分片與角色行為 chunk，使 `dist/web` 總 JS 體積由 34.9 MB 降至 **17.7 MB**（首屏 gzip 約 **341 KB**），並將耗時的 Beam Search 隔離於背景執行緒。

---

## 5. 現況覆蓋率基線與已知邊界總表

| 維度 | 目前實測完成度（2026-12-30） | 現存主要邊界／待完熟缺口（詳見 `COMPLETION_SPEC.md`） |
|---|---|---|
| **原始資料與校驗** | **1,866 / 1,866 檔** hash 驗證；**56 張** Dimbreath `ExcelOutput` 表載入並交叉驗證通過；M1 `build-data` 已生成 `elation.json`、`servants.json`（7 名憶靈）、`promotionCurves.json`（95 角色／174 光錐）、`statusMeta.json`（3,630 條）、`monsterExtra.json`（10 組額外階段）與欄位來源 `provenance.json` | `statusMeta` 與 `monsterExtra` 目前為查詢 API／已生成資料，尚未全面驅動敵人 AI 的驅散與階段規則（M3） |
| **我方角色／加強／奇緣** | **101 / 101** 可玩角色 ID、**10 / 10** 角色加強、**3 / 3** 奇緣星魂、全體憶靈與 6 名獨立召喚物 | 個別角色細部近似（如銀狼LV.999 全滅後新敵入場續放、衣匠動態速度核對）；助戰技手動窗口已可用於姬子•啟行，但 UI／尋優尚未接入；模擬器配裝仍固定等級，成長曲線 API 已就緒 |
| **光錐與遺器** | **174 / 174** 光錐完整行為、**64 / 64** 遺器套裝與動態門檻 | 光錐等級固定 Lv80（1–80 曲線已生成）；遺器尚未提供副詞條合法總跳數／升級路徑檢核器 |
| **戰鬥引擎核心** | 9 乘區＋7 屬性擊破／超擊破／真實／歡愉／阿哈時刻、`resumeAv`、`effectOwner`、LIFO 淨化與 `uncleanseable`；M2 完成雙向驅散、`statusRemoved`、憶靈／反擊易傷、多源弱點、`spawnDynamicEnemy`、助戰窗口、`SpecialGaugeSpec`、`runMonteCarlo` | 終局模式尚未使用動態刷怪與完整計分（M4）；部分角色與 HP 跨單位近似待收斂（M5） |
| **敵方 AI 與首領** | **2,791** 原型數值；**4 大原生首領家族**；**78 份宣告式腳本（151 個終局怪物 ID）**；`auditBossScriptAI` 稽核 API；砂金賭局增益／減益已套用實際 `VULN`／`DMG_P` 乘區 | `bossScripts` 仍為固定線性循環（尚未啟用 `ConfigAI` 條件式決策軸）；缺敵方召喚／自身增益／百分比扣血／鎖血轉階段與豐富專屬負面池；剩餘終局敵人仍走通用 AI（M3） |
| **四大終局模式** | **103 期**陣容與 **208 條 `MazeBuff`**；混沌 30/38 期、虛構 7 主題＋36 具名效果、末日 24 期、異相 103/103 行＋27 插件；末日賽季憶靈技／反擊／戰技易傷已接入乘區 | 缺**虛構敘事無限增援與 0–40,000 積分結算**、**末日幻影剩餘 AV 計分與回血**、**混沌 6 期撲滿召喚與離神**、**虛構 24 個迷音／怪誕逸聞效果**，以及 V8/V9 推定常數實測校準（M4） |
| **尋優器與前端體驗** | Web Worker 背景 Beam Search、語意指紋去重、Auto 保底、雙入口共享 chunk（首屏 ~341 KB gzip） | Worker 尚無細粒度進度串流與「中斷並保留當前最佳解」；多同構小怪尚無對稱目標剪枝；首屏仍同步載入 `enemies.json`／`characters.json`；缺 JSON／URL 分享與雙方案 A/B 對比 |

---

## 6. 專案文件導覽索引

- **[PROJECT_OVERVIEW.md](PROJECT_OVERVIEW.md)**（本文件）：專案全景演進脈絡、系統架構與現況邊界總覽。
- **[COMPLETION_SPEC.md](COMPLETION_SPEC.md)**：從目前 V16 基線推進至 **v1.0 專案完整完成態** 的分階段工程規格書與驗收標準。
- **[COVERAGE.md](COVERAGE.md)**：101 名角色、10 名加強版、174 支光錐、64 套遺器與敵人腳本的逐項已建模清單。
- **[GAPS.md](GAPS.md)**：尚未建模與近似機制的專項盤點報告。
- **[VALIDATION.md](VALIDATION.md)**（§1–§95）：公式對標依據、歷次開發批次明細與逐角色近似註記。
- **[EXCEL_DATA.md](EXCEL_DATA.md)**：Dimbreath 56 張官方 `ExcelOutput` 設定表結構、欄位對照與限制說明。
- **[TEXT_AUDIT_2026-12-29.md](TEXT_AUDIT_2026-12-29.md)**：全 101 名角色＋10 名加強版官方技能文本逐條稽核報告。
- **[V15_1_BASELINE.md](V15_1_BASELINE.md)** / **[V16_DEVELOPMENT_PLAN.md](V16_DEVELOPMENT_PLAN.md)**：本機驗證流程規範與 V16 敵方 AI 深化開發紀錄。
