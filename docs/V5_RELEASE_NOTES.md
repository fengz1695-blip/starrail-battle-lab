# StarRail Battle Lab V5 开发说明

## 本轮重点

### 前端与 Worker 分包
- 角色脚本按角色 ID 动态加载，避免首屏静态导入全部角色脚本。
- 敌人技能库按 32 个 JSON shard 动态加载；按当前战斗敌人 ID 计算所需分片，并递归加载召唤物数据。
- 敌人百科在真正需要战斗/回放时加载，不再随初始页面加载。
- 寻优器仅在 Worker 收到请求后动态导入；Worker 本身构建产物约 0.64 kB，优化器核心独立 chunk 约 7.41 kB。
- 方案回放器拆成独立异步 chunk。
- Vite 构建输出保留角色模块、引擎、装备数据、敌人技能 shard 的独立 chunk。

### Boss 专用 AI
- 呼雷：保留狼群召唤实体及行动队列、嗜血共享层数、月狂倒计时行动、月狂继承、怒意与插入式终结行动、恐惧萦绕/恐惧、击破中断等实现。
- 可可利亚：按原始 AI 计数器执行阶段一循环，阶段二蓄力与终结技循环；支持冰枪实体召唤、目标锁定和阶段转换。
- 诡弈砂金：保留单体/全队赌局、骰子实体、参与者点数、输家特殊行动及阶段重置逻辑。
- 未能从原始配置可靠解释的多参数数值仍保留候选/近似说明，不擅自当成精确倍率。

## 本轮修复的类型问题
- 对 JSON 动态导入边界进行显式类型收窄，避免生成数据中的字符串被推断为宽泛 string 后破坏字面量联合类型。
- 修复 Hoolay runtime state 联合类型问题。
- 修复 HitMods 类型导入位置。
- 移除未使用导入/变量。
- 修正新增测试调用 Ability.use 时遗漏的 targets 参数。

## 验证
- TypeScript: `tsc -p tsconfig.json --noEmit` 通过。
- Vite production build: 通过。
- Boss 定向测试：呼雷 8 项、可可利亚/诡弈砂金 4 项，12/12 通过。
- 全量 Vitest 启动后多个测试文件通过，但本执行环境在 180 秒时限内未完成全部测试，因此不声明全量测试通过。

## 构建体积观察（Vite minified output）
- Worker bootstrap: 约 0.64 kB。
- Optimizer core chunk: 约 7.41 kB。
- Plan replay chunk: 约 1.16 kB。
- 主应用入口 chunk: 约 81.33 kB。
- React vendor: 约 221.70 kB。
- 大型延迟加载数据 chunk 仍存在：角色数据约 764 kB、敌人基础数据约 1.12 MB（压缩后分别约 162 kB、66.7 kB）。它们不应与 Worker/optimizer 混为一谈；下一轮可继续把这两份基础数据改成更细粒度的按需加载。

## 本地命令
```bash
npm ci
npm run typecheck
npm test
npm run build
```
