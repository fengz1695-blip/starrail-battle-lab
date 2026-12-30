# V15.1 基線整理與本機驗證紀錄

> 基準版本：V15  
> 基準分支：`feat/endgame-modes-v8`  
> 基準提交：`0492fde21b73b6f6441053c1a32d0b34dabea29e`  
> 整理分支：`dev/v15.1-baseline-v16`

## 目的

V15.1 不改動戰鬥規則，先固定可重現的品質門檻，避免 V16 的敵人 AI／Boss 行為修改失去可信的回歸基準。

## V15 文件快照核對

| 項目 | 已知記錄 | 待處理事項 |
|---|---:|---|
| 單元測試 | V15 提交記錄為 906 項、91 檔 | 必須在目前工作樹重新執行，不能將歷史結果當成本次結果 |
| 原始資料完整性 | README 為 1,423 / 1,423；VALIDATION 舊記錄為 1,422 / 1,422 | 需在具備完整 `.cache/raw` 與 manifest 的環境執行 `npm run validate:data` |
| 敵人腳本 | V15 記錄為 78 份、151 個敵人 ID | 以 COVERAGE 與目前資料重新核對 |

## 本機驗證流程（正式採用）

本專案不使用 GitHub Actions。驗證由開發者在本機專案根目錄執行：

1. `npm ci`：依 lockfile 安裝依賴（首次或依賴變更時）。
2. `npm test`：執行單元與回歸測試。
3. `npm run typecheck`：執行 TypeScript 型別檢查。
4. `npm run build`：建置 Web 前端。
5. `npm run validate:data`：僅在具備完整 `.cache/raw` 與來源 manifest 時執行資料 hash 驗證。

建議依序執行：

```bash
npm ci
npm test
npm run typecheck
npm run build
```

每次驗證應記錄日期、目前 commit、命令及實際結果。若某項未執行或失敗，必須標示「未執行」或「失敗」，不可推定通過。歷史 V15 的 906 項測試／91 檔紀錄不代表目前分支已重新通過。

## 驗證狀態

| 項目 | 狀態 |
|---|---|
| V15 Git 基準 | 已固定 |
| V15.1 開發分支 | 已建立 |
| GitHub Actions | 不採用；不作為專案驗證門檻 |
| 本分支 npm test | ✅ 2026-12-29 本機執行：`94 passed (94)`、`Tests 1001 passed (1001)` |
| 本分支 TypeScript 型別檢查 | ✅ 2026-12-29 本機執行：`npx tsc --noEmit` 無輸出（通過） |
| 本分支 Web 建置 | ✅ 2026-12-29 本機執行：`npm run build` 成功（Vite `built in 6.73s`） |
| 原始資料 hash 驗證 | ⏸ 未執行：缺少完整 `.cache/raw` 與來源 manifest 的重新核對；待具備環境時重跑 `npm run validate:data` |

> 上表是本機 2026-12-29 的實際結果（工作樹包含 V16 開發分支後續的角色／光錐／文件提交）；`npm test` 的 1001 項包含 1514／1515、五首黃金裔詩篇、晴歌限制、光錐 23066／23067、Boss 腳本命中次數與 Gemini 審查第一至四階段（行動條／憶靈 Buff／昔漣詩篇／Boss 腳本與首領 AI／出奇制勝與前端配裝）回歸測試，藿藿【禳命】淨化次數與 ≤50% 判定時機修正，以及全角色官方文本稽核回歸（`docs/TEXT_AUDIT_2026-12-29.md`）。本專案不使用 GitHub Actions；上方 V15 906 項／91 檔為歷史提交記錄，不是目前結果。

## V16 進入門檻

- 本機測試、型別檢查及建置均完成，結果如實記錄。
- 若基線測試失敗，先判定是既有問題還是環境差異，不得直接刪除測試或放寬斷言。
- V16 每批 Boss 腳本必須保留 `verifyBossScript` 資料校驗，並新增具體行為測試及至少一場完整自動戰鬥回歸。
- 無可靠資料支持的行為繼續標示為推定／未建模，不以猜測數值填補。
