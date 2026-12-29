# Gemini 審查報告稽核記錄（2026-12-29）

本文件記錄對 Gemini 唯讀審查報告的逐項核對結果、已驗證／已修復項目，以及後續修復階段。審查意見本身不是權威來源；每一項都以本專案源碼、官方文本與可重現測試為準。

## 來源

- Gemini 會話記錄：`C:\Users\Lex_Zhang\.gemini\antigravity-cli\brain\9e191105-8590-4424-ad7a-010e57bc370f\.system_generated\logs\transcript_full.jsonl`
- 報告摘錄：`.cache/out/gemini-latest-audit.md`（本機快取，不入庫）
- 後續對話：`.cache/out/gemini-latest-followup.txt`（本機快取，不入庫）
- Gemini 在該會話中**沒有修改任何檔案**；以下修復均由本專案另行實作並補回歸測試。後續對話僅讀取藿藿相關源碼，未給出結論。

## 基準狀態核對

- Gemini 審查當下（本輪修改前）：93 個測試檔、954 項測試通過；`npx tsc --noEmit` 0 錯誤；`npm run build` 成功。
- 完成第一階段後：93 個測試檔、**957 項測試**通過；`npx tsc --noEmit` 0 錯誤；`npm run build` 成功。
- 完成第二階段後：93 個測試檔、**965 項測試**通過；`npx tsc --noEmit` 0 錯誤；`npm run build` 成功。
- 完成第三、四階段後：93 個測試檔、**977 項測試**通過；`npx tsc --noEmit` 0 錯誤；`npm run build` 成功（5.63s）。
- 使用者指正藿藿【禳命】摘要並修正後：93 個測試檔、**979 項測試**通過；`npx tsc --noEmit` 0 錯誤；`npm run build` 成功（5.93s）。

## 藿藿（1217）專項檢查

使用者追問「藿藿的 buff 有生效嗎？可以解我方的負面狀態？」，其後指正本記錄初版把天賦寫成「每場最多 6 次」是錯的。以 B 站 Wiki（未加強／加強分頁）、米遊社加強前後文本與 dimbreath 遊戲 TextMap 逐字核對：

- 【禳命】來源：未加強為施放戰技後獲得、持續 2 回合；加強後為施放戰技或終結技後獲得、持續 3 回合。藿藿每回合開始時持續回合數減 1；行跡·不敢自專讓她在戰鬥開始時獲得【禳命】（未加強 1 回合；加強後 2 回合並回 30 能量）；E1 再延長 1 回合。
- 天賦治療：擁有【禳命】時，我方目標回合開始或施放終結技時回復該目標（3.0%→4.5% 藿藿生命上限＋30→120），並對每個當前生命值 ≤50% 的我方目標各回復 1 次。未加強文本為「同時」（≤50% 名單在觸發當下判定，低血量的觸發者會同時吃到兩次治療）；加強後另回復生命值百分比最低的我方目標，並改為「隨後」（先結算上述治療再判定 ≤50%）。
- 淨化：「觸發【禳命】為我方目標提供治療時，解除該目標 1 個負面效果，該效果可以觸發 6 次，再次獲得【禳命】後將刷新效果可觸發次數。」是**每次【禳命】6 次且可刷新**，不是每場上限。初版摘要寫錯的是這句；程式在再次獲得【禳命】時本來就會把次數重置為 6。
- 戰技另獨立解除主目標 1 個負面效果（不受 6 次限制），並治療目標與相鄰目標；終結技為除自身外隊友回復 20% 最大能量並給 +40% 攻擊 2 回合。
- 行跡 A3（每次天賦治療回 1 能量）、貞凶之命（35% 抵抗控制；加強後能量上限 ≥160 的目標攻擊再 +24%）、E1（+1 回合、全隊 +12% 速度；加強後自身治療 +20%）、E2（免死）、E4（治療加成）、E6（+50% 增傷）均已建模；`kits7.test.ts` 已有覆蓋。
- 第一階段找到的漏洞：E1 全隊速度光環曾外洩到非憶靈召喚物（神君、帳帳等），已修正並納入回歸測試。
- 本次指正後再修兩處（`docs/VALIDATION.md` §91）：(1) 淨化次數改為只在實際解除負面效果時消耗（目標沒有負面效果時治療照常、不浪費次數）；(2) 未加強「同時」改為在觸發當下判定 ≤50% 名單（低血量觸發者兩次治療），加強版維持「隨後」。新增回歸測試：6 次淨化用盡後仍治療、重新獲得【禳命】刷新為 6 次；未加強與加強版的 ≤50% 判定時機。
- 文本差異註記：B 站「加強」分頁寫「施放戰技後…持續 3 回合」且未提終結技與最低血量目標；米遊社加強後文本與 dimbreath TextMap（帶加強高亮）皆為「施放戰技或終結技後」並「回復自身和生命值百分比最低的我方目標」。本專案以遊戲資料與米遊社為準。

## 第一階段（已修復，含回歸測試）

| # | Gemini 指出的問題 | 核對結果 | 處理 |
| --- | --- | --- | --- |
| 1 | 回合外 `ctx.extraTurn` 覆寫 `av = 0`，結束額外回合後原本行動條被洗成完整 100% | 屬實。`combat.ts grantExtraTurn` 直接設 `av=0`，`battle.ts endTurn` 依 `cycleAv/spd` 重設 | 新增 `UnitState.resumeAv`：回合外賦予立即額外回合時暫存自然行動條，期間的拉條／推條／變速作用於 `resumeAv`，額外回合結束後還原；召喚、退場、死亡清空。`engine.test.ts` 新增保留自然行動條測試 |
| 2 | `preventActionAdvance` 以 `trace.actor` 判斷來源，持有者回合中隊友自身被動拉條被誤擋 | 屬實。`advanceUnit` 取當前行動者，而非觸發效果模組的擁有者 | 引擎 `trace.effectOwner` 於每個模組 `on` 回呼與 `ability` 執行期間記錄擁有者；`advanceUnit` 優先用它，否則回退 `trace.actor`。`engine.test.ts` 新增歸因回歸測試 |
| 3 | 知更鳥•晴歌【特邀嘉賓】應在持有者回合開始遞減、且召喚物歸屬要用動態 `masterOf` | 屬實。原狀態用一般回合結束遞減（多鎖 1 回合），且 `preventActionAdvance`／afterAttack 用靜態 `def.master` | 狀態改 `manualTurns` 並於持有者 `turnStart` 遞減；`preventActionAdvance`／`afterAttack` 改用 `ctx.masterOf(self)`。`robinSummeretto.test.ts` 更新持續時間測試 |
| 4 | 阮•梅天賦、藿藿 E1、砂金•戲浪升格的全隊速度光環誤加非憶靈召喚物 | 屬實。三處 `SPD_P` 未排除 `summon && !memosprite` | 三處加上憶靈判定；`bugfixes.test.ts` 以神君對照驗證 |
| 5 | 死龍、長夜、德謬歌 `base.HP=0`、衣匠與晴空樂手 `base.SPD=0`，百分比 Buff 乘 0 | 屬實。`stats.ts` finalize 為 `base*(1+percent)+preFlat+postFlat`，需在 `statsFrom` 轉換 | `castorice.ts`／`evernight.ts`／`cyrene.ts` 的 `statsFrom` 補 `HP_C`，`aglaea.ts`／`robinSummeretto.ts` 補 `SPD_C`；`bugfixes.test.ts` 驗證衣匠 SPD_P 縮放 |
| 6 | 緹寶／阮•梅／知更鳥／花火與團隊型遺器以 `alliesOf` 套用，憶靈完全吃不到；`323` 誤把一般召喚物當憶靈、`321` 把界外德謬歌算進在場人數 | 屬實。`alliesOf` 排除召喚物；`memospriteSummon` 也無補掛 | 新增 `hasOwnMemosprite`；`isActiveSummon` 排除 `isOffField`；角色隊伍 Buff 與 `relicConditions.ts`／`relicExpansion.ts` 隊伍套用迴圈改用 `teamTargetsOf`，叫出憶靈時由 `memospriteSummon` 補掛；123／124／127 改用憶靈專屬判定，323 改用 `hasOwnMemosprite`。`equipmentExpansion.test.ts` 更新為長夜（憶靈）測試；`bugfixes.test.ts` 新增憶靈 Buff 測試 |

## 第二階段（已修復，含回歸測試）

| # | Gemini 指出的問題 | 狀態 |
| --- | --- | --- |
| 7 | 昔漣終結技只給 `meterLabel === undefined` 的角色回能，未呼叫特殊計量角色的 `activateUltimate` | ✅ 已修復（第二階段） |
| 8 | 昔漣詩篇 `poemGiven` 每人整場只能給一次，重複型詩篇與 2 回合增傷無法補掛 | ✅ 已修復（第二階段） |
| 9 | 阿格萊雅詩篇首次攻擊即移除 ROMANCE、未套用衣匠；那刻夏分支誤設 `romanceHeld=false` | ✅ 已修復（第二階段） |
| 10 | 記憶開拓者詩篇加攻加暴擊漏給憶靈迷迷 | ✅ 已修復（第二階段） |
| 11 | 海瑟音普攻／戰技引爆 DoT 被綁在單次消耗的【暖流】上 | ✅ 已修復（第二階段） |
| 12 | 昔漣 E6 條件 `=== 2` 應為 `>= 2` | ✅ 已修復（第二階段） |
| 13 | 丹恆•騰荒龍靈附加傷害誤用本體面板、索敵比最大生命而非當前生命 | ✅ 已修復（第二階段） |
| 14 | 艾蓮 A2 漫遊模式只掃描自身 `StatusInstance`，漏掉 `Module.stats`／`modifyHit` 型隊友光環 | ✅ 已修復（第二階段） |
| 15 | 光錐 23067 在 `ult` 事件（施放前）觸發，應在 `abilityEnd` + `kind === 'ult'` | ✅ 已修復（第二階段） |
| 16 | Archer A6 在自身回合獲得時 `turns:1` 無 `skipTick`，當回合結束立即消失 | ✅ 已修復（第二階段） |

## 第三階段（已修復，含回歸測試）

| # | Gemini 指出的問題 | 狀態 |
| --- | --- | --- |
| 17 | `bossScript.ts` 擴散攻擊（blast）負面效果只施加主目標 | ✅ 已修復（第三階段） |
| 18 | 弱點擊破未打斷 `state.charged`／`CHARGE_STATUS` 與可可利亞 P2 蓄力 | ✅ 已修復（第三階段） |
| 19 | 彈射技能（bounce）預先抽完目標且 `targets` 重複，導致擊殺後不重選、被動重複計數（如砂金盲注） | ✅ 已修復（第三階段） |
| 20 | 黑潮蝕斧 `onAllyDown` 強制額外回合未處理控制狀態與原行動條 | ✅ 已修復（第三階段） |
| 21 | 詭弈砂金：本體未 offField、骰子缺 `minHp=1`、憶靈攻擊未計分、勝利未呼叫 `activateUltimate` | ✅ 已修復（第三階段） |
| 22 | 呼雷：進月狂當次攻擊多疊 2 層怒意；施放月狂大招後怒意清 0 而非重置為 4 層 | ✅ 已修復（第三階段） |
| 23 | 傑帕德反擊：`counterArmed=false` 時機過晚可重入、未排除 DoT／擊破／界外傷害、被擊破或凍結仍反擊 | ✅ 已修復（第三階段） |
| 24 | `sequenceSkillIds` 敵人轉階段後用全域 `u.turns` 取模，未重置新階段序列 | ✅ 已修復（第三階段） |

## 第四階段（已修復，含回歸測試）

| # | Gemini 指出的問題 | 狀態 |
| --- | --- | --- |
| 25 | 終局環境【出奇制勝】把非憶靈召喚物與界外德謬歌算入在場人數 | ✅ 已修復（第四階段） |
| 26 | `App.tsx` 缺 1514 於 `SUMMON_OWNER_IDS`，缺 1514／1515 預設配裝 | ✅ 已修復（第四階段） |
| 27 | `docs/GAPS.md` 對全隊光環掛載與腳本數量的描述過時 | ✅ 已修復（第四階段） |

## 備註

- 第一階段對「所有團隊型遺器」採統一管線修正（`syncPartyStatus`／`applyToAlliesOnce`／`applyAllies` 改用 `teamTargetsOf`，個別套裝以 `hasOwnMemosprite` 與憶靈清單判定）；後續階段補測試時會逐套核對實際覆蓋，不把 Gemini 的概括敘述當作已逐套證明。
- 第一至第四階段已全數完成並補回歸測試；逐項記錄同步於 `docs/VALIDATION.md` §87–§90。
