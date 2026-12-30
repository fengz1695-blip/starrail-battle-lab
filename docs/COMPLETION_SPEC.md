# 星穹鐵道 戰鬥實驗室 — 專案完整完成規劃規格書（v1.0 Completion Specification）

> **規格基準**：2026-12-30（V16 開發分支 `dev/v15.1-baseline-v16`，本機 `96 檔 / 1,025 項測試` 全綠；Sprint 1 的 M1＋M2 已完成，實作記錄見 §4.2.5）  
> **前置全景文件**：[PROJECT_OVERVIEW.md](PROJECT_OVERVIEW.md)  
> **對照現況清單**：[COVERAGE.md](COVERAGE.md)、[GAPS.md](GAPS.md)、[VALIDATION.md](VALIDATION.md)、[EXCEL_DATA.md](EXCEL_DATA.md)、[V16_DEVELOPMENT_PLAN.md](V16_DEVELOPMENT_PLAN.md)

本規格書定義《星穹鐵道 戰鬥實驗室》（`starrail-battle-lab`）從目前「角色／光錐／遺器 100% 註冊、四大終局賽季匯入、78 份首領腳本」的 **V16 開發基線**，推進至 **v1.0 專案完整完成態（Project Complete Release）** 的完整技術藍圖、介面契約、分階段實施路徑與量化驗收標準。

---

## 1. v1.0「專案完整完成」總體定義與範疇邊界

### 1.1 完成定義（v1.0 Definition of Done）

當以下**六大工程閉環**全數達標並通過本機品質門檻時，專案即宣告達成 **v1.0 完整完成態**：

1. **資料單一真相源閉環（Data Single-Source-of-Truth）**：已爬取驗證的 Dimbreath 官方 `ExcelOutput` 設定表正式接入 `tools/build-data/index.ts` 主建置管線，直接產出憶靈技能、歡愉常數、狀態可驅散性、首領專屬參數與 1–80 級成長曲線；所有欄位皆在 `provenance.json` 標註資料來源層級，消除手抄占位值。
2. **戰鬥引擎底層原語閉環（Engine Primitive Completeness）**：補齊敵方增益（Enemy Buff）與雙向驅散、狀態移除事件（`statusRemoved`）、憶靈技與反擊獨立傷害標籤／易傷乘區、多來源弱點植入獨立計時、戰鬥中動態生成未預建敵人（`spawnDynamicEnemy`）、助戰技決策窗口、統一特殊計量協議與多種子蒙地卡羅統計評估器。
3. **敵方條件式 AI 與首領機制閉環（Enemy Conditional AI & Boss Fidelity）**：完成 `ConfigAI` 可驗證條件式決策軸執行器；收斂呼雷、詭弈砂金、可可利亞、傑帕德 4 大原生首領剩餘候選項；擴充 `bossScripts` 支援敵方召喚／自身增益／百分比傷害／鎖血轉階段與完整專屬負面池，使 103 期終局有原始技能資料的首領與精英腳本覆蓋率達 **≥ 95%** 且 `bossScriptReport()` 零失配。
4. **四大終局模式 100% 規則與計分閉環（Endgame Rules & Scoring）**：完整實作虛構敘事「無限波次增援＋首領連動扣血＋0–40,000 積分結算」、末日幻影「首領幻影韌性／回血／憶靈反擊易傷＋0–4,000 剩餘 AV 計分」、混沌回憶「撲滿召喚 6 期＋離神＋滿星輪數判定」、虛構與異相剩餘有表可查的效果／插件，並將所有推定常數集中治理。
5. **角色／裝備高保真收斂與養成維度閉環（Kit Fidelity & Progression）**：收斂 [VALIDATION.md](VALIDATION.md) 中高影響力角色與憶靈近似項；支援角色與光錐 **1–80 級與各突破階級**面板計算；提供遺器副詞條合法跳數／滾動校驗器與自訂全局 Buff（模擬宇宙／活動環境）注入入口。
6. **尋優演算法、前端極致瘦身與發布工程閉環（Optimizer, UX & Release Engineering）**：尋優器支援 Worker 細粒度進度串流、隨時中斷並保留當前最佳方案、同構目標對稱剪枝與模式專屬積分目標函數；前端首屏 JS gzip 由 ~341 KB 壓降至 **< 150 KB**；支援配隊／方案 JSON & URL 分享、雙方案 A/B 同屏對比，以及 `validate:docs` 自動化文件數字一致性守門。

### 1.2 明確不做清單與不變契約（Non-Goals & Invariants）

- **不模擬場外 3D 大世界與帳號經濟**：不實作大世界探索移動、開怪距離判定、抽卡機率模擬、開拓力規劃或模擬宇宙事件樹／奇物背包 UI（僅透過結構化全局 Buff 注入插槽支援戰鬥內數值模擬）。
- **嚴守「不臆造未證實參數」鐵律**：若某敵人（如 `8003060` 虛構集合體在 `ExcelOutput` 中 `ParamList` 為空）或某舊期環境文字在全部官方設定表中均無對應數值，**完成態的正確行為是保持顯式標註 `unmodelled` 並於 UI 透明揭露原因**，絕不編造假數字湊成「100% 字面覆蓋」。
- **不繞過存取控制與不依賴外部 CI**：不爬取設有反爬蟲／服務條款禁止之站點；維持純本機驗證門檻（`npm test`、`npm run typecheck`、`npm run build`、`npm run validate:data`、`npm run validate:docs`），不引入 GitHub Actions。

---

## 2. 現存缺口全景矩陣（Comprehensive Gap Matrix）

| 缺口編號 | 所屬層級 | 現存缺口描述 | 現況根因／涉及位置 | 目標里程碑 | 前置依賴 |
|---|---|---|---|---|---|
| `GAP-DATA-01` | 資料管線 | 憶靈基礎面板公式與憶靈技倍率未由官方表直接生成，現散落於各記憶角色 kit 硬編碼 | `tools/build-data/index.ts` 尚未讀取憶靈 `ExcelOutput` 表 | **M1** | 無 |
| `GAP-DATA-02` | 資料管線 | 歡愉等級基底曲線、升格常數與歡愉技表尚未產出獨立生成檔 | `Elation*` 5 張表僅接了 `validate:data` | **M1** | 無 |
| `GAP-DATA-03` | 資料管線 | 角色與光錐僅輸出 Lv80 滿級面板，特殊計量角色的 `maxSp` 存在占位值（如遐蝶 120、昔漣 24、銀狼999 60） | `AvatarPromotionConfig`／`EquipmentPromotionConfig` 未輸出成長段係數 | **M1** | 無 |
| `GAP-DATA-04` | 資料管線 | 狀態可驅散性（`CanDispel`）與怪物專屬機制參數未接入生成資料 | `StatusConfig`／`MonsterStatusConfig`／`MonsterUniqueConfig` 未進 `generated/` | **M1** | 無 |
| `GAP-DATA-05` | 資料管線 | 各欄位缺少統一的來源可信度標記（官方表 vs 官方 Wiki vs 社群 Wiki vs 手動覆寫） | `provenance.json` 僅記錄檔案級來源，未記錄實體欄位回退層級 | **M1** | 無 |
| `GAP-ENG-01` | 戰鬥引擎 | 無敵方增益（Enemy Buff）與雙向驅散原語，佩拉／羅剎／盧卡／光錐 21031 驅散空轉 | `packages/engine/src/{status,combat}.ts` 僅實作我方淨化 `cleanse` | **M2** | `GAP-DATA-04` |
| `GAP-ENG-02` | 戰鬥引擎 | 狀態到期／被驅散／被覆寫時不派發事件，部分 kit（如緋英 A3）需靠快照輪詢偵測歸零 | `BattleEvent` 缺少 `statusRemoved` 事件 | **M2** | 無 |
| `GAP-ENG-03` | 戰鬥引擎 | 缺「憶靈技（`memosprite`）」與「反擊（`counter`）」獨立傷害標籤及對應增傷／易傷乘區 | `DamageKind` 與 `StatKey` 未拆分憶靈技與反擊，衣匠暫借 `fua` | **M2** | 無 |
| `GAP-ENG-04` | 戰鬥引擎 | 多角色植入同屬性弱點時共用 `implantedWeaknesses`，單一來源到期可能誤刪他源弱點 | `UnitState.implantedWeaknesses` 為無引用計數集合 | **M2** | 無 |
| `GAP-ENG-05` | 戰鬥引擎 | 無法在戰鬥中途動態生成開戰前未預先宣告的敵方原型單位 | `BattleState.units` 與 `UnitDef[]` 於 `createBattle` 固定長度 | **M2** | 無 |
| `GAP-ENG-06` | 戰鬥引擎 | 助戰技（姬子•啟行／光錐 23060）僅以自動事件觸發，無獨立手動／尋優決策窗口 | `BattleDriver` 僅有 `ults` 與 `action` 兩種決策點 | **M2** | 無 |
| `GAP-ENG-07` | 戰鬥引擎 | 特殊計量角色各自覆寫 `maxEnergy`／kit state，缺統一宣告式資源隔離契約 | `hasEnergyGauge` 為名單判斷而非 `Kit` 原生屬性規格 | **M2** | `GAP-DATA-03` |
| `GAP-ENG-08` | 戰鬥引擎 | 效果命中、盲盒抽獎、受擊落點等非暴擊隨機性僅單種子抽樣，無統計分佈評估 | `critMode: 'expected'` 僅對暴擊取期望值 | **M2** | 無 |
| `GAP-AI-01` | 敵方 AI | 78 份 `bossScripts` 一律走固定線性 `rotation`，未支援 `ConfigAI` 條件分支 | `bossScript.ts` 無條件節點執行器 | **M3** | **M1**, **M2** |
| `GAP-AI-02` | 敵方 AI | 呼雷、詭弈砂金、可可利亞、傑帕德 4 大原生首領仍有部分參數映射候選與邊界待收斂 | 見 [V16_DEVELOPMENT_PLAN.md](V16_DEVELOPMENT_PLAN.md) V16.2 清單 | **M3** | **M1**, **M2** |
| `GAP-AI-03` | 敵方 AI | `bossScript.ts` 缺自身增益、動態招怪、生命百分比傷害、鎖血轉階段與豐富專屬負面池 | 敵方無 Buff 系統與動態招怪原語支撐 | **M3** | `GAP-ENG-01`, `GAP-ENG-05` |
| `GAP-AI-04` | 敵方 AI | 103 期終局場景中仍有部分高頻精英與小怪未建立宣告式行為腳本，退回通用預算 AI | `bossScripts/setA..setF.ts` 目前覆蓋 151 個怪物 ID | **M3** | `GAP-AI-01`, `GAP-AI-03` |
| `GAP-MODE-01` | 終局模式 | 虛構敘事缺「持續波次補怪／無限增援、擊殺連動扣首領血量、0–40,000 積分結算」 | `battle.ts` 與 `scenarioFiction.ts` 僅按一般有限多波戰鬥處理 | **M4** | `GAP-ENG-05` |
| `GAP-MODE-02` | 終局模式 | 末日幻影缺「回血擊破獎勵、憶靈技／反擊易傷、首領幻影專屬韌性鎖、0–4,000 剩餘 AV 計分」 | `scenarioDoom.ts` 缺對應乘區與結算器 | **M4** | `GAP-ENG-03` |
| `GAP-MODE-03` | 終局模式 | 混沌回憶 6 期撲滿召喚、`1004` 離神、`1025` 博徒困境未建模，6 期部分建模，缺滿星判定 | `scenarioMoc.ts` 無法動態刷出撲滿且缺狀態表參數 | **M4** | `GAP-DATA-04`, `GAP-ENG-05` |
| `GAP-MODE-04` | 終局模式 | 虛構 24 個依賴迷音／怪誕逸聞／回音固定傷害的具名效果與異相部分綁定插件未建模 | 缺等級基礎傷害表映射與跨模組綁定鉤子 | **M4** | **M1**, **M3** |
| `GAP-MODE-05` | 終局模式 | V8／V9 多項推定參數分散於各 `scenario*.ts` 常數，缺集中查閱與校準覆寫表 | 無統一 `endgameAssumptions.ts` 註冊中心 | **M4** | 無 |
| `GAP-KIT-01` | 角色／裝備 | 個別角色細部近似（銀狼999 新敵續放、衣匠動態速度、小伊卡受擊／額外回合倒數、真珠／爻光／砂金戲浪憶靈光環邊界等） | 見 [VALIDATION.md](VALIDATION.md) §70–§92 近似紀錄 | **M5** | **M1**, **M2** |
| `GAP-KIT-02` | 角色／裝備 | 角色與光錐等級固定 Lv80，無法模擬低等級（如 Lv1 輔助／特定控速控血配裝） | `packages/data` 與 `team.ts` 僅讀滿級靜態值 | **M5** | `GAP-DATA-03` |
| `GAP-KIT-03` | 角色／裝備 | 遺器編輯器未檢核副詞條總跳數上限（+15 合法 8–9 詞、單詞 ≤6 跳、主副不重複） | `equipment.ts` 與 `App.tsx` 直接加總任意輸入值 | **M5** | 無 |
| `GAP-KIT-04` | 角色／裝備 | 無結構化「自訂全局 Buff／開戰初始狀態」入口（無法快捷模擬差分宇宙祝福或活動關卡加成） | `ScenarioConfig` 僅提供粗粒度增減傷／血攻倍率滑桿 | **M5** | **M2** |
| `GAP-UX-01` | 尋優與前端 | Beam Search Worker 無細粒度進度回報，取消搜尋直接 `terminate()` 導致已搜得局部最佳解遺失；多同構小怪無對稱剪枝 | `packages/optimizer/src/index.ts` & `optimizerWorker.ts` 為單次同步回傳 | **M6** | **M2**, **M4** |
| `GAP-UX-02` | 尋優與前端 | 前端首屏 gzip ~341 KB，因 `App.tsx` 靜態引入完整 `enemies.json`（460 KB）與共用行為包（221 KB） | 資料索引未與完整數值分離，重型視圖未做 `React.lazy` 拆分 | **M6** | **M1** |
| `GAP-UX-03` | 尋優與前端 | 僅支援本機 `localStorage` 保存單角色，缺整隊＋場景＋行動方案匯出／分享碼、Fribbels 匯入與雙方案 A/B 對比 | `apps/web` 尚未設計標準化序列化 Schema 與 Diff 視圖 | **M6** | **M4**, **M5** |
| `GAP-UX-04` | 工程治理 | `README.md`、`COVERAGE.md`、`GAPS.md`、`VALIDATION.md` 的統計數字靠人工同步，易產生版本漂移 | 缺少 `tools/validate/docs.ts` 自動稽核腳本 | **M6** | **M3**, **M4**, **M5** |

---

## 3. 里程碑依賴拓撲與執行順序

```mermaid
flowchart LR
  M0["現況基線 V16 (96 檔 / 1,025 測試)"]
  M1["M1: 官方 ExcelOutput 全面接入 build-data"]
  M2["M2: 戰鬥引擎 v1.0 底層原語補完"]
  M3["M3: 敵方條件式 AI 與首領全覆蓋"]
  M4["M4: 四大終局模式 100% 規則與計分閉環"]
  M5["M5: 角色/裝備近似收斂與 1-80 級養成維度"]
  M6["M6: 尋優串流剪枝、首屏 <150KB 與 v1.0 發布工程"]

  M0 --> M1
  M0 --> M2
  M1 --> M2
  M1 --> M3
  M2 --> M3
  M1 --> M4
  M2 --> M4
  M3 --> M4
  M1 --> M5
  M2 --> M5
  M4 --> M6
  M5 --> M6
  M3 --> M6
```

**關鍵路徑說明**：
- **第一梯隊（基礎設施解鎖）**：**M1（資料層）** 與 **M2（引擎層）** 可高度並行啟動（M2 僅 `dispelable` 預設查表與統一特殊計量上限依賴 M1 輸出的 JSON Schema）。
- **第二梯隊（領域模型完熟）**：M1＋M2 完成後，**M3（敵方 AI 與首領）**、**M4（終局模式計分與剩餘賽季）**、**M5（角色／裝備高保真與養成）** 三線並進；其中 M4 的異相首領插件會複用 M3 補齊的首領腳本鉤子。
- **第三梯隊（體驗與工程收官）**：**M6** 整合 M4 的模式積分函數與 M1 的輕量索引分片，完成尋優器升級、首屏瘦身、A/B 對比與自動化文件守門，正式簽核 **v1.0**。

---

## 4. 六大里程碑詳細工程規格（M1 ～ M6）

---

### Milestone M1：官方 `ExcelOutput` 設定表全面接入 `build-data`

- **解決缺口**：`GAP-DATA-01`、`GAP-DATA-02`、`GAP-DATA-03`、`GAP-DATA-04`、`GAP-DATA-05`
- **設計目標**：將 Dimbreath `ExcelOutput` 從「事後驗證參考」提升為「建置期主資料源」，以官方表消除手抄參數與占位值，同時保留繁體中文譯名（StarRailRes）與 4.8 聯動角色（米遊社／Bilibili Wiki）的明確回退鏈。

#### 4.1.1 技術規格與生成資料結構變更

1. **憶靈官方資料表擷取與生成（`servants` 資料集）**：
   - 於 `tools/crawl/dimbreath-excel.ts` 檢核並納入憶靈相關 `ExcelOutput` 表（如 `AvatarServantConfig.json`、`AvatarServantSkillConfig.json`；若 4.8 快照命名不同則於 `EXCEL_DATA.md` 登記實際表名並寫入 `manifest.json`）。
   - 於 `characterDetailShards` 中為每位記憶命途角色擴充結構化 `servant?: ServantData`（含憶靈 ID、官方名稱、基礎速度／繼承公式係數、基礎生命／繼承公式係數、嘲諷權重、全部憶靈技與憶靈天賦逐級 `ParamList`、削韌值與回能值）。
2. **歡愉系統官方參數表（`packages/data/src/generated/elation.json`）**：
   - 由 `ElationBasicLevelDamage`（Lv1–100 曲線）、`ElationBattleConstCommon`、`ElationSkill`、`ElationBattleModifiedAvatar` 建置產出型別化 `elation.json`，供引擎 `damage.ts` 與 `packages/kits/src/elation.ts` 按攻擊者實際等級（Lv1–80）查表計算歡愉基礎傷害，取代固定 Lv80 常數。
3. **1–80 級角色與光錐成長曲線（`promotionCurves`）**：
   - 由 `AvatarPromotionConfig` 與 `EquipmentPromotionConfig` 擷取每突破階段（Ascension 0–6）的 `{ maxLevel, hpBase, hpAdd, atkBase, atkAdd, defBase, defAdd, spdBase, critRate, critDmg }`，寫入輕量成長分片；
   - 修正特殊計量角色（黃泉 1308、飛霄 1220、白厄 1408、遐蝶 1407、昔漣 1415、星神★阿哈 1511、銀狼LV.999 1506）的 `spNeed`／能量上限欄位語意，於生成資料明確拆分為 `energyGauge: { kind: 'standard', maxEnergy } | { kind: 'special', label, threshold, maxCap }`；長夜月【憶質】與知更鳥•晴歌【氣氛值】是 kit 內獨立資源，不屬於能量槽。
4. **狀態元資料與怪物專屬設定（`statusMeta.json` & `enemyDataShards` 擴充）**：
   - 由 `StatusConfig` 與 `MonsterStatusConfig` 匯出狀態元資料（`statusType: 'Buff' | 'Debuff' | 'Other'`、`canDispel: boolean`、`maxLayer: number`、`readParamList`）；
   - 由 `MonsterUniqueConfig`、`MonsterSkillUniqueConfig`、`MonsterAtlasExtraPhase`、`DifficultyAdjustmentStage` 補充首領額外階段與專屬機制參數至 `enemySkillShards`。
   - **混淆欄位防護**：對 4.8 快照中巢狀鍵名遭混淆的 `StageConfig.StageConfigData` 與 `StageInvasionConfig.MonsterInvasionList`，維持唯讀記錄於 `EXCEL_DATA.md`，**禁止硬猜混淆鍵名寫入模擬邏輯**。
5. **欄位級溯源標記（Field-Level Provenance）**：
   - 擴充 `provenance.json`，為每名角色／光錐記錄數值來源層級：`'dimbreath_excel'` > `'miyoushe_official'` > `'starrailres'` > `'biligame_community'` > `'manual_override'`（例如 4.8 ZZZ 聯動 `1514`／`1515`／`23066`／`23067` 明確標記為 `'miyoushe_official' + 'biligame_community'`）。

#### 4.1.2 涉及檔案

- 修改：`tools/crawl/dimbreath-excel.ts`、`tools/build-data/index.ts`、`tools/validate/data.ts`、`packages/data/src/index.ts`、`docs/EXCEL_DATA.md`
- 新增生成檔：`packages/data/src/generated/{elation.json, statusMeta.json, promotionCurves.json}`

#### 4.1.3 驗收標準（Acceptance Criteria）

- [x] `npm run build:data` 與 `npm run validate:data` 100% 通過，所有新增原始檔寫入 `manifest.json` 並通過 SHA-256／blob SHA 檢驗（實作於 `tools/build-data/dimbreath-tables.ts` 與 `index.ts`；未新增原始檔，沿用既有 444 檔 Dimbreath manifest，`validate:data` 1,866/1,866 通過）。
- [x] `computeCharacterStats(id, { level: 80, ascension: 6 })`（別名包裝 `computeCharacterBaseStats(characterId, level, ascension)`）與現行 Lv80 滿級面板對全體角色誤差 `< 1e-4`；Lv1／Lv20／Lv60 突破前後數值與 `AvatarPromotionConfig` 精確吻合（`m1m2Foundation.test.ts`）。
- [x] 記憶命途角色的憶靈技能倍率可直接由 `loadCharacterDataForIds` 讀取，並通過與現有 kit 常數的一致性回歸測試（7 名憶靈寫入 `servants.json` 與角色詳情分片；`getServantData`／`loadServantCatalog` 測試覆蓋衣匠、迷迷等）。

---

### Milestone M2：戰鬥引擎 v1.0 底層機制補完

- **解決缺口**：`GAP-ENG-01` ～ `GAP-ENG-08`
- **設計目標**：保持 `packages/engine` 零外部依賴與 `structuredClone` 純 JSON 狀態特性的前提下，補齊最後 8 項通用戰鬥原語。

#### 4.2.1 核心型別與 API 規格

```ts
// 1. 雙向驅散與狀態移除事件 (packages/engine/src/types.ts & combat.ts)
export interface StatusSpec {
  // ...既有欄位
  /** 是否允許被我方淨化（Debuff）或被敵我驅散（Buff）；預設讀取 statusMeta 或 true */
  dispelable?: boolean;
  /** 弱點植入專屬：綁定植入的元素，支援多來源引用計數，最後一個同元素狀態移除時才撤除該植入弱點 */
  implantedElements?: readonly Element[];
}

// BattleEvent 新增：
// | { type: 'statusRemoved'; target: number; statusId: string; kind: StatusKind; reason: 'expire' | 'cleanse' | 'dispel' | 'clear' | 'replace'; prevStacks: number }

// Ctx 新增：
// dispelBuff(target: number, count?: number): number; // 按 LIFO 移除敵方或目標身上 dispelable !== false 且 kind === 'buff' 的狀態
// spawnDynamicEnemy(def: UnitDef, opts?: { position?: number; inheritWaveMult?: boolean }): number | null; // 戰鬥中動態刷怪

// 2. 傷害細分標籤與獨立乘區 (packages/engine/src/types.ts)
// StatKey 新增：
// | 'MEMOSPRITE_DMG_P' | 'MEMOSPRITE_VULN'
// | 'COUNTER_DMG_P'    | 'COUNTER_VULN'
// HitTag 標準化：'memosprite' | 'counter' | 'assist' | 'coordinated'

// 3. 助戰技決策窗口 (packages/engine/src/battle.ts)
export interface BattleDriver {
  ults(battle: Battle, nextUnit: number): number[];
  /** 可選：在窗口期決定是否施放已就緒的助戰技 */
  assists?(battle: Battle, nextUnit: number): AssistCommand[];
  action(battle: Battle, unit: number): ActionCommand;
}

// 4. 統一特殊資源計量協議 (packages/engine/src/kit.ts)
export interface SpecialGaugeSpec {
  label: string;
  initial: number;
  ultThreshold: (ctx: Ctx, self: number) => number;
  maxCap: (ctx: Ctx, self: number) => number;
  acceptsExternalEnergy: false;
  /** 「激活終結技」時應填入的目標值（如白厄火種 12、遐蝶新蕊 34000、黃泉殘夢 9、昔漣追憶 24/12） */
  activateFillAmount?: (ctx: Ctx, self: number) => number;
}
```

#### 4.2.2 行為細則與邊界處理

1. **敵方增益與驅散互解**：
   - `ctx.dispelBuff(target, count = 1)` 與 `ctx.cleanse` 對稱：由最新施加往最舊掃描 `kind === 'buff'` 且 `dispelable !== false`（相容舊欄位 `!uncleanseable`）的狀態，移除後呼叫 `ctx.touch(target)` 並派發 `statusRemoved`（`reason: 'dispel'`）。
   - 立即接通：**佩拉戰技**（含 **佩拉 E2** 解除增益後速度 +10% 2 回合，消滅 [COVERAGE.md](COVERAGE.md) 中唯一略過的星魂！）、**羅剎終結技**（解除敵方全體各 1 個增益）、**盧卡戰技 A2**（解除目標 1 個增益）、**光錐 `21031` 重返幽冥**（暴擊後固定機率解除目標 1 個增益）。
2. **多來源弱點植入獨立計時**：
   - `UnitState` 以當前所有存活 `StatusInstance.implantedElements` 的聯集動態推導有效植入弱點（並向下相容直接呼叫 `ctx.implantWeakness` 時自動掛載隱藏狀態），確保銀狼、流螢、那刻夏、Archer E2、波提歐同時植入同屬性弱點時互不誤刪。
3. **動態敵方實體生成（`spawnDynamicEnemy`）**：
   - 當場上存活敵人數 `< maxEnemiesOnField`（預設 5）時，允許在 `Battle.defs` 與 `BattleState.units` 動態註冊新敵方槽位（或在開戰時支援無上限動態擴充陣列），自動初始化面板、計算初始 AV、重排存活敵方站位並觸發 `enemySummon` 與 `enemyEnter`（確保椒丘結界、銀狼 E2、銀狼LV.999 E1/E6、長夜月結界等進場光環自動生效）。
   - 注意：`cloneBattle` 因只對 `b.st` 做 `structuredClone`，動態追加的 `UnitDef` 須以純 ID 查表或存入不可變共享池 `b.dynamicDefs` 並由 `UnitState.defIndex` 索引，保證尋優分支之間**絕不互相污染 `defs` 陣列**！
4. **多種子蒙地卡羅評估器（`packages/engine/src/monteCarlo.ts`）**：
   - 新增純函式封裝 `runMonteCarlo({ create, driver, seeds })`：以一組確定性種子（例如預設 32 或 100 組固定 Halton／splitmix32 種子）執行獨立模擬，彙總輸出 `{ winRate, avP10, avP50, avP90, avMean, totalDamageMean, totalDamageStd }`，不破壞單場 `createBattle` 的位元確定性。

#### 4.2.3 涉及檔案

- 修改：`packages/engine/src/{types.ts, status.ts, damage.ts, combat.ts, battle.ts, state.ts, kit.ts, index.ts}`
- 新增：`packages/engine/src/monteCarlo.ts`、`packages/kits/src/m1m2Foundation.test.ts`（原規劃的 `engine-v1.test.ts` 併入此檔）
- 連動接通：`packages/kits/src/{characters.ts, helpers.ts, aha.ts, castorice.ts, cyrene.ts, feixiao.ts, phainon.ts, yinlang.ts, himekoNova.ts, lightConeAdditional7.ts, scenarioDoom.ts, scenarioEndgame.ts, team.ts}`（佩拉／E2、羅剎、盧卡、重返幽冥 21031、`SpecialGaugeSpec` 遷移、手動助戰窗口、末日易傷）

#### 4.2.4 驗收標準（Acceptance Criteria）

- [x] 佩拉戰技＋E2、羅剎終結技、盧卡 A2、光錐 21031 對持有可驅散 Buff 的敵人能精確移除最新增益並觸發對應後續加成；對標記 `dispelable: false` 的首領鎖定增益不誤刪（`m1m2Foundation.test.ts`）。
- [x] `cloneBattle` 在含有 `spawnDynamicEnemy` 動態刷怪的尋優分支下做分叉測試，不同分支刷出不同數量敵人時 `Battle` 狀態 100% 隔離無越界錯誤（`m1m2Foundation.test.ts` 覆蓋兩分支不同刷怪數）。
- [x] 憶靈技命中自動帶有 `'memosprite'` 標籤並正確吃入 `MEMOSPRITE_DMG_P` 與 `MEMOSPRITE_VULN`；克拉拉／雲璃／三月七反擊自動帶有 `'counter'` 標籤並吃入 `COUNTER_DMG_P` 與 `COUNTER_VULN`（`m1m2Foundation.test.ts`；末日賽季「忆灵技／反击」條款轉為完整建模）。
- [x] 兩名角色先後對同一敵人植入火弱點（例如 2 回合與 3 回合），2 回合狀態到期時火弱點仍保留至 3 回合狀態結束（`m1m2Foundation.test.ts`；另以 `manualWeaknesses`＋`implantedElements` 覆蓋 Anaxa／Dahlia／Phainon／Peak 與狀態植入的雙向重疊）。

#### 4.2.5 Sprint 1 實作狀態（2026-12-30）

- **M1 已完成**：`tools/build-data/dimbreath-tables.ts` 由 4.8 快照建置 `elation.json`（101 級傷害曲線、5 項常數、73 個技能優先度、6 個特殊頭像）、`servants.json`（7 名憶靈及全部憶靈技逐級參數）、`promotionCurves.json`（95 名角色／174 張光錐）、`statusMeta.json`（3,630 條狀態）、`monsterExtra.json`（10 組額外階段模板＋怪物專屬設定）；`characters.json` 與詳情分片新增 `dataSource`／`energyGauge`／`servantId`／`servant`，`provenance.json` 新增角色與光錐欄位來源層級。角色技能 `ParamList` 優先採用官方 `AvatarSkillConfig`，float32 尾數以 6 位小數還原；`packages/data` 新增對應型別、查詢與 1–80 成長曲線 API。
- **M2 已完成**：引擎加入 `ctx.cleanse`／`ctx.dispelBuff`／`ctx.drainEnergy`／`ctx.spawnDynamicEnemy`、`statusRemoved` 及 `uncleanseable`／`dispelable` 欄位、`MEMOSPRITE`／`COUNTER`／`SKILL` 易傷乘區、狀態／手動雙來源弱點推導、`Driver.assists` 手動助戰窗口、`SpecialGaugeSpec`、`runMonteCarlo`；並接通佩拉／E2、羅剎、盧卡、光錐 21031、銀狼／流螢／那刻夏／Archer E2／波提歐多源弱點、Aventurine 賭局實際增減益、末日賽季易傷條款與姬子•啟行手動窗口。
- **尚未接上的部分（留待 M3–M6）**：`statusMeta.json` 尚未作為所有敵方狀態 `dispelable` 的執行期自動查表；`monsterExtra.json` 尚未被敵人 AI／首領腳本消費；`spawnDynamicEnemy` 尚無終局模式使用；手動助戰窗口尚未接入 UI／尋優器；最終驗證結果為 `tsc` 0 錯誤、`vitest` 96 檔／1,025 項全綠、`build` 成功、`validate:data` 1,866/1,866 通過。

---

### Milestone M3：敵方條件式 AI 框架與首領機制全覆蓋（V16–V17 完成態）

- **解決缺口**：`GAP-AI-01`、`GAP-AI-02`、`GAP-AI-03`、`GAP-AI-04`
- **設計目標**：將敵方行為從「78 份固定線性腳本＋通用預算 AI」升級為「`ConfigAI` 可驗證條件決策軸＋完整首領專屬狀態／招怪／增益機制」，達成終局實戰級敵方互動。

#### 4.3.1 技術規格

1. **宣告式條件決策軸（`BossDecisionNode` in `bossScript.ts`）**：
   - 在完全向下相容既有 `rotation` 欄位的基礎上，為 `BossPhaseScript` 擴充可選 `decisions?: readonly BossDecisionRule[]`：
     - 支援可由 `ConfigAI` 或技能文本明確佐證的確定性條件謂詞：`isCharged`、`hpBelowRatio`、`activeMinionsBelow`、`selfHasStatus`、`allyTargetHasStatus`、`turnIndexMod`、`oncePerPhase`；
     - 每條規則強制要求填寫 `source: 'config_ai' | 'skill_text' | 'inferred'` 與 `sourceNote`；
     - `auditBossScriptAI()` 自動檢驗所有 `source: 'config_ai'` 的規則是否與爬取的 `aiDecisions`／`aiSkillCycles` 吻合。
2. **`bossScript.ts` 技能動作原語擴充**：
   - `selfBuff`：施加可驅散／不可驅散的敵方自身增益（例如藥王秘傳•煉形者【魔陰身】回血／增攻增益、豐饒靈獸•長右增益、金人司閽懲戒度、承露天人生命上限削減等），直接與我方驅散角色形成戰術互動！
   - `summon`：呼叫 M2 `ctx.spawnDynamicEnemy` 按 `summonIds` 動態召喚指定小怪並遵循場上人數上限。
   - `hpRatioDamage`：依我方目標最大生命值或當前生命值比例造成傷害（解決部分首領百分比扣血技能先前標為 `unmodelled` 的問題）。
   - `energyDrain` / `spDrain`：扣減我方常規能量（自動跳過 `SpecialGaugeSpec` 角色）或戰技點。
   - `phaseGuard`：轉階段鎖血／韌性保護（如未擊破或小怪存活時減傷／韌性鎖定）。
   - **完整敵方專屬負面池與獨立 EHR**：支援敵方施加禁錮、凍結、糾纏、風化、觸電、裂傷、灼燒、降防、降抗、易傷、虛弱、噬命（生命上限降低）、嘲諷／怒火，並按怪物等級曲線套用官方敵方效果命中（EHR）。
3. **四大原生首領收斂（延續 `V16_DEVELOPMENT_PLAN.md` V16.2）**：
   - **呼雷家族**：完成月狂「依呼雷行動計數 vs 行動軸倒數單位」對照校準；核對 `MonsterUniqueConfig`／`SkillP04` 收斂完整呼雷（`2034012`／`2034017`）第三階段召集狼群提速規則（若官方表仍無明確欄位映射則維持顯式註記）。
   - **詭弈砂金**：核對單體／全體賭局切換、骰子點數範圍與敗罰禁錮／倍率細節。
   - **可可利亞 & 傑帕德**：核對冰槍召喚存續／目標優先級與傑帕德召喚護盾／鎖定重排細節。
4. **終局高頻敵人腳本覆蓋擴張**：
   - 統計 `scenarios.json` 103 期終局關卡全部出場敵人 ID，按出場波次數排序，新增 `setG.ts`、`setH.ts`… 補齊所有具備完整 `MonsterSkillConfig.ParamList` 的首領與精英（對 `8003060` 虛構集合體等原始表缺 `ParamList` 者維持明確資料缺口豁免清單）。

#### 4.3.2 涉及檔案

- 修改：`packages/kits/src/{bossScript.ts, enemies.ts}`、`packages/kits/src/bossScripts/{index.ts, setA..setF.ts, README.md}`
- 新增：`packages/kits/src/bossScripts/{setG.ts, setH.ts}` 及對應單元／整場冒煙測試

#### 4.3.3 驗收標準（Acceptance Criteria）

- [ ] `bossScriptReport()` 對全部腳本驗證 `0 mismatch`；`bossScriptAiAudit()` 中所有標記 `rotationSource: 'verified'` 或 `source: 'config_ai'` 之腳本 100% 通過自動稽核。
- [ ] 103 期終局關卡中「具備原始 `ParamList` 的首領與精英級敵人」行為腳本覆蓋率 **≥ 95%**。
- [ ] 藥王秘傳•煉形者等具可驅散增益的敵人，在佩拉／羅剎上場時能被正確解除增益並改變後續戰鬥結算。

---

### Milestone M4：四大終局模式 100% 規則閉環與計分／星數系統

- **解決缺口**：`GAP-MODE-01`、`GAP-MODE-02`、`GAP-MODE-03`、`GAP-MODE-04`、`GAP-MODE-05`
- **設計目標**：完整重現四大終局玩法的核心勝利條件、持續增援與官方積分／星數結算。

#### 4.4.1 各模式完整規格

1. **虛構敘事（Pure Fiction）無限增援與 0–40,000 積分引擎**：
   - **持續補位池（Wave Pool & Endless Minions）**：每波敵人由場景清單建立完整波次佇列，場上低於 5 隻時立即由佇列補位；在最終首領波次，若首領仍在場且波次小怪池耗盡，自動循環刷新該波小怪並將「消滅小怪對首領造成的連動百分比生命扣除」寫入關卡規則（讀取 `ChallengeStory*` 設定表參數，若表外常數則收入 `endgameAssumptions.ts`）。
   - **即時積分計算（`score: 0..40000`）**：按每波總分權重（如第 1 波／第 2 波／第 3 波首領與小怪配分）依敵人損失 HP 比例與擊殺獎勵即時累加積分；全滅首領直接拿滿 **40,000 分**；達到 `TurnLimit`（輪數耗盡）時以當前積分結算（單半場 ≥30,000 分標示達標 3★ 基準線）。
2. **末日幻影（Apocalyptic Shadow）首領幻影與 0–4,000 剩餘 AV 計分**：
   - 接入 M2 的 `MEMOSPRITE_VULN` 與 `COUNTER_VULN`，消滅末日賽季易傷中最後兩項未建模乘區；
   - 核對 `MazeBuff`／`StatusConfig` 補齊擊破獎勵中的「回復生命值」條款（若無表列比例則以可覆寫推定預設回滿或指定比例並標註）；
   - 實作末日幻影單半場計分器：擊敗全階段首領時，`積分 = 首領血量進度分 (最高 2,000) + 剩餘行動值分 (剩餘 AV，最高 2,000)`（上限 4,000 分，單半 ≥3,300 分標示達標 3★ 基準線；公式常數集中於 `endgameAssumptions.ts`）。
3. **混沌回憶（Memory of Chaos）剩餘賽季補完與星數判定**：
   - 利用 M2 `spawnDynamicEnemy` 實作 **6 期撲滿召喚賽季**（`1001`、`1002`、`1003`、`1012`、`1015`、`1020`：波次／輪開始動態刷出次元撲滿，擊殺觸發戰技點回復／拉條／增傷／記憶紊流加段）；
   - 查驗 M1 接入的 `StatusConfig`／`MonsterStatusConfig`，補齊 `1004`【離神】凍結解凍百分比傷害與 `1025`【博徒困境】，並收斂 `1005`、`1013`、`1017`、`1018`、`1023`、`1028` 等 6 期部分建模條款中所有有表可查的子句；
   - 戰鬥結果輸出混沌單半輪數評價（`0T`～`5T` 達單半 3★ 節奏線、`>10T` 超時提示）。
4. **虛構敘事剩餘 24 個具名效果與異相仲裁綁定插件收斂**：
   - 於 `ExcelOutput` 檢索等級基礎傷害表（如 `LevelOutput`／`MazeBuff` 隱藏連結狀態），為【迷音】、【怪誕逸聞】、【回音】、【烏有】、【噱頭】補齊官方公式（若確認該固定值存於未公開伺服器腳本而不在 `ExcelOutput`，則維持誠實標記 `unmodelled` 並於文件載明已查驗過之表名）；補齊膚廓「戰技不耗點」、畫境「追擊削韌效率」、靈知「相鄰削韌」等純引擎機制條款；
   - 補齊異相仲裁中與已建模角色／首領綁定的插件條款，並完善騎士關／王棋／絕境星數判定。
5. **推定常數集中治理（`packages/kits/src/endgameAssumptions.ts`）**：
   - 統一收錄所有設定表未明列、經實戰或文獻推定的環境常數（含預設值、推定依據說明、影響模式與 UI 覆寫開關），讓使用者在前端可一鍵檢視並調整任何推定值。

#### 4.4.2 涉及檔案

- 新增：`packages/kits/src/endgameAssumptions.ts`、`packages/kits/src/endgameScoring.ts`
- 修改：`packages/engine/src/battle.ts`、`packages/kits/src/scenario{Endgame,Moc,Fiction,FictionExtras,Doom,Peak}.ts`、`packages/kits/src/team.ts`

#### 4.4.3 驗收標準（Acceptance Criteria）

- [ ] 虛構敘事 29 期全數支援持續刷怪與 0–40,000 即時積分顯示；在輪數耗盡未全滅首領時仍能精確輸出所得積分。
- [ ] 末日幻影 24 期全數輸出 0–4,000 積分（含剩餘 AV 分），且憶靈技／反擊易傷賽季 100% 轉為「已完整建模」。
- [ ] 混沌回憶 6 期撲滿召喚賽季全數轉為「已建模」，擊殺動態刷出的撲滿能正確發放對應賽季獎勵；全 103 期終局場景自動冒煙測試 100% 通過。

---

### Milestone M5：角色／光錐／遺器近似收斂與養成維度擴充

- **解決缺口**：`GAP-KIT-01`、`GAP-KIT-02`、`GAP-KIT-03`、`GAP-KIT-04`
- **設計目標**：消除因早期引擎限制留下的角色／裝備近似，並開放 1–80 級養成配置與合法性檢核。

#### 4.5.1 技術規格

1. **高優先角色與憶靈近似收斂**：
   - **銀狼LV.999（1506）**：強化普攻 100 段擊殺當前場上全部敵人時，若觸發波次切換或補位新敵入場，保留剩餘段數繼續結算。
   - **記憶命途憶靈細部核對**：對照 M1 憶靈官方表，核對阿格萊雅衣匠速度動態繼承 vs 快照、風堇小伊卡不可被選中／額外回合狀態持續規則、記憶開拓者迷迷動態面板同步。
   - **歡愉命途光環憶靈覆蓋一致性**：逐一核對真珠天賦抵禦值／A2／E1、爻光 E1、砂金•戲浪 E4 官方文本主語（「我方全體」vs「我方角色」），統一對齊 `ctx.teamTargetsOf`。
   - **助戰技角色與光錐**：將姬子•啟行與光錐 `23060` 升級接入 M2 `BattleDriver.assists` 決策窗口（Auto 模式下維持原自動策略，手動與尋優模式可精確控軸）。
2. **1–80 級角色／光錐等級與突破階級配置**：
   - `AllyLoadout` 新增可選 `level?: number`（預設 `80`）、`ascension?: 0 | 1 | 2 | 3 | 4 | 5 | 6`（預設 `6`）、`lightConeLevel?: number`（預設 `80`）、`lightConeAscension?: 0..6`（預設 `6`）；
   - 等級影響基礎 HP/ATK/DEF、防禦區攻擊方等級係數 `200 + 10 × Lv`、擊破等級基礎傷害 `breakBase(Lv)` 與歡愉等級基礎傷害 `elationBase(Lv)`，並自動按突破階級解鎖對應行跡（A2/A4/A6）上限（提供「沙盒強制全開」選項）。
3. **遺器副詞條合法性校驗器（`validateRelicPiece` & `validateRelicSet`）**：
   - 檢核規則：（a）副詞條不得與同部位主詞條相同；（b）最多 4 條不同副詞條；（c）5★ +15 遺器初始 3–4 詞＋5 次強化＝總詞數 `8` 或 `9` 詞，單一詞條強化上限 `1 + 5 = 6` 詞，且數值落在官方低／中／高滾動檔位可行區間內；
   - UI 即時顯示「總有效詞數（如 32 詞）」與不合法警告徽章（不強制阻擋沙盒實驗，但在「標準合法配裝」模式下自動夾緊至合法邊界）。
4. **自訂全局 Buff 與初始狀態注入（Sandbox Modifier Slot）**：
   - `ScenarioConfig` 新增 `customModifiers?: CustomBattleModifier[]`（支援我方／敵方任意 `StatKey` 加減、獨立最終增傷乘區、開戰額外 SP／能量／笑點／護盾、擊破效率加成），供玩家模擬模擬宇宙／差分宇宙祝福、料理或未來新深淵環境。

#### 4.5.2 涉及檔案

- 修改：`packages/data/src/index.ts`、`packages/kits/src/{team.ts, equipment.ts, yinlang.ts, aglaea.ts, hyacine.ts, zhenzhu.ts, yaoguang.ts, shajin.ts, himekoTrailblaze.ts}`
- 新增：`packages/kits/src/relicValidator.ts`、`packages/kits/src/progression.test.ts`

#### 4.5.3 驗收標準（Acceptance Criteria）

- [ ] 預設未填等級之舊版 `localStorage` 配置 100% 無縫相容（自動視為 Lv80 滿突破），歷史測試零退化。
- [ ] Lv1／Lv60／Lv70 角色在防禦乘區、擊破傷害與歡愉傷害均按實際等級曲線結算並有專屬單元測試覆蓋。
- [ ] `validateRelicPiece` 能準確識別「主副同詞條」「單件超過 9 跳」「單詞超過 6 跳」等非法遺器並給出具體修正提示。

---

### Milestone M6：尋優器演算法升級、前端首屏極致瘦身與 v1.0 發布工程完熟

- **解決缺口**：`GAP-UX-01`、`GAP-UX-02`、`GAP-UX-03`、`GAP-UX-04`
- **設計目標**：賦予尋優器即時互動回饋與高分支剪枝能力，將 Web 首屏載入體積削減 55% 以上，補齊分享／對比工作流，並建立文件零漂移自動校驗。

#### 4.6.1 技術規格

1. **尋優器串流進度、優雅中斷與同構目標對稱剪枝**：
   - **串流進度與優雅中斷**：`OptimizeOptions` 新增 `onProgress?: (info: OptimizeProgress) => void` 與 `shouldAbort?: () => boolean`；Worker 每完成一層深度展開即 `postMessage({ type: 'progress', depth, maxDepth, expandedNodes, dedupDropped, bestSummary })`。使用者點擊「停止並採用當前最佳解」時傳送 `{ type: 'abort' }`（分層展開間讓出微任務佇列讀取訊息），Worker 立即對當前最佳候選做尾段 Rollout 並回傳有效 `OptimizeResult`，不再粗暴 `terminate()` 丟失成果。
   - **同構目標對稱剪枝（Target Symmetry Pruning）**：在枚舉單體（`single`）目標時，對無特殊鎖定標記且非相鄰擴散邊界差異的同原型小怪（`prototypeId`、量化 HP、量化韌性、弱點集、狀態集合完全一致），僅保留首個代表目標展開分支；擴散（`blast`）攻擊仍保留不同三連鄰域組合。在虛構敘事 5 隻同款小怪同場時可將單層目標分支由 5 壓至 1～3。
   - **模式專屬評分函數（Mode-Aware Objective）**：
     - 混沌回憶／異相仲裁：`通關優先 → 最少 AV → 最低剩餘敵方 HP%`；
     - 虛構敘事：`最高積分 (0–40,000) → 滿分 40,000 時最少 AV`；
     - 末日幻影：`最高末日積分 (0–4,000，等價於通關且最大化剩餘 AV)`。
2. **前端首屏按需懶加載（目標：首屏 JS gzip `< 150 KB`）**：
   - **資料層索引分離**：新增 `packages/data/src/catalog.ts`，僅匯出 UI 首屏下拉選單與卡片所需的輕量元資料（角色簡表、光錐簡表、遺器套裝名與圖示、終局期數清單、高頻敵人簡表；全套未壓縮 `< 120 KB`），將完整 `enemies.json`（460 KB）與完整角色／環境說明移至非同步 chunk。
   - **UI 元件拆分與 `React.lazy`**：將單體 `apps/web/src/App.tsx` 拆分為 `components/{TeamPanel, RelicModal, SpeedPanel, ScenarioPanel, BattleStage, HitBreakdownDrawer, OptimizerProgressModal, CompareDrawer}.tsx`；戰鬥回放舞台、乘區抽屜、蒙地卡羅統計圖表與 `battle-kits-core` 均在首次點擊「模擬戰鬥／計算最優方案」或切換至結果分頁時動態載入。
3. **配置分享、Fribbels 匯入與雙方案 A/B 對比**：
   - **標準化快照匯出／匯入（`BattleLabPresetV1`）**：一鍵匯出／匯入完整配隊（含遺器、等級、星魂、加強開關）、終局場景、自訂 Buff 與行動方案 JSON，並支援 Deflate + Base64URL 壓縮分享連結（純前端 `CompressionStream` API，零第三方套件）。
   - **Fribbels Optimizer JSON 匯入**：支援匯入玩家既有的 Fribbels 角色遺器備份檔，一鍵填入 6 件遺器主副詞條與光錐星魂。
   - **A/B 對比抽屜（Compare Mode）**：允許將任一次模擬或尋優結果「釘選為基準 A」，修改星魂／光錐／遺器／配速後執行「方案 B」，同屏並列對比：總用時 AV／輪次 T、終局積分、全隊與各角色總傷／DPS 變化百分比、關鍵乘區差異與行動軸分歧點。
4. **文件與覆蓋率自動一致性校驗（`tools/validate/docs.ts`）**：
   - 新增 `npm run validate:docs` 腳本，自動讀取 `registry.ts`（已建模角色／加強／奇緣數）、`equipment.ts`（已建模光錐／遺器數）、`bossScripts/index.ts`（腳本數與覆蓋怪物 ID 數）、`scenarios.json`（各模式期數）與 Vitest JSON 報告，校驗 `README.md`、`docs/PROJECT_OVERVIEW.md`、`docs/COMPLETION_SPEC.md`、`docs/COVERAGE.md`、`docs/GAPS.md` 中的數字是否一致，不一致直接回傳非零 exit code。

#### 4.6.2 涉及檔案

- 修改：`packages/optimizer/src/index.ts`、`packages/data/src/index.ts`、`apps/web/src/{App.tsx, optimizerWorker.ts, optimizer.worker.ts, styles.css}`、`apps/web/vite.config.ts`、`package.json`
- 新增：`packages/data/src/catalog.ts`、`apps/web/src/components/*`、`apps/web/src/presetCodec.ts`、`tools/validate/docs.ts`

#### 4.6.3 驗收標準（Acceptance Criteria）

- [ ] `npm run build` 產出的 `dist/web` 首屏同步載入 JS 總量 **gzip < 150 KB**（較目前 341 KB 下降逾 55%），且 Worker 與主頁依舊零重複打包。
- [ ] 尋優執行中 UI 即時刷新當前搜尋深度、已展開節點數與當前最佳 AV／積分；點擊「停止並採用最佳解」能在 `< 200 ms` 內平滑回傳有效回放方案，且該方案不劣於 `autoBaseline`。
- [ ] 對稱剪枝開啟前後，在 5 同構小怪場景中展開節點數減少 **≥ 40%**，且尋優最終最優 AV／積分完全不退化（有對照單元測試）。
- [ ] `npm run validate:docs` 執行通過（exit code 0），全倉核心文件統計數據 100% 同步。

---

## 5. 持續品質門檻與 v1.0 發布簽核清單（Release Gate Checklist）

在 M1 至 M6 的每一個子批次提交前，以及最終簽核 **v1.0** 時，必須在本機依序通過以下五道強制門檻（不使用 GitHub Actions，不接受「推定通過」）：

| 門檻序號 | 執行命令 | 通過標準（v1.0 目標） |
|---|---|---|
| **Gate 1：型別安全** | `npm run typecheck` | 全工作區 `tsc --noEmit`（`strict: true`）**0 錯誤、0 隱式 any** |
| **Gate 2：單元與冒煙回歸** | `npm test` | 全量測試套件（預估 **1,150+ 項測試**，含全部 101 角色、174 光錐、64 遺器、首領腳本校驗、103 期終局全賽季自動戰鬥冒煙、尋優保底與對稱剪枝等價性測試）**100% 全綠** |
| **Gate 3：生產建置與體積預算** | `npm run build` | Vite 生產建置成功；首屏同步 JS **gzip < 150 KB**；Worker 與主頁共享分包無成對重複 chunk |
| **Gate 4：原始資料與官方表對標** | `npm run validate:data` | `.cache/raw` 全數原始檔 SHA-256／git blob SHA **100% 通過**；Dimbreath `ExcelOutput` 交叉比對 **0 未解釋差異** |
| **Gate 5：文件與程式碼零漂移** | `npm run validate:docs` | `README.md`、`PROJECT_OVERVIEW.md`、`COMPLETION_SPEC.md`、`COVERAGE.md`、`GAPS.md` 統計數字與程式碼註冊表 **100% 一致** |

### 建議落地執行節奏

1. **Sprint 1（資料與引擎地基）**：執行 **M1**（官方表接入 `build-data`）＋ **M2**（敵方 Buff／驅散、`statusRemoved`、憶靈技／反擊乘區、多源弱點植入、`spawnDynamicEnemy`、助戰技窗口、蒙地卡羅評估器）。
2. **Sprint 2（敵方 AI 與首領完熟）**：執行 **M3**（`ConfigAI` 條件決策軸、4 大原生首領收斂、`bossScripts` 擴充敵方增益／召喚／負面池並覆蓋 ≥95% 終局有資料首領與精英）。
3. **Sprint 3（四大終局模式完全體）**：執行 **M4**（虛構無限增援＋40,000 計分、末日 4,000 計分＋憶靈反擊易傷、混沌撲滿 6 期＋離神、集中治理 `endgameAssumptions.ts`）。
4. **Sprint 4（角色養成高保真）**：執行 **M5**（收斂記憶／歡愉細部近似、開放 1–80 級角色／光錐曲線、遺器合法跳數檢核器、自訂全局 Buff 插槽）。
5. **Sprint 5（尋優體驗、首屏瘦身與 v1.0 封版）**：執行 **M6**（Worker 進度串流與中斷保底、同構目標對稱剪枝、首屏 `< 150 KB` 懶加載、JSON／URL 分享與 Fribbels 匯入、雙方案 A/B 對比、`validate:docs` 自動化守門），正式發布 **v1.0**。
