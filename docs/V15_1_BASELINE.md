# V15.1 基線整理與驗證紀錄

> 基準版本：V15  
> 基準分支：`feat/endgame-modes-v8`  
> 基準提交：`0492fde21b73b6f6441053c1a32d0b34dabea29e`  
> 整理分支：`dev/v15.1-baseline-v16`

## 目的

V15.1 不改動戰鬥規則，先固定可重現的品質門檻，避免 V16 的敵人 AI／Boss 行為修改失去可信的回歸基準。

## V15 文件快照核對

| 項目 | README／V15 提交記錄 | 其他文件 | V15.1 處理 |
|---|---:|---:|---|
| 單元測試 | 906 項、91 檔 | `VALIDATION.md` 舊摘要仍寫 733 項 | 以實際 CI 輸出為準，通過後更新 |
| 原始資料完整性 | README 寫 1,423 / 1,423 | `VALIDATION.md` 寫 1,422 / 1,422 | 需在具備完整 `.cache/raw` 的環境重新執行 `npm run validate:data`，不得猜測 |
| 敵人腳本 | 78 份、151 個敵人 ID | 舊段落仍有 41 份等歷史數字 | 保留歷史版本數字，現況統一指向 V15／COVERAGE |

## 自動化驗證

新增 GitHub Actions 工作流程：`.github/workflows/ci.yml`。

每次推送至主要／開發／功能分支、建立 Pull Request，或手動觸發時，依序執行：

1. Node.js 22.18
2. `npm ci`
3. `npm test`
4. `npm run typecheck`
5. `npm run build`

資料來源完整性檢查 `npm run validate:data` 不放入一般 CI：它依賴本機爬蟲快取 `.cache/raw` 與來源 manifest；目前工作流程不會下載或重建這些私有／大型原始快照。該項仍須在持有完整快取的資料維護環境執行。

## 驗證狀態

| 項目 | 狀態 |
|---|---|
| V15 Git 基準 | 已固定 |
| V15.1 開發分支 | 已建立 |
| GitHub Actions 工作流程 | 已加入；Pull Request 第一次驗證回報 failure，工作日誌 API 暫時無法讀取 |
| 906 項測試 | 尚無成功的 CI 結果；本次失敗尚未能由工作日誌定位原因 |
| TypeScript 型別檢查 | 尚無成功的 CI 結果；須待下一次可讀取的 Actions 執行 |
| Web 建置 | 尚無成功的 CI 結果；須待下一次可讀取的 Actions 執行 |
| 原始資料 hash 驗證 | 尚待完整 `.cache/raw` 環境重新執行 |

## V16 進入門檻

- Actions 的測試、型別檢查、建置全部通過。
- 若基線測試失敗，先判定是既有問題還是 CI 環境差異，不能把失敗測試直接刪除或放寬斷言。
- V16 每批 Boss 腳本必須保留 `verifyBossScript` 資料校驗，並新增具體行為測試及至少一場完整自動戰鬥回歸。
- 無可靠資料支持的行為繼續標示為推定／未建模，不以猜測數值填補。


### CI 追蹤更新

- Pull Request #1 的 `專案驗證` run #7（commit `5297698`）、run #11／#14／#17（後續程式碼與文件提交）均回報 failure；push run #10／#13／#16 亦回報 failure，run #12 為 cancelled。
- GitHub 回報 job failure，但工作日誌下載端點回傳 BlobNotFound，步驟摘要亦未提供；目前無法可靠定位失敗步驟。
- 已嘗試重新執行失敗工作；後續提交觸發的新 run 仍回報 failure。工作摘要沒有 steps，日誌下載端點回傳 BlobNotFound，無法可靠定位根因。不得把此狀態標記為通過。
