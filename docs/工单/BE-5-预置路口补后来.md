# BE-5：让预置路口带上“后来”，支路能存能读

- 执行：后端甲（Codex）。
- 先读：本工单；`docs/工单/通用要求.md`；`docs/13` 第 4.1、4.2、4.5、六节；`docs/12` 第三节；`server/prepared.js`；`cache/crossroads/` 三个文件的结构；`server/journey.js` 里 `buildJourney`、`assembleJourney` 和它们怎么产出 `event`、`later`、`concerns`、路牌分组；`server/tree.js`；`scripts/refresh-presets.mjs` 的写盘部分（只读）。
- 工作目录：`.worktrees/be-5`。

## 现在缺什么（总控实测）

真实预置数据三个路口各 15 张卡：**0 张有 `later`，0 张带在意原话，路牌全挂在主干上**。评委打开预置路口，“后来呢”是空的，“在意什么”开关点了谁也不亮。原因：缓存是旧版抽取做的；`refresh-presets.mjs` 不抽 `later`；`loadPrepared` 每次都按阶段重新分组，存了支路也留不下来。离线预览里看到的支路是 `scripts/dev/tree-spec-phd.mjs` 手工造的样例。

## 1. 重做脚本 `scripts/rebuild-presets.mjs`

- 用法 `node scripts/rebuild-presets.mjs [路口 id...] [--out 目录]`，不写 id 就三个都做，`--out` 默认 `cache/next/`。环境变量的读法和 `refresh-presets.mjs` 一致。总控用真实钥匙跑，你不跑真实模型。
- **知乎一次都不调。** 只用缓存里已经存下的搜索结果。抽取走现场那套真实流程（例如给 `buildJourney` 一个假知乎对象，任何搜索都只返回缓存里的结果）。不另写一套抽取提示词，不手工编任何内容。
- **人一个都不能少，原有内容不能换：** 输出的卡和现在一模一样（同样的 id、原话、路线、阶段、换路），只补 `event`、`later`、`concerns` 和路牌分组（能用现场流程的分组和起名就用）。新流程没认出来的人保留原样，不补，打印出来说明原因。
- `opening`（首页开场）、`recommended_questions`、旁白和后悔原样带过去。旁白过 AI 内容核对这一步，等另一张单（BE-3）合进来后由总控接上；把写盘前的处理留一个单独的函数，方便接。
- 只写到 `--out` 目录，**绝不覆盖** `cache/crossroads/*.json`。跑完每个路口打印前后对比：卡数、有后来的卡、带在意原话的卡、换路卡、路牌数、支路路牌数、没补上的人和原因。

## 2. 读取端 `server/prepared.js`

- 能读出新格式：`event`、`later`、`concerns` 和存下来的路牌分组（包括父节点是 `later` 的支路路牌）。以后离线挖支路的结果也写进这个格式。
- **读回来每一句引文都对着来源摘要逐字核对**（硬规则 1，句界按 `docs/13` 4.2），对不上就去掉那一句（`later` 变 `null`，在意原话删掉），不能照单全收。存下来的分组不合法（引用不存在的卡、跨路、成环）就退回按阶段分组，不能让服务启动失败。
- 老格式缓存读出来和现在完全一样。

## 限制

- 只改 `server/prepared.js`，新建 `server/prepared.test.js` 和 `scripts/rebuild-presets.mjs`。
- 不许改 `server/journey.js`、`index.js`、`tree.js`、`scripts/refresh-presets.mjs`、`precompute.js`、`self-check.js` 和它们的测试：另一张单（BE-3）正在改。需要它们导出什么而现在没导出的，写进报告，先用公开接口绕过。
- 往下挖支路不在本单（等 BE-3 的新深挖接口）。
- 不新增内容核对规则。

## 验收

测试用假模型、假缓存，每条都要能在实现造假时失败。

- [ ] 假模型给出 `later` 和在意原话时，重做结果里有、读回来也在；假模型给一句摘要里没有的 `later`，读回来没有。
- [ ] 重做结果的卡和输入一一对应，原话、路线、阶段、换路不变；假模型漏掉一个人时那人保留原样并被打印出来。
- [ ] 重做过程里没有任何知乎请求（假知乎记录调用，且只返回缓存内容）。
- [ ] 存一个父节点是 `later` 的支路路牌，读回来还在；不合法的分组退回按阶段分组。
- [ ] 现在的三个缓存读出来和改动前一样（卡数、原话、开场不变）。
- [ ] 脚本不覆盖 `cache/crossroads/`。
- [ ] `npm test`、`npm run check` 你来跑，结果如实写。交付报告按《通用要求》格式。
