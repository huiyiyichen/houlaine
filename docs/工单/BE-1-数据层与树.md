# BE-1 数据层：后来、图钉、在意的事，去掉结局兜底

- 执行：后端甲（Codex CLI，`gpt-6.2-sol`，xhigh）
- 工作目录：当前目录（独立 git 工作目录，分支 `be/1-data-tree`）
- 先读：`docs/工单/通用要求.md`、`docs/12` 第三节、`docs/13` 第三、四节
- 只能改：`server/verify.js`、`server/journey.js`、`server/tree.js`（新）、`server/graph.js`、`server/prepared.js`、`server/presets.js` 和它们的测试；`scripts/self-check.js`、`scripts/precompute.js`、`scripts/refresh-presets.mjs`；`cache/crossroads/*.json`
- 不做：不改 `server/index.js`、`chat.js`、`later.js`、`web/`、`docs/`、`scripts/dev/`。深挖改造是 BE-3 的事

## 要做

1. **引文规则（`docs/13` 4.2）。** `verify.js` 新增 `sentenceAligned(excerpt, quote)`，以及一个把已核对切片扩到整句的函数。`scripts/dev/tree-spec-phd.mjs` 里有同一规则的参考实现，你的语义要和它一致。
2. **抽取。** `journey.js` 的抽取提示词和解析里，给每张卡增加 `event`、`later`、`concerns`。模型只指原文里的句子，程序用现有对齐器回原文切片，过 4.2 的规则；过不了的置 `null` 或丢掉。提示词写明“原文没写后来就填 null”，代码对 `null` 原样保留。`later` 必须在 `event` 之后且不重叠。
3. **去掉结局兜底。** 新地图不给结局归类。从抽取提示词里删掉 `outcome`。`graph.js` 的 `inferOutcome` 不再返回任何默认值（没有证据就是 `null`）。缓存里由规则写回的 `outcome` 读取时忽略，并从三个缓存 JSON 里删掉。旧图（`journey.graph`）在前端替换前要保持能用，删除它是 BE-3 的事。
4. **新建 `server/tree.js`**，纯函数：
   - `buildTree({ cards, groups })` 输出 `docs/13` 4.1 的 `tree`；
   - `attachExpansion(tree, from, cards, groups)` 把深挖到的新卡接到图钉或某张卡的 `later` 上（BE-3 会用）；
   - 守住 4.1 的全部树规则，非法输入抛错或丢弃，不静默拼凑。
5. **图钉分组。** 每条路一次模型调用：输入各卡的 `id` 和 `event` 句子，输出 `[{ label, cardIds }]`。程序校验：`id` 存在、不重复、同一条路，AI 起的 `label` 不超过 8 个字（阶段名兜底时照 `presets.js` 原样）。没分到组的卡，或整次调用失败时，按已核对的阶段名分组（现成的阶段名和“没提年份”），`labelByAI: false`。**不得编造图钉名。**
6. **预置路口。** 现有缓存没有 `event`、`later`：`event` 取卡片现有引文（不满足句首句末就扩句），`later` 为 `null`；`concerns` 只从现有 `conditions` 证据里取具体到句子、且不是整段重贴的那些；`tree` 按阶段名分组。
7. **`journey.concerns`** 来自追问选项的标签，3 到 4 个，和卡片 `concerns` 的 `key` 对得上。

## 验收（审查逐条查）

- [ ] `sentenceAligned`：从“感觉”的“觉”字开始的切片返回 false；整句返回 true；用空格分句的摘要能正确切。
- [ ] `later`：模型给出摘要里不存在的句子 → `null`；和 `event` 重叠或出现在它之前 → `null`；模型填 `null` → `null`。
- [ ] 任何路径都不会再产生默认的 `"steady"`。用 `grep` 在 `server/` 里确认没有新的结局兜底，并有测试覆盖“无证据 → null”。
- [ ] `concerns` 证据等于整张卡引文、而卡片不止一句 → 丢弃。
- [ ] `buildTree` 和 `attachExpansion`：重复卡、漏卡、跨路、父卡没有 `later`、子图钉含父卡、成环、超长的 AI 标签、空图钉，每一种都有会失败的测试。
- [ ] 分组调用返回不存在的 `id`、重复 `id`、抛错时，按阶段名兜底且 `labelByAI: false`。
- [ ] `loadPrepared()` 三个预置路口都生成合法的 `tree`，每张卡都在树里。
- [ ] `npm test`、`npm run check` 通过。因规则变化要改的旧测试或自查项，在报告里逐个说明为什么改、新断言是什么。**不许为了通过而删掉或放宽原有检查。**
