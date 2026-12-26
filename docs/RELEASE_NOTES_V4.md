# V4 修复与 Boss 行为建模说明

本版本以用户上传、已经成功登录 GitLab 并完成抓取的 V3 项目为基线；没有套用 V3.1 的抓取限流补丁，也没有要求重新下载原始数据。

## 1. 修复 64 位 TextMap Hash 精度丢失

游戏配置中的 TextMap Hash 是 64 位整数，超出 JavaScript `Number.MAX_SAFE_INTEGER` 时会被舍入。数据流水线现在在解析原始 JSON 时将这些 Hash 保留为十进制字符串，再执行 TextMap 查找。

重新生成后的 `enemySkills.json`：
- 敌人记录：2,791
- 技能记录：13,625
- 有技能名称：12,090
- 有技能描述：12,028
- 有标签：13,625
- 有类型描述：13,625
- 关联 AI Profile：386
- 提取出的简单 AIFlag 循环：62

`identityWarningCount` 代表原始 AI 路径和文件内部 AIName 等身份提示，不应直接理解为数据无法使用；是否可用于敌人技能选择，还需要核验 `SkillName` 与 `SkillTriggerKey` 的交集。

## 2. 呼雷 AI 与技能阶段

数据解析器会：
- 从 `MonsterConfig`、`MonsterTemplateConfig`、`MonsterSkillConfig` 及 `ConfigAI` 关联敌人、技能和 AI 文件；
- 按 `SkillName` ↔ `SkillTriggerKey` 交叉验证技能链接；
- 提取固定 AIFlag 状态转移；
- 对多阶段 AI 优先使用明确的 `PhaseFlag` 条件，而不是只根据 `DecisionName` 前缀猜阶段。

已在模拟器中执行的呼雷 AI 循环：
- 普通呼雷阶段 1：`Skill01 → Skill02 → Skill01 → Skill03`
- 普通呼雷阶段 2：`Skill04 → Skill02 → Skill01 → Skill02 → Skill01 → Skill03`
- 完整呼雷阶段 1：`Skill01 → Skill03 → Skill01 → Skill02`
- 完整呼雷阶段 2：`Skill01 → Skill03 → Skill02 → Skill03`
- 完整呼雷阶段 3：`Skill04 → Skill03 → Skill01 → Skill03 → Skill02 → Skill03`

完整呼雷还实现了：
- 第三阶段立即进入月狂，速度提高 30%；
- 被击破时移除月狂；
- 每次使用 `Skill03` 后获得一层「赤月之力」，每层伤害提高 5%。

## 3. 明确保留的限制

本版本不是完整的游戏客户端 AI 解释器。以下内容仍没有完整建模：
- 狼群召唤时间、召唤单位行动条和目标选择；
- 怒意叠层阈值及额外行动队列；
- 恐惧萦绕的控制、抵抗和持续时间；
- 呼雷 `Skill04` 的行动延后比例；
- AI 中动态目标选择、随机分支和复杂条件节点；
- 除明确的呼雷 `Skill02` 主目标/相邻目标参数外，多参数技能的倍率语义仍需逐技能实战校准。

技能倍率使用原始参数候选时，战斗日志会显示数据来源与校准提示。其他未识别的特殊动作不会用猜测的伤害倍率冒充。

## 4. 回归与构建验证

已完成：
- 83 个测试文件、757 项测试全部通过（按文件分组执行；未在单个命令中一次性运行完整套件）；
- TypeScript 全项目检查通过；
- Vite 生产构建通过；
- 数据完整性及交叉校验通过。

数据交叉校验结果：
- 技能倍率：234 / 288（81.25%）
- 敌人韧性：206 / 222（92.79%）
- 敌人弱点：1,612 / 2,183（73.84%）

构建仍会提示前端和 Worker 产物体积较大；这是后续拆包优化项，不影响本次构建成功。

原上传日志中的 `npm ci` 曾报告 3 个依赖漏洞（1 Moderate、2 Critical）。本轮没有使用 `npm audit fix --force`，以免未经评估地升级主版本；依赖安全升级应另行核对锁文件和兼容性。
