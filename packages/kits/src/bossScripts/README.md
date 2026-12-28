# 敵人行為腳本（bossScripts/）

終局常駐 Boss 的行為腳本。每個腳本讓一個敵人按固定順序施放**它自己的技能**——倍率、攻擊形狀、傷害屬性、削韌值都取自爬取到的技能記錄——
取代 `enemies.ts` 的通用 AI（普攻＋每幾回合一次的「預算」大招）。框架在 `packages/kits/src/bossScript.ts`。

## 一個腳本長什麼樣

```ts
{
  ids: ['5013010'],                         // 執行這份腳本的怪物 id（同一個 Boss 的變體一起列，每個 id 都會各自對照自己的技能資料校驗）
  name: '摇滚狂徒',
  rotation: { 1: ['Skill01', 'Skill02', 'Skill03', 'Skill05'] },   // 遊戲階段（1 起算）→ 依序施放的技能鍵；列表循環
  rotationSource: 'inferred',               // 'aiCycle'：順序來自已核對的 AI 技能循環；'inferred'：由 AI 決策名稱與技能文本重建
  rotationNote: '……推定的依據……',
  skills: { Skill01: { kind: 'attack', key: 'Skill01', params: [2.8], shape: 'sweep', edge: 'left', main: 2.8 }, … },
  unmodelled: ['……這個 Boss 沒有建模的機制……'],
}
```

## 鐵律

1. **`params` 必須逐字複製技能記錄的 `paramList`。** 腳本啟動前會與爬取資料比對，不一致就整份腳本失效、退回通用 AI。
   所以永遠從資料複製，不要手打記憶中的數字。
2. **每一個被用到的參數都要在 `inferred` 裡說明是怎麼讀的**（哪個是主目標倍率、哪個是相鄰目標、哪個是機率或回合數）。
   文本沒有明確對應的參數，就寫明「第 N 個參數未使用」。
3. **不猜效果。** 沒有可建模數值的機制（召喚、特殊狀態、計數觸發、階段轉換演出……）寫成 `skip` 技能（本回合不行動、日誌可見）
   或列在 `unmodelled`，絕不用一個編造的倍率或狀態代替。
4. **行動順序**：爬取的 AI 決策是條件式的、沒有順序。除非 `aiSkillCycles` 有已核對的循環（目前只有呼雷家族），一律標 `inferred`，
   並在 `rotationNote` 寫出依據（決策名稱、技能語意）。蓄力技能（`charge`）之後緊跟的就是它的 `next`，不必寫進 rotation。
5. **擴散（blast）的相鄰倍率**：雙參數的擴散取前兩個參數（6/3、2/1、2.5/1.5）；單參數的擴散相鄰取主目標的一半，並在 `inferred` 標「推定」。
6. **變體 id**：同一個 Boss 在虛構敘事等模式常有另一個 id（例如波涛夫人 4053010 與 405301002）。只有兩個 id 的技能 `paramList` 完全相同才並列；
   否則各寫一份。
7. **多階段 Boss**：技能記錄的 `phaseList` 標明該技能屬於哪個階段；`rotation` 按階段分鍵，只用該階段的技能。
8. **分攤（`split`）**：文本寫「傷害由目標平均分攤」的技能，`main` 填**總倍率**（記錄的第一個參數），框架把它平分給全體存活目標；削韌仍取記錄的 `spHitBase`。
   分攤同時附帶的狀態（例如【易伤】）若參數對應不明，不要施加。
9. **行動延後（`delay`）**：文本寫「使受到攻擊的我方目標行動延後」時，取對應的小數參數（0.1 → 10%）；擴散含相鄰目標，彈射每段各延後一次。
10. **給我方資源（`grant`）**：敵方「使我方獲得笑點／戰技點」。只有參數對應明確（各變體倍率不同而該值一致）才建模，並在 `inferred` 標「推定」；對應不明的留在 `unmodelled`。
11. **立即行動反應（`onAllyDown`）**：天賦「其他敵方被消滅時，自身立即行動施放 X」填 X 的技能鍵；每次消滅只有一個走腳本的單位反應，反應不消耗蓄力也不推進行動序列。

## 技能種類（`ScriptSkill`）

| kind | 用途 | 欄位 |
|---|---|---|
| `attack` | 傷害技能 | `shape`：`single` 單體／`blast` 目標＋相鄰／`aoe` 全體／`bounce` 對隨機單體連續 `hits` 段／`sweep` 從 `edge` 一側橫掃 3 個連續目標／`split` 全體平分總倍率 `main`；`main`、`adjacent`、`hits`、`toughness`（省略時用記錄的 `spHitBase`）；`debuffs`；`delay`；`grant` |
| `charge` | 蓄力 | `next`：下次行動施放的技能鍵；`grant` |
| `buff` | 自身增益 | `name`、`stats`、`turns`、`maxStacks`；`grant` |
| `debuff` | 純負面效果 | `shape`、`effects`；`grant` |
| `skip` | 不建模 | `reason`；`grant` |

`debuffs`／`effects` 的每個狀態：`id`（用 `enemy:<boss>:<效果>` 命名）、`name`、`turns`、`stats`、`chance`（基礎機率，默認 1）、`control`、
`dot`（擊破型持續傷害：每回合 `levelDotMul` × 施放者等級的擊破基礎值，例如風化 `{ element: 'Wind', levelDotMul: 1 }`）。
`grant`：`{ punchlines }` 我方獲得的笑點、`{ sp }` 我方獲得的戰技點（負值為扣除）。

## 怎麼查一個 Boss 的技能資料

```bash
# 技能：觸發鍵 | 名稱 | 標籤 | ParamList | 描述
node --experimental-strip-types /tmp/v9scratch/boss_desc.ts 5013010 5013040
# AI 決策、召喚物、階段數
node --experimental-strip-types /tmp/v9scratch/boss_dump.ts 5013010
node --experimental-strip-types /tmp/v9scratch/boss_ai.ts 5013010
```

## 新增一批

1. 在本目錄開一個 `setX.ts`，`export const SET_X: readonly BossScript[] = [ … ]`，檔頭註解一句話說明這批是誰。
2. 在 `index.ts` 把 `SET_X` 加進 `BOSS_SCRIPTS`。
3. `npx vitest run packages/kits/src/bossScript.test.ts`：每份腳本都會對照資料校驗，並以自動腳本跑一整場戰鬥。
