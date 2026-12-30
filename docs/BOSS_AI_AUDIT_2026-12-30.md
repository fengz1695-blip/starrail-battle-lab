# Boss AI 與終局腳本覆蓋稽核（2026-12-30）

## 稽核基準與方法

- 分支：`dev/v15.1-baseline-v16`。
- 資料：`packages/data/src/generated/enemySkills.json`、`enemies.json`、`scenarios.json`。
- 腳本：`packages/kits/src/bossScripts/setA.ts` 至 `setG.ts`。
- 以六個腳本集合的 `ids` 宣告計數，不以文件舊數字推算。
- 場景出場次數按 103 期場景 roster 中每個 monster 的 `count` 加總；同一 ID 跨賽季／波次重複出現會累計。
- 「有參數」指該敵人至少一筆技能記錄的 `paramList` 非空；這只代表存在可供建模的原始參數，不代表參數語意已完全解讀。

## 一、現有腳本規模

| 項目 | 實際數量 |
|---|---:|
| 腳本檔案 | 7（setA–setG） |
| 腳本定義 | 79 |
| 腳本涵蓋敵人 ID | 152 |
| 生成敵人原型 | 2,791 |
| 終局 roster 不重複敵人 ID | 284 |
| 終局 roster 敵人出場總數（含 count） | 6,347 |

目前腳本 ID 在終局 roster 中覆蓋 89／284 個不同 ID（31.3%），按出場數加權為 2,012／6,347（31.7%）。此指標包含小怪，不應拿來代替 Boss／精英專項覆蓋率。

## 二、Boss／精英覆蓋率

按生成資料的 `rank` 分類，只計入至少有一筆非空 `ParamList` 的終局敵人：

| rank | roster ID | 有參數 ID | 已有腳本且有參數 | 覆蓋率 |
|---|---:|---:|---:|---:|
| Elite | 84 | 83 | 49 | 59.0% |
| LittleBoss | 90 | 90 | 27 | 30.0% |
| BigBoss | 11 | 11 | 1 | 9.1% |
| **合計** | **185** | **184** | **77** | **41.8%** |

因此，COMPLETION_SPEC M3「具備原始 ParamList 的首領與精英腳本覆蓋率 ≥95%」尚未達標。另有 1 個 Elite 的技能資料沒有非空 `ParamList`；不應為湊覆蓋率而編造技能倍率。虛構集合體（8003060）亦屬已知資料缺口，生成技能記錄缺少可用 ParamList，應列入豁免清單而非假裝已建模。

## 三、腳本 ID 的 AI 資料品質

新增 setG 後，152 個腳本 ID 對應生成 AI 資料如下：

| 欄位 | 狀態 | ID 數 |
|---|---|---:|
| AI Profile | matched | 21 |
| AI Profile | mismatch | 14 |
| AI Profile | generic | 117 |
| AI Skill Link | complete | 96 |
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

本輪新增 setG 前，終局 roster 中 11 個 BigBoss ID 均沒有 bossScripts 腳本；新增 setG 後，801502204 已有基礎腳本，其餘 10 個仍未覆蓋：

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


## 四大原生 Boss 覆蓋核對（M3 第三輪）

本輪將「bossScripts 腳本覆蓋」與「原生專屬 kit 覆蓋」分開記錄。前述 0/11 BigBoss 腳本覆蓋率只代表沒有登記於 `bossScripts/` 的腳本，不能直接解讀為這些 Boss 完全沒有專屬行為。

| Boss／原型 | 原生入口與證據 | 覆蓋判定 | 尚存邊界 |
|---|---|---|---|
| 呼雷 2034010／2034012／2034017 | `enemies.ts` 以技能資料辨識呼雷家族，另處理完整形態；狼群、月狂、怒意、恐懼及專屬技能由原生邏輯處理。2034010／2034012／2034017 的資料含各自技能與召喚 ID；2034010、2034012 召喚 203201003／203202004，2034017 使用高階狼卒 203201005／203202006。 | 原生專屬行為已覆蓋，不應要求另建一般 bossScript 才算有 AI。 | 完整形態第三階段 queue 提速與部分 ParamList 欄位語意仍未確認；月狂倒數仍是 AV 近似。 |
| 可可利亞二階段 1005010 | `isCocoliaP2Enemy` 依 AI path、matched profile、Skill10／Skill09 及階段數辨識；原生技能序列包含第一階段攻擊／鎖定／召喚冰槍，以及第二階段蓄力／終結技。 `enemy-bosses.test.ts` 覆蓋冰槍召喚與攻擊、階段二序列及弱點擊破中斷蓄力。 | 原生專屬行為已覆蓋。 | 既有測試為直接呼叫技能能力，尚不等於完整行動軸的長局回歸；冰槍存續／消失等更廣泛情境仍可補強。 |
| 詭弈砂金 8034010／8034011 | `enemies.ts` 以 AI path、技能鍵辨識；原生狀態機處理單體／全隊／全隊總點數賭局、骰子、觀局勿語、勝負結算及懲罰。 `enemy-bosses.test.ts` 覆蓋單體賭局、二階段全隊賭局、完整形態骰子最低生命／倍率及第三階段總點數結算。 | 原生專屬行為已覆蓋，不應與一般腳本重複計數。 | AI Profile 的通用／條件軸尚未全部映射；現行狀態機按已確認技能語意實作，不能視為已還原所有隱藏 AI predicate。 |
| 傑帕德 1004022 | `enemies.ts` 以 matched AI profile、Gepard path 及 loop cycle 辨識；原生邏輯處理鎖定、群攻、反擊架勢。 `enemy-bosses.test.ts` 覆蓋鎖定／群攻／反擊，以及 DoT、擊破、凍結、破韌與反擊期間的排除條件。 | 原生專屬行為已覆蓋。 | 目前原生辨識依賴 AI cycle 與路徑；對其他傑帕德變體是否共用相同機制，需逐原型核對。 |

### 覆蓋率解讀修正

- bossScripts 覆蓋率仍維持原統計，不把原生 kit ID 填入 78 份腳本數字。
- 後續報表應至少分列：
  1. **bossScripts 覆蓋**：有無登記於腳本表。
  2. **原生專屬 kit 覆蓋**：是否由 `enemies.ts`／其他專屬模組接管。
  3. **一般 fallback**：沒有腳本或原生專屬行為時才使用通用敵人 AI。
- 因此，11 個 BigBoss「0/11 bossScripts」是正確的腳本統計，但不能直接宣稱 11 個都沒有原生行為。本輪已確認上述四組原生 Boss 的專屬入口；其餘 BigBoss 仍需逐一核對。

本輪為程式與測試靜態核對，沒有執行 Vitest、typecheck 或 build；此表列出的是程式碼路由與既有測試覆蓋，不代表本次重新執行測試通過。
## 七、14 個既有腳本 AI Profile mismatch 逐 ID 核對（M3 第四輪）

本輪直接比對生成資料中的 aiProfileWarnings、aiSkillLinkStatus、aiDecisions 與 skills[].triggerKey，只針對 151 個既有腳本 ID 中的 14 個 mismatch，不擴大到全體 211 個來源警告。

| 上游模板來源 | 敵人 ID | 名稱 | Skill Link | 核對結果 |
|---|---|---|---|---|
| W3 Sam → W4 Boss | 3024030 | 示死禍源：深魘蝗災 | none | 無可用決策技能名稱；保留身份警告 |
| W3 Sam → W4 Boss | 3024031 | 示死禍源：深魘蝗災 | complete | 決策技能名稱可對應本敵人 triggerKey |
| W3 Sam → W4 Boss | 3024032 | 示死禍源：深魘蝗災 | complete | 決策技能名稱可對應本敵人 triggerKey |
| W3 Sam → W4 Boss | 3024033 | 示死禍源：深魘蝗災（完整） | complete | 決策技能名稱可對應本敵人 triggerKey |
| W3 Sam → W4 Boss | 3024034 | 示死禍源：深魘蝗災 | none | 無可用決策技能名稱；保留身份警告 |
| W3 Sam → W4 Boss | 302403001 | 示死禍源：深魘蝗災 | none | 無可用決策技能名稱；保留身份警告 |
| W4 Unicorn → W4 SunGriffin | 4023020 | 月夜天馬 | complete | 決策技能名稱可對應本敵人 triggerKey |
| W4 Unicorn → W4 SunGriffin | 4053020 | 颶風大母 | none | 無可用決策技能名稱；保留身份警告 |
| W4 Unicorn → W4 SunGriffin | 402302001 | 月夜天馬 | complete | 決策技能名稱可對應本敵人 triggerKey |
| W4 Unicorn → W4 SunGriffin | 402302002 | 月夜天馬 | complete | 決策技能名稱可對應本敵人 triggerKey |
| W3 TV → W4 Boss | 5012010 | 全自動魔仙棒 | none | 無可用決策技能名稱；保留身份警告 |
| W5 Ranger → W4 Boss | 5013040 | 破曉戰隊・蒼翼 | none | 無可用決策技能名稱；保留身份警告 |
| W5 Ranger → W4 Boss | 5013050 | 破曉戰隊・赤焰 | none | 無可用決策技能名稱；保留身份警告 |
| W5 Ranger → W4 Boss | 5013060 | 破曉戰隊・曙光 | none | 無可用決策技能名稱；保留身份警告 |

### 核對結論

- 14 個 ID 的 mismatch 全部是 AI 檔案路徑所指向的敵人模板，與檔案內部 AIName 不一致；不是 14 個彼此獨立的技能參數錯誤。
- 其中 6 個 ID 的 AI Skill Link 為 complete（Sam 3、Unicorn 3）：決策中的 SkillName 可映射到該原型自己的 SkillTriggerKey。這支持「上游共用／錯置身份標籤」的判斷，但不證明其所有條件軸與行動權重都等同遊戲內實際決策。
- 另外 8 個 ID 的 AI Skill Link 為 none：資料沒有可用的決策技能名稱映射。這些原型應繼續使用已驗證的原生技能資料與現有 inferred／專屬行為，不得從錯置的 AIName 推測條件。
- 本輪沒有改寫 AI Profile 狀態、AI 檔案路徑、技能連結或戰鬥 rotation；也沒有把 mismatch 靜默降級為 matched。保留來源警告可避免把尚未驗證的模板身份誤標為正確。
- 後續若要解除警告，應修正資料生成器的身份判定依據，並以原始 AI JSON 的 AIName、技能名稱映射及模板共用證據建立可重現規則；不應直接刪除 warning 字串。

本輪是生成資料快照與腳本 ID 的靜態逐項核對，未執行 Vitest、typecheck 或 build。

## 八、11 個 BigBoss 原生路由與機制複核（M3 第五輪）

本輪以 11 個終局 roster BigBoss ID 對照 `generated/enemySkills.json` 的 templateId、AI Profile、技能／召喚資料，並檢查 `packages/kits/src/enemies.ts` 的專屬辨識入口及 `bossScripts/index.ts` 的腳本登記。結論只表示目前程式路由中是否找到可辨識的專屬入口；不把「未找到入口」擴大解讀為所有場景均沒有任何效果。

| BigBoss ID | 原型／主要機制證據 | AI 資料 | 本輪判定與限制 |
|---|---|---|---|
| 203501204 | 影將軍；兩階段；召喚蚀月心獸；Skill03 額外行動，P2 Skill07 共鳴後接 Skill08；Skill09 施加厲咒並以浴血人狼替代角色 | generic / complete | 未找到對應原生 Boss 專屬路由或 bossScript。多部位共鳴、角色離場／替代及額外行動不可用簡單 rotation 代替。 |
| 802501104 | 噬星蠹；兩階段；召喚蚀蛰虫／次蛰虫；蟲卵、同類相食、受擊召喚；P2 Skill05 蓄力接 Skill06 | generic / none | 未找到專屬路由或 bossScript。受擊觸發召喚、蟲卵資源與增殖狀態尚未建模。 |
| 801502204 | 乘間抵隙的煽動者；兩階段；P1 形態與雙玄蓮召喚；P2 虛數攻擊、全隊延後、鎖定後由玄蓮攻擊 | matched / complete | 已新增 setG 基礎腳本：可執行攻擊倍率、10% 行動延後與兩階段 rotation；玄蓮、形態被動、鎖定與變倍率終結技仍未建模。 |
| 801501204 | 滅星獸；兩階段；三個部位未全數消滅前本體不可直接攻擊；部位受傷同步扣本體生命 | generic / none | 未找到專屬路由或 bossScript。核心是多部位目標選取、共享傷害與擊殺門檻，單一本體攻擊腳本不足以覆蓋。 |
| 302501304 | 萬籟齊響的指揮家；召喚四個舊夢回聲；蓄力技能依回聲行動；P2 具有太初有力狀態及多次行動效果 | matched / none | 未找到專屬路由或 bossScript。雖 AI Profile matched，但 Skill Link none；召喚物傷害轉移、回聲韌性恢復與額外行動需獨立處理。 |
| 503501202 | 貪歡的神顱；多階段；抓取角色與命運之手、賭局／開槍、笑點／瘋狂點、贪欢时刻及多段復活／生命上限規則 | generic / none | 未找到專屬路由或 bossScript。屬完整狀態機型首領，不應先以簡化輪替宣稱完整覆蓋。 |
| 801503006 | 萬色返空主；三階段三面化身；爆梗、骰子、好戲開場／粉墨登場召喚及階段專屬攻擊 | mismatch / none | 未找到專屬路由或 bossScript。存在可用 sequenceSkillIds，但 AI 身份 mismatch 且 Skill Link none；不能只因有序列就視為已驗證 AI。 |
| 403501001 | 反造物主；三階段；秘所思／邏各斯多部位共享傷害；「恨」資源、階段三蓄力與戰鬥失敗條件 | mismatch / none | 未找到專屬路由或 bossScript。多單位共享傷害、部位重創門檻、資源與失敗條件需場景級機制。 |
| 802501003 | 擬造斯喀拉卡巴茲；兩階段；受擊召喚蟲、增殖減傷；P2 蓄力接坍星之卵；增殖期間擊破有群體反應 | generic / none | 未找到專屬路由或 bossScript。技能描述提供可測試的蓄力鏈，但受擊召喚、增殖減傷與擊破反應仍是核心缺口。 |
| 3025016 | 齊響詩班神主日；三階段；召喚四個舊夢回聲；階段一／二蓄力與回聲攻擊；P3 太初有道蓄力及太初有為 | matched / none | 未找到專屬路由或 bossScript。AI Profile matched 不等於技能連結完整；回聲召喚／傷害轉移與 P3 行動觸發需另建模。 |
| 401501101 | 天空的化身；三階段；溫度／雷雲／黑潮等資源，多部位修復與共享傷害，蓄力分攤攻擊及多階段固定傷害 | mismatch / none | 未找到專屬路由或 bossScript。此為高度場景依賴機制，且多數數值參數尚不能直接解讀為一般 ATK 倍率。 |

### 本輪結論與優先順序

- 11 個 ID 均未登記於 bossScripts；在 `enemyKit()` 可見的專屬辨識條件中，也未找到能直接接管這 11 個 ID 的原生 Boss 路由。這不排除 scenario 層或召喚物自身 kit 已覆蓋部分機制，後續需逐一檢查場景組裝與部位原型。
- 第一個腳本候選 801502204「乘間抵隙的煽動者」已在 M3 第六輪新增 setG 基礎腳本：AI Profile matched、AI Skill Link complete，兩階段主動攻擊與可解讀的行動延後已建模；形態被動、玄蓮協同、鎖定及變倍率終結技仍未完成。
- 802501003「碎星王蟲（擬造）」可作為下一個候選：蓄力／全體攻擊鏈清楚，但增殖與受擊召喚需要事件級機制，應先評估引擎能力。
- 203501204、801501204、302501304、503501202、801503006、403501001、401501101 等含多部位／共享生命／戰鬥失敗／複合資源的首領，不應以只包含主動傷害技能的 rotation 取得虛假的「完整覆蓋」。
- 本輪只做原始資料與程式路由靜態核對，未新增戰鬥行為，未執行 Vitest、typecheck 或 build。


## 九、乘間抵隙的煽動者基礎腳本（M3 第六輪）

新增 `packages/kits/src/bossScripts/setG.ts` 並登記至 `bossScripts/index.ts`，覆蓋 BigBoss 801502204。腳本資料與原始 SkillTriggerKey／ParamList 對照，AI Profile 為 matched、AI Skill Link 為 complete；但 Decision 是 predicate-based，沒有已驗證的有序循環，因此 `rotationSource` 保留 `inferred`，不將 weight 當作機率。

- 第一階段：單體風／雷攻擊、全體風／雷攻擊、兩種玄蓮協同技能與雙玄蓮召喚入口。Skill03／04 的 0.1 依描述建模為受擊目標行動延後 10%；玄蓮協同攻擊本身沒有被虛構出來。
- 第二階段：虛數擴散、全體攻擊、全隊延後 10%，以及召喚／鎖定技能入口。
- Skill08／11 已由 skip 改為資料驅動召喚：依 enemySkills.json 的 summonIds 預先建立 8012204 豐饒玄蓮與 8012214 破滅玄蓮，並以 owner key 關聯本體；施放時啟用尚未在場的召喚物，避免重複部署。玄蓮獨立 AI／被動及本體協同仍未建模。Skill13 鎖定、Skill14 按鎖定目標數變化的傷害仍保留未建模。
- Skill06／07 的形態切換、PassiveSkill02／03 與 SkillEX 被動效果仍列為未建模；當前腳本只處理可確認的直接傷害。
- 新增回歸測試覆蓋腳本資料匹配、腳本 kit 路由、第一階段單體攻擊、第二階段 rotation、全體延後與召喚／鎖定技能的明確未建模紀錄。
- 統計更新：7 個腳本檔案、79 個腳本定義、152 個腳本 ID；終局 roster 覆蓋 89/284（31.3%），按出場數 2,012/6,347（31.7%）；具參數 Elite／LittleBoss／BigBoss 覆蓋 77/184（41.8%），BigBoss 1/11（9.1%）。
- 本輪新增測試尚未執行；Vitest、typecheck、build 與瀏覽器視覺檢查均未宣稱通過。


## 十、玄蓮召喚入口接通（M3 第七輪）

- 原始 MonsterConfig／生成 enemySkills.json 已明確提供 801502204 的 summonIds：8012204（豐饒玄蓮）、8012214（破滅玄蓮）；兩者也各有獨立敵人原型與技能記錄。
- BossScript 新增 summon 技能類型；setG 的 Skill08／Skill11 依相同的來源 summonIds 執行，不再以 skip 佔位。
- buildTeamDefs() 會為 801502204 預先建立兩個 dormant enemy summon，保留其各自敵人數值／弱點／韌性資料，並以 enemySummonOwnerKey 關聯本體。
- 召喚事件會把已部署的玄蓮加入敵方行動軸；重複施放時不會重複部署仍存活的同一召喚物。腳本驗證器會比對 summonIds 與原始資料；本體倒下時會清除其所屬玄蓮。
- 新增回歸測試覆蓋原始 summon ID、owner link、開戰時 dormant、Skill08 登場、Skill11 不重複部署、本體倒下後離場，以及腳本 summonIds 與原始資料不一致時的驗證錯誤。
- 尚未完成：玄蓮各自的行動 AI、死亡／休眠被動、隊伍增益與本體固定傷害、Skill03／04／12 的玄蓮協同攻擊、形態切換被動、Skill13 鎖定及 Skill14 目標數倍率。尤其 8012214 的噬命／綻放／破滅與 8012204 的治療／回能等行為，必須逐項對照原始數據後再實作。
- 本輪已提交測試程式，但沒有執行 Vitest、typecheck 或 build；不能視為已通過。

## 十一、玄蓮通用 AI 防止虛構攻擊（M3 第八輪）

- 檢查 `skillsForPhase()` 後確認玄蓮生成技能資料並不足以支撐一般傷害輪轉；其 Wiki 技能標籤亦可能把妨害／特殊效果納入通用技能候選。
- 對 8012204 豐饒玄蓮與 8012214 破滅玄蓮停用通用 Wiki 技能回退，避免將非傷害技能誤認為普通特殊攻擊。
- 當玄蓮專屬行動 AI 尚未建模時，通用特殊行動會明確記錄未建模並結束，不再套用通用強力攻擊倍率。普通攻擊入口仍保留；這不是玄蓮完整 AI 實作。
- 新增回歸測試，確認兩種玄蓮呼叫通用特殊技能時不會產生攻擊事件。測試尚未執行。
- 仍未建模：玄蓮各自技能選擇／行動週期、豐饒玄蓮回能與死亡被動、破滅玄蓮噬命／綻放／休眠、以及本體 Skill03／04／12 協同攻擊。
## 十二、玄蓮協同行動的引擎介面核對（M3 第九輪）

本輪先核對引擎能力與可安全建模的邊界，沒有把未知玄蓮技能補成猜測傷害。

- Ctx.extraTurn(unit) 只授予指定單位額外行動；它本身沒有「指定該次額外行動必須施放哪個 ability」的參數。若直接呼叫，玄蓮仍會依自己的 Kit.decide 選擇行動。
- Kit.decide／options 可依單位模組狀態選擇技能；因此正確的協同攻擊方案應先建立玄蓮專屬 kit，再由 Boss 將明確的協同指令寫入玄蓮可讀取的狀態，最後授予額外行動。不可只呼叫 extraTurn 後假設玄蓮會施放指定技能。
- 引擎已提供 Ctx.drainEnergy(unit, amount, reason)，其語意是扣除固定數值的普通能量；hasEnergyGauge(def) 可排除使用特殊計量器的單位。這足以表達豐饒玄蓮 Skill01 原始資料中的固定能量降低 5，但目標選擇及其行動觸發時機仍需先由原始 AI／技能資料確認，故本輪不直接接入。
- 破滅玄蓮的「噬命」涉及可回復生命上限，不等同一般治療量降低；目前未找到可直接表達該生命上限限制的通用狀態介面，因此仍不得用 HEAL_RECEIVED 類效果代替。
- 新增回歸測試：兩種玄蓮的未建模特殊行動不會虛構強力攻擊，但原本普通攻擊仍能正常執行。此測試已加入，尚未執行 Vitest／TypeScript／Build。
- 本輪結論：下一階段先建立玄蓮專屬 kit 與「指定技能額外行動」狀態通道，再按原始資料逐項接入協同攻擊；破滅玄蓮的生命上限、休眠及缺漏攻擊資料繼續保留未建模，直到引擎有正確表示方式及來源資料。
## 十三、豐饒玄蓮「不生」固定扣能接入（M3 第十輪）

- `8012204` 原始 Skill01「不生」描述為對指定我方單體降低能量，ParamList 為 `[5]`；本輪使用 `Ctx.drainEnergy` 接入固定 5 點普通能量扣除。
- 目標選擇沿用既有 `pickAlly`（受嘲諷／鎖定與 AGGRO 影響的選敵規則），因玄蓮 AI 的原始 target selector 未完整生成；這是明確標示的選敵近似，不宣稱已還原原作目標條件。
- 透過 `hasEnergyGauge` 避免對特殊計量器單位套用普通能量扣除；若目標沒有普通能量計量，會留下說明而不改動其特殊計量。
- 新增單人隊伍回歸測試，驗證能量由 50 降至 45。測試尚未執行。
- 破滅玄蓮 Skill03「玄氣噬身」及兩種玄蓮死亡被動仍未建模；噬命的可回復生命上限效果不能以一般治療量降低替代。
## 十四、破滅玄蓮「噬命」的生命上限表示能力複核（M3 第十一輪）

本輪沿著引擎實際治療與狀態流程檢查，確認「可回復生命上限降低」不能由現有一般減療狀態安全替代：

- `heal()` 目前以單位的 `maxHp` 作為治療上限，將 HP 限制在 `u.maxHp`；未見獨立的「可回復生命上限」欄位或治療前上限修正介面。
- 一般 `HEAL_RECEIVED` 只改變治療量公式，不會限制目標最多能回復到多少 HP，因此不能拿來表示「噬命」的可回復生命上限降低。
- 目前 `StatusSpec`／`StatusInstance` 也沒有可直接表達該上限的正式欄位；若只在玄蓮 kit 內保存一個百分比而不讓所有治療入口遵守，會產生治療來源不同、結果不一致的錯誤。
- 因此本輪不修改戰鬥行為，也不把 `8012214` Skill03 的 ParamList `[0.25, 2, 1.5]` 任意映射成減療或固定傷害。噬命仍明確列為未建模。

### 後續必要引擎工作

若要正確實作噬命，需先新增一致的「可回復 HP 上限」狀態模型，並確認所有治療入口（直接治療、持續治療、復活／回復、場景效果及角色專屬治療）都遵守該上限；同時定義狀態疊加、刷新、解除、死亡／重召與最大生命變動時的行為。完成前不應接入玄蓮技能。

本輪為引擎程式路徑靜態核對與文件更新，未新增測試，未執行 Vitest、typecheck 或 build。