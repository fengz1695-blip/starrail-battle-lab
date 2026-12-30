# Boss AI 與終局腳本覆蓋稽核（2026-12-30）

## 稽核基準與方法

- 分支：`dev/v15.1-baseline-v16`。
- 資料：`packages/data/src/generated/enemySkills.json`、`enemies.json`、`scenarios.json`。
- 腳本：`packages/kits/src/bossScripts/setA.ts` 至 `setF.ts`。
- 以六個腳本集合的 `ids` 宣告計數，不以文件舊數字推算。
- 場景出場次數按 103 期場景 roster 中每個 monster 的 `count` 加總；同一 ID 跨賽季／波次重複出現會累計。
- 「有參數」指該敵人至少一筆技能記錄的 `paramList` 非空；這只代表存在可供建模的原始參數，不代表參數語意已完全解讀。

## 一、現有腳本規模

| 項目 | 實際數量 |
|---|---:|
| 腳本檔案 | 6（setA–setF） |
| 腳本定義 | 78 |
| 腳本涵蓋敵人 ID | 151 |
| 生成敵人原型 | 2,791 |
| 終局 roster 不重複敵人 ID | 284 |
| 終局 roster 敵人出場總數（含 count） | 6,347 |

目前腳本 ID 在終局 roster 中覆蓋 88／284 個不同 ID（31.0%），按出場數加權為 2,009／6,347（31.7%）。此指標包含小怪，不應拿來代替 Boss／精英專項覆蓋率。

## 二、Boss／精英覆蓋率

按生成資料的 `rank` 分類，只計入至少有一筆非空 `ParamList` 的終局敵人：

| rank | roster ID | 有參數 ID | 已有腳本且有參數 | 覆蓋率 |
|---|---:|---:|---:|---:|
| Elite | 84 | 83 | 49 | 59.0% |
| LittleBoss | 90 | 90 | 27 | 30.0% |
| BigBoss | 11 | 11 | 0 | 0.0% |
| **合計** | **185** | **184** | **76** | **41.3%** |

因此，COMPLETION_SPEC M3「具備原始 ParamList 的首領與精英腳本覆蓋率 ≥95%」尚未達標。另有 1 個 Elite 的技能資料沒有非空 `ParamList`；不應為湊覆蓋率而編造技能倍率。虛構集合體（8003060）亦屬已知資料缺口，生成技能記錄缺少可用 ParamList，應列入豁免清單而非假裝已建模。

## 三、腳本 ID 的 AI 資料品質

151 個既有腳本 ID 對應生成 AI 資料如下：

| 欄位 | 狀態 | ID 數 |
|---|---|---:|
| AI Profile | matched | 20 |
| AI Profile | mismatch | 14 |
| AI Profile | generic | 117 |
| AI Skill Link | complete | 95 |
| AI Skill Link | none | 56 |
| 可用 aiSkillCycles | — | 0 |

全體 2,791 個敵人原型的 AI Profile 分布為 matched 572、mismatch 211、generic 2,006、missing 2。151 個腳本 ID 合計包含 723 個原始 decision axes；目前只讀輸出 axis 欄位，不把它們解讀為可執行條件。整份生成資料有 24 個敵人原型含 aiSkillCycles，共 62 個階段循環；但這 24 個原型沒有落在目前 151 個 bossScripts ID 中。這些循環資料不能直接拿來替既有 rotation 標註 `rotationSource: 'aiCycle'`，必須先核對原型 ID、技能鍵與階段對應。

14 個 mismatch 腳本 ID 的警告目前集中於上游 AI 檔案路徑與內部 AIName 不一致，主要是 W3 Sam → W4 Boss（6 個）、W5 Ranger → W4 Boss（3 個）、W4 Unicorn → W4 SunGriffin（4 個）、W3 TV → W4 Boss（1 個）。其中部分 ID 的 SkillName → SkillTriggerKey 連結仍標記 complete，故 mismatch 是來源身份警告，不可直接等同技能連結錯誤；仍須逐一核對。

目前 `auditBossScriptAI()` 是唯讀稽核，不會改變戰鬥行為。除 AI Profile／技能連結狀態、決策技能名稱映射、sequenceSkillIds 與循環一致性外，已擴充輸出原始 decision axes（保留 decision weight、axis type、skillName、CD 與 score 欄位），並檢查 rotation 技能及 charge follow-up 是否符合原始 PhaseList。它仍未把 decision axis 轉成可執行 predicate；AI 決策權重不得當作機率。

## 四、優先補完名單

以下為 roster 中尚無腳本、至少有一筆非空 ParamList，並按出場數排序的高頻 Boss／精英：

| ID | 名稱 | rank | 出場數 |
|---|---|---|---:|
| 800304010 | 蠶食者之影 | Elite | 10 |
| 401401401 | 蠻神，瘋王，紛爭的化身 | LittleBoss | 6 |
| 2034010 | 步離戰首・呼雷 | LittleBoss | 5 |
| 1013020 | 自動機兵・齒狼 | Elite | 5 |
| 100403008 | 布洛妮婭 | LittleBoss | 5 |
| 800302023 | 外宇宙之炎 | Elite | 5 |
| 2034016 | 步離戰首・呼雷 | LittleBoss | 5 |
| 202401406 | 豐饒玄鹿 | LittleBoss | 5 |
| 300303003 | 「身陷樊籠的往昔」 | Elite | 5 |
| 300301004 | 驚夢劇團的十七分熟 | Elite | 5 |
| 101302028 | 自動機兵・齒狼 | Elite | 5 |
| 100301019 | 銀鬃尉官 | Elite | 5 |
| 200401404 | 勾魂攝魄的支配者 | LittleBoss | 5 |
| 100401404 | 無望冽風的幻滅者 | LittleBoss | 5 |
| 100402604 | 傑帕德 | LittleBoss | 5 |
| 3003040 | 「同音共律的來日」 | Elite | 4 |
| 200401007 | 「星核獵手」卡芙卡 | LittleBoss | 4 |
| 3004020 | 奇想林中的蕉研組 | LittleBoss | 4 |
| 2024010 | 豐饒玄鹿 | LittleBoss | 4 |
| 202303016 | 承露天人 | Elite | 4 |

以上按 ID 列示，不代表同名變體可以直接合併；只有技能參數、階段與行為一致時才能共用腳本。

## 五、BigBoss 零腳本覆蓋

目前終局 roster 中 11 個 BigBoss ID 全部沒有 bossScripts 腳本：

- 203501204 — 業火焚心的影將軍
- 802501104 — 遮天蔽日的噬星蠹
- 801502204 — 乘間抵隙的煽動者
- 801501204 — 誅盡殺絕的滅星獸
- 302501304 — 萬籟齊響的指揮家
- 503501202 — 貪歡的神顱
- 801503006 — 萬色返空主，歸寂
- 403501001 — 反造物主，流溢之恨
- 802501003 — 碎星王蟲・斯喀拉卡巴茲（擬造）
- 3025016 — 「齊響詩班」神主日
- 401501101 — 至高，至陽，天空的化身

這些大型首領多含多部位、召喚、共鳴、階段、特殊資源或失敗條件。不能只用單一攻擊 rotation 假裝完整覆蓋；應先確認是否由原生 kit／scenario 特殊邏輯處理，再決定新增 bossScript 或擴充專屬模組。

## 六、M3 執行建議

1. 先核對四大既有原生 Boss（呼雷、可可利亞、詭弈砂金、傑帕德）的原型 ID、技能資料、AI Profile 與目前專屬模組，避免重複建立腳本。
2. 先補 BigBoss／LittleBoss 中出場頻率最高且 ParamList 可解讀的目標，再擴充 Elite。
3. 對 14 個 AI Profile mismatch 的既有腳本 ID，逐一確認是否因變體／共用模板造成，不得把 mismatch 直接當成技能錯誤或忽略。
4. 對 117 個 generic profile 的腳本 ID，保留 inferred rotation；除非找到可驗證的原始序列或條件軸，不提升為 verified。
5. 每批新增行為須有單元測試、至少一場自動戰鬥回歸及 `bossScriptReport()` 校驗；沒有數值證據的機制繼續明列 unmodelled。

## 限制

本報告的覆蓋率與 Profile 數字是依目前生成資料與程式登記表所做的靜態統計；新增的 decision axes 與 PhaseList 稽核器已有對應測試程式，但尚未在本工作階段執行 Vitest、typecheck 或 build。統計反映 2026-12-30 分支快照；後續資料更新後應重新計算。
