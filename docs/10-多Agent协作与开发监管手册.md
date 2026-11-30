# 多 Agent 协作规划、派单与开发监管手册

> 本手册专为**新对话总控（Coordinator · Gemini Neon High）**接手本项目升级而编写。新对话启动后，先通读本文件与 `docs/09-升级方案与架构设计.md`，再按本手册拆分派单、并行推进并严格验收。

---

## 1. 团队架构与严格文件隔离

为了避免并行改动冲突、最大化发挥两个执行模型的特长，实行**“1 总控 + 2 专职执行者”**架构：

| 角色 | 运行模型 / 工具 | 负责范围 | 独占可写目录/文件 |
|---|---|---|---|
| **总控与验收官（Coordinator）** | **Gemini Neon High**（当前主对话） | 拆解里程碑、冻结接口契约、派发精准任务单、代码审查（反偷懒 + 反防御性臃肿）、联调集成、跑全量门禁与 Playwright 实机截图验收 | 统筹调度、仅在集成修缝与更新文档（`docs/`、`README.md`）时编辑 |
| **前端极客与可视化专家（Worker FE）** | **Gemini Neon High**（子 Agent） | 密集分岔神经图谱 SVG 引擎、60fps 正反向传导、分支深挖生长动画、反例弧线与并排卡、三视角圆桌 UI、动态 3 问与地图落桩、PNG 导出、375px 移动适配 | `web/graph.js`（新建）、`web/app.js`、`web/styles.css`、`web/map-export.js`、`web/index.html` |
| **后端引擎与算法专家（Worker BE）** | **Codex CLI → GPT Extra High**（经命令行调用） | 本地前置挑拣器、原文物理切片对齐器、密集图谱构建与反向/反例算法、流式增量推卡、`expandBranch` 分支深挖、`hotList` & `answers` 接入、三轨流式对话与行内引用、动态递进采访、预置数据升级与对比跑分脚本 | `server/*.js`、`server/*.test.js`、`scripts/refresh-presets.mjs`、`scripts/eval-benchmark.mjs`、`cache/crossroads/*.json` |

**硬纪律**：Worker FE 与 Worker BE 以 `docs/09-升级方案与架构设计.md` 第 3.2 节的 JSON 契约为唯一接口边界，**互不修改对方目录**；契约若需微调，必须经总控（Coordinator）确认并同步双方。

---

## 2. 铁律：阻止过度防御性过程（文本 · 代码 · 测试三层治理）

本项目前序版本已存在明显的“叠甲过度”倾向，GPT Extra High 在无约束时更容易写出冗长防御样板。总控在派单与 Review 时必须对以下三层执行硬拦截：

### 2.1 文案与产品文本（Anti-Defensive Copy）
- **禁止新增**：任何免责声明、道歉话术、自我贬低或预防性辩解（例如：“仅供参考、不能代表所有人、我们不声称、存在一定局限、请谨慎参考、AI 可能会犯错”）。
- **禁止堆砌合规教学**：不在主视觉区展示“弃判教学”或大段局限性说明；信息不足时用简洁中性状态（如“这一段还没找到讲述” + “顺着这里深挖”按钮）引导行动，不泼冷水。
- **直接陈述能力**：按钮和提示语采用正面行动表达，严格遵循 `docs/01-产品说明.md` §8 用词表。

### 2.2 代码实现（Anti-Defensive Bloat）
- **复用既有防线，严禁重复造防御轮子**：`server/risk.js`（风控）和 `server/verify.js`（基础白名单）已完备，新模块直接调用，禁止在新文件里再抄一套 200 行正则黑名单或重复的参数消毒器。
- **拒绝 5 层兜底与无用防御**：核心逻辑清晰健壮即可，对正常内部对象不做层层 `typeof x === "object" && !Array.isArray(x) && Object.hasOwn(...)` 样板嵌套；每个新建核心模块（`ranker.js`、`aligner.js`、`graph.js`）保持精炼紧凑（**单文件目标 150–320 行**，写到 600 行以上大概率是在堆防御垃圾，必须打回瘦身）。
- **严禁静默吞错**：非预期异常直接抛出结构化 `AppError`，禁止滥用空 `catch {}` 掩盖真实 Bug。

### 2.3 测试用例（High-Signal Tests Only）
- **严禁刷水测试凑数**：禁止给每个新函数批量写十几个测 `null`/`undefined`/空串/全角空格/超长截断/畸形 JSON 的低价值防御单测。
- **高信号测试标准**：每个新模块只写 **4–6 个直击核心算法与真实业务链路**的硬核测试：
  - `aligner.test.js`：精确命中、漏标点/换引号模糊回溯物理切片、自动扩展完整句边界与上下文提取、彻底伪造引文被拒。
  - `ranker.test.js`：真实第一人称+高相关摘要排在广告/纯观点之前、裁剪后保留率与耗时。
  - `graph.test.js`：条件→变数→卡片→结局四层拓扑生成、双端改道切片核验、反例配对逻辑、`mergeGraphPatch` 增量去重合并。
  - 集成测试：`/api/journeys/:id/expand`、`/api/hot-crossroad`、`/api/interview/next`、三轨 `/api/chat/stream` 与行内 `[c:id]` 透传。
- **保留现有 160 个测试全部绿灯**，新增高信号测试控制在 **20–35 个以内**，保持 `npm test` 3 秒内跑完。

---

## 3. 针对 Codex CLI（GPT Extra High）的反偷懒鞭策规范

GPT Extra High 推理能力极强，但在长任务中极易出现 5 种典型偷懒行为。总控下发每一单必须内置对应反制手段：

| GPT 常见偷懒模式 | 总控反制与审查动作 |
|---|---|
| **1. 写骨架 / 写假实现 / 留 `TODO`** | 每次只派 **1 个明确子任务（1–2 个文件）**；验收时用代码搜索检查零 `TODO`、`FIXME`、`placeholder`、零写死返回数组。 |
| **2. 算法缩水（把 BM25/窗口对齐写成 `.includes()` 糊弄）** | 在任务单里写死核心算法要求（例如 `aligner.js` 必须实现真实双端 N-gram 定位 + Levenshtein 窗口打分并物理 `slice` 原文），要求用**含真实标点差异的测试用例**证明不是 `.includes()`。 |
| **3. 只改一个预置快照，跳过其余两个** | 明确要求运行升级后的 `scripts/refresh-presets.mjs` 或批处理脚本覆盖 `phd`、`city`、`exam` 全部 3 份 JSON，并要求打印 3 份文件的节点数、连边数、条件轴与改道双端切片统计。 |
| **4. 改了新模块却没真正接入主流程** | 验收时必须追踪调用链（`server/index.js` → `journey.js` / `chat.js` / `later.js` → 新模块），确认主流程与 HTTP 路由真实调用，无死代码。 |
| **5. 不跑测试或靠改弱断言让测试过** | 每次 Codex 执行完，总控亲自运行 `npm test` 与 `npm run check`，并检查 `git diff` 确认没有删改或放宽原有测试断言。 |

---

## 4. 四阶段开发编排（总控执行节奏）

```text
Stage 1（并行启动：后端核心引擎 + 前端独立图谱组件）
  ├── Worker BE (Codex): 新建 ranker.js + aligner.js + graph.js + 高信号单测
  └── Worker FE (Neon):  按契约新建 web/graph.js（四层密集分岔 SVG + 正反向权重传播 + 反例弧线 + 生长动画）

Stage 2（并行推进：后端路由与管道打通 + 前端全流程集成）
  ├── Worker BE (Codex): 升级 journey.js（增量推卡 + expandBranch + answers）+ zhihu.js（hotList）+ chat.js（三轨对撞+行内引用+profile）+ later.js（nextQuestion）+ presets/prepared/index.js
  └── Worker FE (Neon):  升级 web/app.js + styles.css + map-export.js（接入图谱沙盘、分支深挖、单卡找反例、三视角圆桌、动态3问+地图落桩、热榜活路牌、修复开场）

Stage 3（数据刷新 + 联调验真 + 跑分脚本）
  ├── Worker BE (Codex): 升级 scripts/refresh-presets.mjs 刷新 3 份预置快照（含完整 graph 与双端证据）+ 编写并实跑 scripts/eval-benchmark.mjs 产出正面战绩表
  └── Coordinator (Neon): 跑通 npm test + npm run check + 启动服务用 Playwright 逐屏验真桌面端（1280×900）与移动端（375×812），检查动效、PNG 导出与实时深挖

Stage 4（文档收口）
  └── Coordinator (Neon): 将实测战绩与新架构同步更新到 docs/06-产品说明计划书.md、docs/07-演示视频分镜与录制脚本.md 与 README.md
```

---

## 5. 可直接复用的提示词模板

### 5.1 给新对话总控（Gemini Neon High）的开场启动词

直接复制下方内容作为新对话的第一条消息：

```markdown
你是《后来呢》v2 升级项目的总控规划与验收官（Coordinator）。

先并行读取以下两份文档并快速核对当前仓库状态：
1. `docs/09-升级方案与架构设计.md`
2. `docs/10-多Agent协作与开发监管手册.md`
3. `docs/04-设计规范.md`

你的执行规则：
1. 先输出一份紧凑的分阶段开发排期与接口核对表（不写空话、不叠甲），然后立刻按 Stage 1 → 2 → 3 → 4 推进。
2. 实行双线并行派单：
   - 前端（`web/*`）：调用子 Agent（模型保持 Neon High）按契约独立交付高水准视觉与交互。
   - 后端（`server/*`、`scripts/*`、`cache/*`）：通过命令行调用 Codex CLI（GPT Extra High）执行，每次只派 1 个边界清晰的聚焦子任务，附带本手册第 5.2 节的强制约束。
3. 你必须亲自做每次交付的真实验收：检查 git diff、拦截偷懒/TODO/假实现、拦截过度防御性文本/代码/水测试，亲跑 `npm test`、`npm run check` 与 Playwright 双端截图验真。
4. 全程贯彻反防御原则：直接做强产品体验与硬核能力，不堆免责声明，不堆无意义边界样板。
```

---

### 5.2 派发给 Codex CLI（GPT Extra High）的后端任务单模板

> **本机实测调用规范（Windows PowerShell，当前目录非 Git 仓库，必须带 `--skip-git-repo-check`）**：
> 本机已安装 `codex-cli 0.170.0`（全局默认是 `gpt-6-astra`，**严禁走默认！必须显式指定 `-m gpt-6.2-sol`**，搭配 `model_reasoning_effort = "xhigh"`）。为避免多行中文提示词在 PowerShell 中转义出错，统一通过 UTF-8 管道传给 `codex exec ... -`：
> ```powershell
> [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
> $prompt | codex exec -m gpt-6.2-sol -C "d:\作业\知乎黑客松" -s workspace-write -c model_reasoning_effort="xhigh" --skip-git-repo-check -
> ```
> 注意：不要用 `git diff`（本目录当前未初始化 `.git`），总控验收直接读目标源码 + 跑 `npm test` / `npm run check` 核查实现质量。

总控调用 Codex CLI 时，按单次子任务填充下方模板（严禁把整个后端一次打包丢给 Codex）：

```markdown
你是《后来呢》项目的后端核心算法工程师。请先阅读 `docs/09-升级方案与架构设计.md` 相关章节及目标源码，再完成本次单一任务。

【本次任务目标】
<精确列出 1–2 个文件、导出函数签名、输入输出契约与必须接入的调用点>

【硬性工程要求（违反直接打回）】
1. 零外部 npm 依赖、零数据库/本地写盘（仅允许内存数据结构，使用 Node 22+ 原生 ESM）。
2. 必须交付完整真实实现：严禁出现 `TODO`、`FIXME`、占位 stub、硬编码假数据或简陋 `.includes()` 敷衍复杂算法。
3. 必须完整接入上游/下游调用链，不能只写孤立函数。

【反防御性臃肿铁律（严格遵守）】
1. 禁止新增免责声明、道歉语气或自我设限文案。
2. 禁止重复造防御轮子：风控直接复用 `server/risk.js`，链接校验直接复用 `server/verify.js`；不要写冗长的多层参数类型嵌套检查或五层冗余 fallback。单新建模块控制在 150–320 行以内，逻辑干净直接。
3. 禁止刷水测试凑数量：只写 4–6 个直击核心算法与真实业务路径的高信号测试（禁止批量写 null/空串/空格单测），不得削弱原有 160 个测试的任意断言。

【交付自检】
完成修改后必须亲自运行 `npm test` 并在回复中汇报：
- 修改/新建的文件清单与核心算法简述
- 实际测试运行结果（通过数/失败数）
- 与契约字段的逐项对齐确认
```

#### 建议给 Codex CLI 拆分的 5 张连续工单（粒度最优，防偷懒）：
- **工单 BE-1**：新建 `server/ranker.js`（本地 BM25 + 人称/时间信号 + 广告惩罚）与 `server/aligner.js`（双端 N-gram 锚点 + 窗口编辑距离物理切片 + 句边界扩展 + 前后文）+ 高信号单测。
- **工单 BE-2**：新建 `server/graph.js`（四层密集分岔拓扑生成、双端改道切片核验、反例配对 `counterExampleId`、`mergeGraphPatch`）+ 升级 `server/presets.js` 与 `server/prepared.js`（修标签塌缩、透传图谱与真实漏斗计数）+ 单测。
- **工单 BE-3**：升级 `server/zhihu.js`（新增 `hotList` 独立额度组、确保 `answers` 可用）与 `server/journey.js`（接入 `ranker`/`aligner`/`graph`、SSE 增量 `card` 推送、实现 `expandBranch` 并激活 `answers()`）+ 单测。
- **工单 BE-4**：升级 `server/chat.js`（透传 `profile`、三轨 `<<<TRACK:a|b|cross>>>` + 行内 `[c:id]`/`[e:id]` 流式状态机、删无引用强塞外链）、`server/later.js`（新增 `nextQuestion`）与 `server/index.js`（挂接 3 条新路由与限流）+ 集成测试。
- **工单 BE-5**：升级 `scripts/refresh-presets.mjs` 并实跑更新 `phd`/`city`/`exam` 3 份预置快照（含完整 `graph` 与双端证据）；编写 `scripts/eval-benchmark.mjs` 并跑出正面对比战绩数据。

---

### 5.3 派发给前端子 Agent（Gemini Neon High）的任务单模板

```markdown
你是《后来呢》项目的前端交互与数据可视化专家。先读取 `docs/04-设计规范.md`、`docs/09-升级方案与架构设计.md` 与 `web/styles.css`、`web/app.js`。

【核心审美与技术约束】
1. 零框架原生 HTML/CSS/ESM，零外部图表库。
2. 严守 `docs/04-设计规范.md`：冷雾蓝灰 `#eef1f6` + 白纸 `#ffffff` + 墨黑 `#0f1726` + 路线蓝 `#1c5fd0` + 路线黄 `#f2b705`（文字用 `#a56c00`）+ 松柏绿 `#1f6b57`。严禁黑底霓虹风、严禁左竖线框、严禁淡绿底、严禁模板卡片墙。
3. 高级感与强动效，同时完整支持 `prefers-reduced-motion: reduce`（`calm` 模式）与 375px 移动端适配。
4. 反防御性文案：简洁直接，不加多余免责声明。

【本次任务目标】
- **FE-1（先独立交付）**：新建 `web/graph.js`，实现四层密集分岔神经拓扑图 SVG 引擎（左筹码滑块 → 密集变数分岔连线 → 蓝黄分岔真人节点与双端可点横穿小径 → 四结局落点；支持 60fps 正向前向权重传导、点击结局/变数反向溯源高亮、点击真人节点划出墨色反例对比弧线、支持调用深挖回调后平滑生长新节点/连线）。
- **FE-2（接入全流程）**：升级 `web/app.js`、`web/styles.css`、`web/map-export.js`：
  1. 首页接入 `/api/hot-crossroad` 顶部活路牌，修复开场优先使用真实 `state.opening`；
  2. 实时找人页支持承接 SSE `card` 增量事件抢先呈现首批核对卡片；
  3. 地图页接入 `web/graph.js` + 卡片上下文展开 + 单卡/节点「找个反例」并排面板 + 「顺着这里继续深挖」交互 + `map-export.js` 导出新版图谱 PNG；
  4. 地图追问区升级为「蓝路 × 黄路 × 改道者」三轨流式圆桌（透传 `profile`）+ 行内可点证据胶囊联动图谱高亮；
  5. 「后来呢」升级为 1→2→3 动态递进采访 + 草稿页一键「在地图上落桩看看」当场点亮空白格并连成实线。
```

---

## 6. 总控终验核查清单（全部过关才算收工）

- [ ] **核心功能实测**：3 个预置路口全部拥有完整 `graph`（条件轴无塌缩、变数分岔密集、改道双端可点原话），拖动滑块 `< 2ms` 丝滑联动，点击结局可反向高亮，点击节点可连线「找反例」，点击分支可触发 `/api/journeys/:id/expand` 长出新节点。
- [ ] **三视角与动态闭环**：地图追问区三轨流式输出、行内 `[作者名]` 胶囊点击可联动上方图谱；「后来呢」1→2→3 递进采访正常、正文 100% 逐字保真、点击落桩后地图空白格实时点亮。
- [ ] **反偷懒与反防御审查**：全仓无 `TODO`/假占位实现，新建后端模块均精炼直给、无冗余防御样板与水测试，界面无新增负反馈免责文案。
- [ ] **自动化门禁与双端实机**：`npm test` 全绿、`npm run check` 全绿、`scripts/eval-benchmark.mjs` 输出真实正面对比战绩；Playwright 桌面端（`1280×900`）与移动端（`375×812`）全流程无横向溢出、无控制台报错、PNG 导出完整。
